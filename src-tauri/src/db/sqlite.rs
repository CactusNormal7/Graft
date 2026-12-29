//! SQLite engine: the project's database is a local file.
//!
//! The frontend checks that the file exists before running anything (see the
//! `path_exists` command), so opening with `create_if_missing` only creates a
//! database when a new project asks for one.

use std::collections::HashMap;
use std::ptr::NonNull;

use futures_util::TryStreamExt;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteRow};
use sqlx::{Column, ConnectOptions, Connection, Either, Executor, Row, Statement};

use super::results::{bytes_label, integer_to_json, Cell, ResultCollector};
use super::{
    group_index_columns, integer_value, strip_leading_comments, ColumnInfo, DatabaseSchema,
    ForeignKey, IndexColumnRow, IndexInfo, ParameterizedStatement, QueryResult, TableInfo,
    TriggerInfo, EXPRESSION_PLACEHOLDER,
};

/// Open a single connection to the database file. A pool would be overkill:
/// each command runs one unit of work and closes the connection afterwards.
/// `filename()` (rather than URL parsing) keeps Windows paths and paths
/// containing `?` or `#` intact.
pub(super) async fn connect(db_path: &str) -> Result<SqliteConnection, sqlx::Error> {
    SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .connect()
        .await
}

/// Run `sql` on a connection opened read-only: SQLite itself refuses any
/// write, whatever the statements, and a missing file is an error rather than
/// a new empty database.
pub(super) async fn run_read_only(
    db_path: &str,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    let mut connection = SqliteConnectOptions::new()
        .filename(db_path)
        .read_only(true)
        .connect()
        .await?;
    let outcome = run_on(&mut connection, sql, max_rows).await;
    // The answer is already read: closing politely changes nothing for it.
    let _ = connection.close().await;
    outcome
}

/// Have `"name"` always name something: by default, SQLite reads one that
/// matches no column as a text, so a mistyped condition would hold for every row.
pub(super) async fn read_double_quotes_as_names(
    connection: &mut SqliteConnection,
) -> Result<(), String> {
    const OFF: std::ffi::c_int = 0;
    let mut handle = connection
        .lock_handle()
        .await
        .map_err(|error| error.to_string())?;
    // SAFETY: the handle is locked, and this option takes an int and a pointer that may be null.
    let status = unsafe {
        libsqlite3_sys::sqlite3_db_config(
            handle.as_raw_handle().as_ptr(),
            libsqlite3_sys::SQLITE_DBCONFIG_DQS_DML,
            OFF,
            std::ptr::null_mut::<std::ffi::c_int>(),
        )
    };
    if status == libsqlite3_sys::SQLITE_OK {
        Ok(())
    } else {
        Err(format!("SQLite refused a setting (code {status})."))
    }
}

/// Interrupts the statement running on one SQLite connection. SQLite has no
/// server to ask, but `sqlite3_interrupt` may be called from another thread.
#[derive(Clone, Copy)]
pub(super) struct InterruptHandle(NonNull<libsqlite3_sys::sqlite3>);

// SAFETY: `sqlite3_interrupt` is documented as safe to call from a thread
// other than the one running the statement; the handle is used for nothing else.
unsafe impl Send for InterruptHandle {}
unsafe impl Sync for InterruptHandle {}

impl InterruptHandle {
    pub(super) async fn of(connection: &mut SqliteConnection) -> Result<Self, String> {
        let mut handle = connection
            .lock_handle()
            .await
            .map_err(|error| error.to_string())?;
        Ok(Self(handle.as_raw_handle()))
    }

    /// Make the running statement fail with "interrupted"; does nothing when
    /// no statement runs.
    ///
    /// # Safety
    /// The connection must still be open, and stay open until this returns.
    pub(super) unsafe fn interrupt(&self) {
        libsqlite3_sys::sqlite3_interrupt(self.0.as_ptr());
    }
}

/// SQLite is loosely typed, so we probe a handful of concrete Rust types in
/// turn and return the first that decodes. Good enough for v0.1; richer type
/// mapping can come with the schema explorer in v0.3.
fn cell_to_json(row: &SqliteRow, idx: usize) -> Cell {
    use serde_json::Value;

    if let Ok(v) = row.try_get::<Option<i64>, _>(idx) {
        return v.map_or(Value::Null, integer_to_json).into();
    }
    if let Ok(v) = row.try_get::<Option<f64>, _>(idx) {
        return match v {
            // JSON has no infinity: it would read as NULL.
            Some(number) if number.is_infinite() => Cell::Label(format!("<{number}>")),
            Some(number) => Value::from(number).into(),
            None => Value::Null.into(),
        };
    }
    if let Ok(v) = row.try_get::<Option<bool>, _>(idx) {
        return v.map_or(Value::Null, Value::from).into();
    }
    if let Ok(v) = row.try_get::<Option<String>, _>(idx) {
        return v.map_or(Value::Null, Value::from).into();
    }
    if let Ok(v) = row.try_get::<Option<Vec<u8>>, _>(idx) {
        return v.map_or(Value::Null.into(), |bytes| bytes_label(bytes.len()));
    }
    Cell::Label("<unreadable>".to_owned())
}

/// True when `word` appears in `haystack` as a standalone keyword (not as part
/// of a longer identifier). `haystack` must already be lowercase.
fn contains_keyword(haystack: &str, word: &str) -> bool {
    let is_ident = |c: char| c.is_ascii_alphanumeric() || c == '_';
    haystack.match_indices(word).any(|(i, _)| {
        let before = haystack[..i].chars().next_back();
        let after = haystack[i + word.len()..].chars().next();
        !before.is_some_and(is_ident) && !after.is_some_and(is_ident)
    })
}

/// True for statements that yield a result set: an empty one still shows its
/// column headers.
fn returns_rows(sql: &str) -> bool {
    const ROW_KEYWORDS: [&str; 5] = ["select", "with", "pragma", "explain", "values"];
    let head = strip_leading_comments(sql).to_ascii_lowercase();
    ROW_KEYWORDS.iter().any(|k| head.starts_with(k)) || contains_keyword(&head, "returning")
}

/// Run a block's SQL on an open connection (a session kept between blocks).
/// At most `max_rows` rows per statement are converted to JSON; the rest are
/// only counted, never materialized.
pub(super) async fn run_on(
    conn: &mut SqliteConnection,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    let outcomes = conn.fetch_many(sql);
    let collector = collect_outcomes(outcomes, max_rows).await?;
    finish_with_columns(conn, sql, collector).await
}

/// Run one statement with `:name` parameters, bound as `?N` (SQLite types
/// values per row, so integers are bound as integers).
pub(super) async fn run_parameterized_on(
    conn: &mut SqliteConnection,
    statement: &ParameterizedStatement,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    let sql = statement.sql_with(|position| format!("?{position}"));
    let mut query = sqlx::query(&sql);
    for value in &statement.values {
        query = match value.as_deref() {
            None => query.bind(None::<String>),
            Some(text) => match integer_value(text) {
                Some(number) => query.bind(number),
                None => query.bind(text),
            },
        };
    }
    let collector = collect_outcomes(conn.fetch_many(query), max_rows).await?;
    finish_with_columns(conn, &sql, collector).await
}

async fn collect_outcomes<'e>(
    mut outcomes: futures_util::stream::BoxStream<
        'e,
        Result<Either<sqlx::sqlite::SqliteQueryResult, SqliteRow>, sqlx::Error>,
    >,
    max_rows: usize,
) -> Result<ResultCollector, sqlx::Error> {
    let mut collector = ResultCollector::new(max_rows);
    while let Some(outcome) = outcomes.try_next().await? {
        match outcome {
            Either::Left(statement) => collector.end_statement(statement.rows_affected()),
            Either::Right(row) => collector.add_row(
                || column_names(&row),
                || (0..row.len()).map(|i| cell_to_json(&row, i)).collect(),
            ),
        }
    }
    Ok(collector)
}

async fn finish_with_columns(
    conn: &mut SqliteConnection,
    sql: &str,
    mut collector: ResultCollector,
) -> Result<QueryResult, sqlx::Error> {
    // An empty result still has columns: ask SQLite for the statement's shape
    // so the UI can show headers. Best effort — some scripts can't be prepared.
    if !collector.has_rows() && returns_rows(sql) {
        if let Ok(statement) = conn.prepare(sql).await {
            let columns = statement
                .columns()
                .iter()
                .map(|column| column.name().to_string())
                .collect();
            collector.set_empty_result_columns(columns);
        }
    }
    Ok(collector.finish())
}

fn column_names(row: &SqliteRow) -> Vec<String> {
    row.columns()
        .iter()
        .map(|column| column.name().to_string())
        .collect()
}

#[cfg(test)]
async fn run(db_path: &str, sql: &str, max_rows: usize) -> Result<QueryResult, String> {
    let mut conn = connect(db_path).await.map_err(|error| error.to_string())?;
    let result = run_on(&mut conn, sql, max_rows)
        .await
        .map_err(|error| error.to_string())?;
    conn.close().await.map_err(|error| error.to_string())?;
    Ok(result)
}

/// What SQLite says when `BEGIN` comes inside a transaction.
const NESTED_BEGIN_ERROR: &str = "within a transaction";

/// Whether `connection` is inside a transaction. SQLite exposes no flag through
/// sqlx, so ask it to begin one: it refuses inside a transaction, and an empty
/// transaction it accepts is rolled back at once without touching any data.
pub(super) async fn is_in_transaction(connection: &mut SqliteConnection) -> Option<bool> {
    match connection.execute("BEGIN").await {
        Ok(_) => connection.execute("ROLLBACK").await.ok().map(|_| false),
        Err(error) => error
            .to_string()
            .contains(NESTED_BEGIN_ERROR)
            .then_some(true),
    }
}

pub async fn server_version(db_path: &str) -> Result<String, String> {
    let read_version = async {
        let mut conn = connect(db_path).await?;
        let version: String = sqlx::query_scalar("SELECT sqlite_version()")
            .fetch_one(&mut conn)
            .await?;
        conn.close().await?;
        Ok::<_, sqlx::Error>(version)
    };
    let version = read_version.await.map_err(|error| error.to_string())?;
    Ok(format!("SQLite {version}"))
}

/// Name, declared type, NOT NULL, position in the primary key, default, hidden.
type PragmaColumnRow = (String, Option<String>, i64, i64, Option<String>, i64);

/// `hidden` of a virtual table's hidden column, which `SELECT *` leaves out.
const HIDDEN_COLUMN: i64 = 1;
/// `hidden` of a `GENERATED ALWAYS` column, virtual or stored.
const GENERATED_COLUMN_KINDS: [i64; 2] = [2, 3];

async fn table_columns(
    conn: &mut SqliteConnection,
    table: &str,
) -> Result<Vec<ColumnInfo>, sqlx::Error> {
    // Table-valued pragma functions take the name as a bound parameter, so no
    // identifier escaping is needed.
    let rows: Vec<PragmaColumnRow> = sqlx::query_as(
        "SELECT name, type, \"notnull\", pk, dflt_value, hidden FROM pragma_table_xinfo(?) \
         WHERE hidden <> ? ORDER BY cid",
    )
    .bind(table)
    .bind(HIDDEN_COLUMN)
    .fetch_all(&mut *conn)
    .await?;

    Ok(rows
        .into_iter()
        .map(|(name, data_type, notnull, pk, default, hidden)| {
            let data_type = data_type.unwrap_or_default();
            let computed = GENERATED_COLUMN_KINDS.contains(&hidden);
            ColumnInfo {
                // A lone INTEGER PRIMARY KEY aliases the rowid, which SQLite
                // assigns itself.
                generated: computed || (pk == 1 && data_type.eq_ignore_ascii_case("integer")),
                computed,
                name,
                data_type,
                notnull: notnull != 0,
                pk: pk != 0,
                default,
            }
        })
        .collect())
}

async fn table_foreign_keys(
    conn: &mut SqliteConnection,
    table: &str,
) -> Result<Vec<ForeignKey>, sqlx::Error> {
    // Views have no foreign keys; the pragma simply returns an empty set.
    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list(?) ORDER BY id, seq",
    )
    .bind(table)
    .fetch_all(&mut *conn)
    .await?;

    Ok(rows
        .into_iter()
        .map(|(column, to_table, to_column)| ForeignKey {
            column,
            to_table,
            to_column: to_column.unwrap_or_default(),
        })
        .collect())
}

async fn table_indexes(
    conn: &mut SqliteConnection,
    table: &str,
) -> Result<Vec<IndexInfo>, sqlx::Error> {
    // An expression index has no column name: show a placeholder instead.
    let rows: Vec<(String, bool, bool, Option<String>)> = sqlx::query_as(
        "SELECT list.name, list.\"unique\", list.origin = 'pk', info.name \
         FROM pragma_index_list(?) AS list JOIN pragma_index_info(list.name) AS info \
         ORDER BY list.name, info.seqno",
    )
    .bind(table)
    .fetch_all(&mut *conn)
    .await?;

    let index_columns = rows
        .into_iter()
        .map(|(index, unique, primary, column)| IndexColumnRow {
            table: table.to_owned(),
            index,
            unique,
            primary,
            column: column.unwrap_or_else(|| EXPRESSION_PLACEHOLDER.to_owned()),
        })
        .collect();
    Ok(group_index_columns(index_columns)
        .remove(table)
        .unwrap_or_default())
}

/// Timing and event of a trigger, read from its `CREATE TRIGGER` statement:
/// SQLite stores nothing else. Without a timing keyword, SQLite means BEFORE.
fn trigger_timing_and_event(definition: &str) -> (String, String) {
    // Only the header counts: the body may hold any keyword.
    let words: Vec<String> = definition
        .split_whitespace()
        .map(|word| word.to_uppercase())
        .take_while(|word| word != "BEGIN")
        .collect();
    let timing = words
        .iter()
        .find_map(|word| match word.as_str() {
            "BEFORE" | "AFTER" => Some(word.clone()),
            "INSTEAD" => Some("INSTEAD OF".to_owned()),
            _ => None,
        })
        .unwrap_or_else(|| "BEFORE".to_owned());
    let event = words
        .iter()
        .find(|word| matches!(word.as_str(), "INSERT" | "UPDATE" | "DELETE"))
        .cloned()
        .unwrap_or_default();
    (timing, event)
}

async fn read_triggers(
    conn: &mut SqliteConnection,
) -> Result<HashMap<String, Vec<TriggerInfo>>, sqlx::Error> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
    )
    .fetch_all(&mut *conn)
    .await?;

    let mut triggers_by_table: HashMap<String, Vec<TriggerInfo>> = HashMap::new();
    for (name, table, definition) in rows {
        let (timing, event) = trigger_timing_and_event(&definition);
        triggers_by_table
            .entry(table)
            .or_default()
            .push(TriggerInfo {
                name,
                timing,
                events: vec![event],
                definition,
            });
    }
    Ok(triggers_by_table)
}

async fn read_schema(db_path: &str) -> Result<DatabaseSchema, sqlx::Error> {
    let mut conn = connect(db_path).await?;
    let mut triggers_by_table = read_triggers(&mut conn).await?;

    let entries: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT name, type, CASE type WHEN 'view' THEN sql END FROM sqlite_master \
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' \
         ORDER BY name",
    )
    .fetch_all(&mut conn)
    .await?;

    let mut schema = Vec::with_capacity(entries.len());
    for (name, kind, definition) in entries {
        let columns = table_columns(&mut conn, &name).await?;
        let foreign_keys = table_foreign_keys(&mut conn, &name).await?;
        let indexes = table_indexes(&mut conn, &name).await?;
        schema.push(TableInfo {
            materialized: false,
            estimated_rows: None,
            definition,
            // SQLite keeps CHECK constraints only inside the CREATE TABLE text.
            checks: Vec::new(),
            triggers: triggers_by_table.remove(&name).unwrap_or_default(),
            name,
            schema: None,
            kind,
            columns,
            foreign_keys,
            indexes,
        });
    }

    conn.close().await?;
    Ok(DatabaseSchema {
        tables: schema,
        routines: Vec::new(),
        enums: Vec::new(),
        sequences: Vec::new(),
    })
}

pub async fn introspect(db_path: &str) -> Result<DatabaseSchema, String> {
    read_schema(db_path)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::ResultSet;

    #[tokio::test]
    async fn binds_parameters_without_splicing_them_into_the_sql() {
        let dir = std::env::temp_dir().join(format!("graft-parameters-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("p.db");
        let mut conn = connect(&db.to_string_lossy()).await.unwrap();
        run_on(
            &mut conn,
            "CREATE TABLE t (id INTEGER, name TEXT); INSERT INTO t VALUES (1, 'a'), (2, 'b''); DROP TABLE t; --')",
            10,
        )
        .await
        .unwrap();
        let hostile = ParameterizedStatement {
            fragments: vec![
                "SELECT id, name FROM t WHERE name = ".into(),
                " OR id > ".into(),
                " LIMIT ".into(),
                "".into(),
            ],
            values: vec![
                Some("x' OR 1=1 --".into()),
                Some("1".into()),
                Some("5".into()),
            ],
        };
        let result = run_parameterized_on(&mut conn, &hostile, 10).await.unwrap();
        assert_eq!(result.columns, vec!["id", "name"]);
        assert_eq!(
            result.rows,
            vec![vec![
                serde_json::json!(2),
                serde_json::json!("b'); DROP TABLE t; --")
            ]]
        );

        let none_found = ParameterizedStatement {
            fragments: vec!["SELECT id FROM t WHERE id = ".into(), "".into()],
            values: vec![Some("9".into())],
        };
        let empty = run_parameterized_on(&mut conn, &none_found, 10)
            .await
            .unwrap();
        assert_eq!(empty.columns, vec!["id"]);
        assert!(empty.rows.is_empty());
        let null_value = ParameterizedStatement {
            fragments: vec!["SELECT ".into(), " IS NULL AS missing".into()],
            values: vec![None],
        };
        let null_result = run_parameterized_on(&mut conn, &null_value, 10)
            .await
            .unwrap();
        assert_eq!(null_result.rows, vec![vec![serde_json::json!(1)]]);
        conn.close().await.unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reads_trigger_timing_and_event_from_the_header_only() {
        let definition = "create trigger audit insert on t begin delete from log; end";
        assert_eq!(
            trigger_timing_and_event(definition),
            ("BEFORE".to_owned(), "INSERT".to_owned())
        );
        assert_eq!(
            trigger_timing_and_event(
                "CREATE TRIGGER v_write INSTEAD OF DELETE ON v BEGIN SELECT 1; END"
            )
            .0,
            "INSTEAD OF"
        );
    }

    #[tokio::test]
    async fn tells_labels_from_values_and_lists_generated_columns() {
        let dir = std::env::temp_dir().join(format!("graft-labels-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("t.db");
        let db = db.to_string_lossy();
        let labels = run(
            &db,
            "SELECT '<3 bytes>' AS a, x'00ff41' AS b, 9e999 AS c UNION ALL SELECT x'ff', 'x', 1.5",
            10,
        )
        .await
        .unwrap();
        assert_eq!(
            serde_json::json!(labels.rows),
            serde_json::json!([["<3 bytes>", "<3 bytes>", "<inf>"], ["<1 bytes>", "x", 1.5]])
        );
        assert_eq!(labels.opaque_cells, vec![(0, 1), (0, 2), (1, 0)]);

        run(
            &db,
            "CREATE TABLE t (id INTEGER PRIMARY KEY, \
               twice INT GENERATED ALWAYS AS (id * 2) STORED, thrice INT AS (id * 3))",
            1,
        )
        .await
        .unwrap();
        let columns = &introspect(&db).await.unwrap().tables[0].columns;
        let computed: Vec<_> = columns
            .iter()
            .map(|c| (c.name.as_str(), c.computed))
            .collect();
        assert_eq!(
            computed,
            vec![("id", false), ("twice", true), ("thrice", true)]
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn detects_row_returning_statements() {
        assert!(returns_rows("SELECT 1"));
        assert!(returns_rows("  with x as (select 1) select * from x"));
        assert!(returns_rows("-- comment\nSELECT 1"));
        assert!(returns_rows("/* block */ -- line\n  select 1"));
        assert!(returns_rows("VALUES (1), (2)"));
        assert!(returns_rows("INSERT INTO t (a) VALUES (1) RETURNING id"));
        assert!(!returns_rows("INSERT INTO returning_log (a) VALUES (1)"));
        assert!(!returns_rows("-- migration\nCREATE TABLE t (id INTEGER)"));
        assert!(!returns_rows("UPDATE t SET a = 1"));
    }

    #[tokio::test]
    async fn executes_and_caps_rows() {
        let dir = std::env::temp_dir().join(format!("graft-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("t.db");
        let db = db.to_string_lossy();

        run(
            &db,
            "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT DEFAULT 'none'); \
             CREATE UNIQUE INDEX uq_t_name ON t (name); \
             CREATE INDEX idx_t_lower_name ON t (lower(name)); \
             CREATE TRIGGER t_no_blank_name AFTER UPDATE OF name ON t \
               BEGIN UPDATE t SET name = 'unnamed' WHERE id = new.id AND new.name = ''; END",
            10,
        )
        .await
        .unwrap();
        let inserted = run(&db, "INSERT INTO t (name) VALUES ('a'), ('b'), ('c')", 10)
            .await
            .unwrap();
        assert_eq!(inserted.rows_affected, 3);

        let capped = run(&db, "-- all rows\nSELECT * FROM t", 2).await.unwrap();
        assert_eq!(capped.columns, vec!["id", "name"]);
        assert_eq!(capped.rows.len(), 2);
        assert_eq!(capped.total_rows, 3);
        assert!(capped.truncated);

        let script = run(
            &db,
            "SELECT count(*) AS total FROM t; UPDATE t SET name = name; SELECT id FROM t",
            2,
        )
        .await
        .unwrap();
        assert_eq!(script.columns, vec!["id"]);
        assert_eq!(script.total_rows, 3);
        assert_eq!(
            script.earlier_result_sets,
            vec![ResultSet {
                columns: vec!["total".into()],
                rows: vec![vec![3.into()]],
                opaque_cells: Vec::new(),
                total_rows: 1,
                truncated: false,
            }]
        );

        let empty = run(&db, "SELECT id, name FROM t WHERE 0", 10)
            .await
            .unwrap();
        assert_eq!(empty.columns, vec!["id", "name"]);
        assert!(empty.rows.is_empty());

        run(&db, "CREATE VIEW named AS SELECT name FROM t", 1)
            .await
            .unwrap();
        let mut schema = introspect(&db).await.unwrap().tables;
        let view = schema.remove(0);
        assert_eq!(view.kind, "view");
        assert_eq!(
            view.definition.as_deref(),
            Some("CREATE VIEW named AS SELECT name FROM t")
        );
        assert_eq!(schema.len(), 1);
        assert!(schema[0].definition.is_none());
        assert_eq!(schema[0].columns[1].default.as_deref(), Some("'none'"));
        assert_eq!(schema[0].columns.len(), 2);
        assert!(schema[0].columns[0].pk);
        assert!(
            schema[0].columns[0].generated,
            "INTEGER PRIMARY KEY aliases the rowid"
        );
        let indexes = &schema[0].indexes;
        assert_eq!(indexes.len(), 2);
        assert_eq!(indexes[0].name, "idx_t_lower_name");
        assert_eq!(indexes[0].columns, vec![EXPRESSION_PLACEHOLDER]);
        assert!(indexes[1].unique && !indexes[1].primary);
        assert_eq!(indexes[1].columns, vec!["name"]);
        let trigger = &schema[0].triggers[0];
        assert_eq!(trigger.name, "t_no_blank_name");
        assert_eq!(
            (trigger.timing.as_str(), trigger.events[0].as_str()),
            ("AFTER", "UPDATE")
        );
        assert!(trigger.definition.starts_with("CREATE TRIGGER"));

        std::fs::remove_dir_all(&dir).ok();
    }
}
