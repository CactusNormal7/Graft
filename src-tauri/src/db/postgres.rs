//! PostgreSQL engine.
//!
//! Block SQL goes through the *simple query protocol* (a bare `&str` with no
//! bound arguments): it accepts whole scripts with several statements, which
//! migrations need, and returns every value as text, so any type — including
//! enums, ranges or extension types — can be displayed without a dedicated
//! decoder.
//!
//! Introspection is limited to the schemas on the `search_path`, so table
//! names stay unqualified and the generated SQL works as written.

use futures_util::TryStreamExt;
use serde_json::Value;
use sqlx::postgres::{
    PgConnectOptions, PgConnection, PgDatabaseError, PgErrorPosition, PgRow, PgSslMode,
};
use sqlx::{Column, ConnectOptions, Connection, Either, Executor, Row, TypeInfo, ValueRef};

use super::results::{text_cell_to_json, Cell, ResultCollector};
use super::{
    connect_with_timeout, ColumnInfo, DatabaseSchema, EnumInfo, ForeignKey, IndexInfo,
    ParameterizedStatement, QueryResult, RoutineInfo, SequenceInfo, ServerConnection, SslMode,
    TableInfo, TriggerInfo,
};

pub(super) async fn connect(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<PgConnection, String> {
    let (host, port) = server.endpoint().await?;
    let mut options = PgConnectOptions::new()
        .host(&host)
        .port(port)
        .database(&server.database)
        .username(&server.user)
        .ssl_mode(match server.ssl_mode {
            SslMode::Disable => PgSslMode::Disable,
            SslMode::Prefer => PgSslMode::Prefer,
            SslMode::Require => PgSslMode::Require,
        });
    if let Some(password) = password {
        options = options.password(password);
    }
    connect_with_timeout(server, options.connect()).await
}

fn cell_to_json(row: &PgRow, index: usize) -> Cell {
    let Ok(raw) = row.try_get_raw(index) else {
        return Value::Null.into();
    };
    if raw.is_null() {
        return Value::Null.into();
    }
    let type_name = raw.type_info().name().to_string();
    match raw.as_str() {
        Ok(text) => text_cell_to_json(text, &type_name).into(),
        Err(_) => Cell::Label(format!("<{type_name}>")),
    }
}

fn column_names(row: &PgRow) -> Vec<String> {
    row.columns()
        .iter()
        .map(|column| column.name().to_string())
        .collect()
}

/// Run a block's SQL on an open connection (a session kept between blocks).
pub(super) async fn run_on(
    connection: &mut PgConnection,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    let mut collector = ResultCollector::new(max_rows);
    let mut outcomes = connection.fetch_many(sql);
    while let Some(outcome) = outcomes.try_next().await? {
        match outcome {
            Either::Left(statement) => collector.end_statement(statement.rows_affected()),
            Either::Right(row) => collector.add_row(
                || column_names(&row),
                || {
                    (0..row.len())
                        .map(|index| cell_to_json(&row, index))
                        .collect()
                },
            ),
        }
    }
    Ok(collector.finish())
}

/// Run one statement in a read-only transaction on a fresh connection, then
/// roll back. Preparing it first (Parse) refuses several statements, so a
/// `COMMIT; DELETE …` can't step out of the transaction; the `SELECT 1` run
/// inside it first makes its read-only mode final. The statement itself then
/// goes through the simple protocol, for text results like a block's.
pub(super) async fn run_read_only(
    server: &ServerConnection,
    password: Option<&str>,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, String> {
    let mut connection = connect(server, password).await?;
    let outcome = run_read_only_on(&mut connection, sql, max_rows).await;
    // The answer is already read, and the server ends the transaction with the connection.
    let _ = connection.close().await;
    outcome.map_err(|error| error.to_string())
}

async fn run_read_only_on(
    connection: &mut PgConnection,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    connection.describe(sql).await?;
    connection.execute("BEGIN READ ONLY").await?;
    connection.execute("SELECT 1").await?;
    let result = run_on(connection, sql, max_rows).await;
    connection.execute("ROLLBACK").await?;
    result
}

/// Run one statement with `:name` parameters. The values are bound into
/// session settings with a prepared `set_config` (never spliced into SQL),
/// then the statement reads them back through the simple query protocol, so
/// its result keeps the text format every type can be shown in. Each read is
/// cast to the type the server infers for that spot (`id = :id` reads an
/// integer), as if it were a real `$n` parameter.
pub(super) async fn run_parameterized_on(
    connection: &mut PgConnection,
    statement: &ParameterizedStatement,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    let type_names = inferred_parameter_types(connection, statement).await?;
    for (index, value) in statement.values.iter().enumerate() {
        // A NULL needs no setting: the statement writes it as a constant below.
        let Some(value) = value else { continue };
        sqlx::query("SELECT set_config($1, $2, false)")
            .bind(parameter_setting(index + 1))
            .bind(value)
            .execute(&mut *connection)
            .await?;
    }
    let sql = statement.sql_with(|position| {
        let type_name = type_names.get(position - 1).map_or("text", String::as_str);
        match statement.values[position - 1] {
            None => format!("NULL::{type_name}"),
            Some(_) => format!(
                "current_setting('{}')::{type_name}",
                parameter_setting(position)
            ),
        }
    });
    run_on(connection, &sql, max_rows).await
}

/// The session setting holding parameter `position`; custom settings need a dotted name.
fn parameter_setting(position: usize) -> String {
    format!("graft.parameter_{position}")
}

/// The type the server infers for each `$n` of the statement, as SQL it can be cast to.
async fn inferred_parameter_types(
    connection: &mut PgConnection,
    statement: &ParameterizedStatement,
) -> Result<Vec<String>, sqlx::Error> {
    let described = connection
        .describe(&statement.sql_with(|position| format!("${position}")))
        .await?;
    let Some(Either::Left(types)) = described.parameters() else {
        return Ok(Vec::new());
    };
    let mut type_names = Vec::with_capacity(types.len());
    for type_info in types {
        let type_name = match type_info.oid() {
            // format_type quotes and schema-qualifies the name when needed (enums, domains).
            Some(oid) => {
                sqlx::query_scalar("SELECT format_type($1, NULL)")
                    .bind(oid)
                    .fetch_one(&mut *connection)
                    .await?
            }
            None => type_info.name().to_string(),
        };
        type_names.push(type_name);
    }
    Ok(type_names)
}

/// The server process serving `connection`, to cancel its statements.
pub(super) async fn backend_pid(connection: &mut PgConnection) -> Result<i32, String> {
    sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(connection)
        .await
        .map_err(|error| error.to_string())
}

/// SQLSTATE of a transaction that failed and now refuses every statement
/// until it is rolled back.
const IN_FAILED_TRANSACTION: &str = "25P02";

/// Whether `connection` is inside a transaction block. `now()` is frozen at
/// the start of the transaction while `statement_timestamp()` moves with each
/// statement: they differ only inside a block. Sent as a simple query: the
/// extended protocol's separate prepare step would move the statement time
/// away from `now()` outside a block too. A failed transaction answers with its
/// own error, which still means "open".
pub(super) async fn is_in_transaction(connection: &mut PgConnection) -> Option<bool> {
    match connection
        .fetch_one("SELECT now() <> statement_timestamp()")
        .await
    {
        Ok(row) => row.try_get::<bool, _>(0).ok(),
        Err(error) => {
            let code = error
                .as_database_error()
                .and_then(|database_error| database_error.code());
            (code.as_deref() == Some(IN_FAILED_TRANSACTION)).then_some(true)
        }
    }
}

/// Ask the server to cancel the statement `backend_pid` is running; the
/// statement then fails with "canceling statement due to user request".
pub(super) async fn cancel_backend(
    server: &ServerConnection,
    password: Option<&str>,
    backend_pid: i32,
) -> Result<(), String> {
    let mut connection = connect(server, password).await?;
    sqlx::query("SELECT pg_cancel_backend($1)")
        .bind(backend_pid)
        .execute(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection.close().await.map_err(|error| error.to_string())
}

/// Where PostgreSQL located an error in the submitted SQL, as a 0-based
/// character offset. None for other engines' errors and for errors raised
/// inside a function body (their position refers to the function's code).
pub(super) fn error_position(error: &sqlx::Error) -> Option<usize> {
    let database_error = error
        .as_database_error()?
        .try_downcast_ref::<PgDatabaseError>()?;
    match database_error.position()? {
        PgErrorPosition::Original(position) => position.checked_sub(1),
        PgErrorPosition::Internal { .. } => None,
    }
}

/// What PostgreSQL adds to an error's message: the objects still depending on
/// a role, the key already taken…
pub(super) fn error_detail(error: &sqlx::Error) -> Option<&str> {
    error
        .as_database_error()?
        .try_downcast_ref::<PgDatabaseError>()?
        .detail()
}

#[cfg(test)]
async fn run(
    server: &ServerConnection,
    password: Option<&str>,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, String> {
    let mut connection = connect(server, password).await?;
    let result = run_on(&mut connection, sql, max_rows)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(result)
}

pub async fn server_version(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<String, String> {
    let mut connection = connect(server, password).await?;
    let version: String = sqlx::query_scalar("SELECT current_setting('server_version')")
        .fetch_one(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(format!("PostgreSQL {version}"))
}

/// Schemas the user owns: system schemas and the temporary schemas of other
/// sessions are left out.
pub(super) const USER_SCHEMAS: &str = "n.nspname NOT IN ('pg_catalog', 'information_schema') \
     AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp\\_%'";

/// Tables, views and foreign tables.
pub(super) const RELATION_KINDS: &str = "c.relkind IN ('r', 'p', 'v', 'm', 'f')";

/// How SQL refers to relation `c` of schema `n`: bare when the `search_path`
/// finds it, `schema.table` otherwise. A name with a dot always gets its
/// schema: on its own it would read as `schema.table`.
pub(super) const RELATION_NAME: &str = "CASE WHEN pg_table_is_visible(c.oid) \
          AND strpos(c.relname, '.') = 0 THEN c.relname::text \
     ELSE n.nspname || '.' || c.relname END";

/// `pg_trigger.tgtype` bits (see `catalog/pg_trigger.h`).
const TRIGGER_BEFORE: i16 = 1 << 1;
const TRIGGER_INSERT: i16 = 1 << 2;
const TRIGGER_DELETE: i16 = 1 << 3;
const TRIGGER_UPDATE: i16 = 1 << 4;
const TRIGGER_TRUNCATE: i16 = 1 << 5;
const TRIGGER_INSTEAD: i16 = 1 << 6;

fn trigger_timing(trigger_type: i16) -> String {
    let timing = if trigger_type & TRIGGER_INSTEAD != 0 {
        "INSTEAD OF"
    } else if trigger_type & TRIGGER_BEFORE != 0 {
        "BEFORE"
    } else {
        "AFTER"
    };
    timing.to_owned()
}

fn trigger_events(trigger_type: i16) -> Vec<String> {
    [
        (TRIGGER_INSERT, "INSERT"),
        (TRIGGER_UPDATE, "UPDATE"),
        (TRIGGER_DELETE, "DELETE"),
        (TRIGGER_TRUNCATE, "TRUNCATE"),
    ]
    .into_iter()
    .filter(|(bit, _)| trigger_type & bit != 0)
    .map(|(_, event)| event.to_owned())
    .collect()
}

pub async fn introspect(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<DatabaseSchema, String> {
    let mut connection = connect(server, password).await?;
    let tables = read_tables(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    let routines = read_routines(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    let enums = read_enums(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    let sequences = read_sequences(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(DatabaseSchema {
        tables,
        routines,
        enums,
        sequences,
    })
}

/// User sequences, with the column that owns each one (a `serial` column, an
/// identity column, or `ALTER SEQUENCE … OWNED BY`); those an extension
/// installed are left out.
async fn read_sequences(connection: &mut PgConnection) -> Result<Vec<SequenceInfo>, sqlx::Error> {
    let rows: Vec<(String, String, String, i64, Option<String>)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, n.nspname::text, format_type(s.seqtypid, NULL), s.seqincrement, \
                (SELECT owner.relname || '.' || a.attname \
                 FROM pg_depend d \
                 JOIN pg_class owner ON owner.oid = d.refobjid \
                 JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid \
                 WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid \
                   AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') \
                 LIMIT 1) \
         FROM pg_sequence s \
         JOIN pg_class c ON c.oid = s.seqrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE {USER_SCHEMAS} \
           AND NOT EXISTS (SELECT 1 FROM pg_depend d \
                           WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') \
         ORDER BY n.nspname, c.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    Ok(rows
        .into_iter()
        .map(
            |(name, schema, data_type, increment, owned_by)| SequenceInfo {
                name,
                schema,
                data_type,
                increment,
                owned_by,
            },
        )
        .collect())
}

/// User enum types with their labels in order; those an extension installed
/// are left out.
async fn read_enums(connection: &mut PgConnection) -> Result<Vec<EnumInfo>, sqlx::Error> {
    let rows: Vec<(String, String, Vec<String>)> = sqlx::query_as(&format!(
        "SELECT CASE WHEN pg_type_is_visible(t.oid) THEN t.typname::text \
                     ELSE n.nspname || '.' || t.typname END, \
                n.nspname::text, \
                array_agg(e.enumlabel::text ORDER BY e.enumsortorder) \
         FROM pg_type t \
         JOIN pg_enum e ON e.enumtypid = t.oid \
         JOIN pg_namespace n ON n.oid = t.typnamespace \
         WHERE {USER_SCHEMAS} \
           AND NOT EXISTS (SELECT 1 FROM pg_depend d \
                           WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e') \
         GROUP BY t.oid, t.typname, n.nspname \
         ORDER BY n.nspname, t.typname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    Ok(rows
        .into_iter()
        .map(|(name, schema, values)| EnumInfo {
            name,
            schema,
            values,
        })
        .collect())
}

/// User functions and procedures; aggregates, window functions and those an
/// extension installed are left out.
async fn read_routines(connection: &mut PgConnection) -> Result<Vec<RoutineInfo>, sqlx::Error> {
    let rows: Vec<(String, String, String, String, String)> = sqlx::query_as(&format!(
        "SELECT CASE WHEN pg_function_is_visible(p.oid) THEN p.proname::text \
                     ELSE n.nspname || '.' || p.proname END, \
                n.nspname::text, \
                CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, \
                pg_get_function_identity_arguments(p.oid), \
                pg_get_functiondef(p.oid) \
         FROM pg_proc p \
         JOIN pg_namespace n ON n.oid = p.pronamespace \
         WHERE {USER_SCHEMAS} AND p.prokind IN ('f', 'p') \
           AND NOT EXISTS (SELECT 1 FROM pg_depend d \
                           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e') \
         ORDER BY n.nspname, p.proname, 4"
    ))
    .fetch_all(&mut *connection)
    .await?;

    Ok(rows
        .into_iter()
        .map(|(name, schema, kind, arguments, definition)| RoutineInfo {
            name,
            schema: Some(schema),
            kind,
            arguments,
            definition,
        })
        .collect())
}

/// Relation, name, type, NOT NULL, primary key, generated, computed, default.
type ColumnRow = (
    String,
    String,
    String,
    bool,
    bool,
    bool,
    bool,
    Option<String>,
);

/// Name, schema, kind, row estimate and (for a view) its definition.
type RelationRow = (String, String, String, bool, Option<i64>, Option<String>);

async fn read_tables(connection: &mut PgConnection) -> Result<Vec<TableInfo>, sqlx::Error> {
    // reltuples is -1 until the table is first analyzed (PostgreSQL 14+).
    let relations: Vec<RelationRow> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, n.nspname::text, \
                CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END, \
                c.relkind = 'm', \
                CASE WHEN c.relkind IN ('r', 'p') AND c.reltuples >= 0 THEN c.reltuples::bigint END, \
                CASE c.relkind \
                  WHEN 'v' THEN 'CREATE OR REPLACE VIEW ' || c.oid::regclass::text || E' AS\\n' || pg_get_viewdef(c.oid, true) \
                  WHEN 'm' THEN 'CREATE MATERIALIZED VIEW ' || c.oid::regclass::text || E' AS\\n' || pg_get_viewdef(c.oid, true) \
                END \
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE {USER_SCHEMAS} AND {RELATION_KINDS} \
         ORDER BY n.nspname, c.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    // A generated column's expression is not a default (attgenerated, PostgreSQL 12+).
    let columns: Vec<ColumnRow> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, a.attname::text, format_type(a.atttypid, a.atttypmod), \
                a.attnotnull, \
                COALESCE(a.attnum = ANY (pk.indkey), false), \
                a.attidentity <> '' OR a.attgenerated <> '' \
                  OR COALESCE(pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%', false), \
                a.attidentity = 'a' OR a.attgenerated <> '', \
                CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END \
         FROM pg_attribute a \
         JOIN pg_class c ON c.oid = a.attrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         LEFT JOIN pg_index pk ON pk.indrelid = c.oid AND pk.indisprimary \
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
         WHERE {USER_SCHEMAS} AND {RELATION_KINDS} AND a.attnum > 0 AND NOT a.attisdropped \
         ORDER BY c.oid, a.attnum"
    ))
    .fetch_all(&mut *connection)
    .await?;

    // The target is named like any relation: bare if the search_path finds it.
    let foreign_keys: Vec<(String, String, String, String)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, a.attname::text, \
                CASE WHEN pg_table_is_visible(target.oid) \
                          AND strpos(target.relname, '.') = 0 THEN target.relname::text \
                     ELSE target_namespace.nspname || '.' || target.relname END, \
                target_column.attname::text \
         FROM pg_constraint fk \
         JOIN pg_class c ON c.oid = fk.conrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         JOIN pg_class target ON target.oid = fk.confrelid \
         JOIN pg_namespace target_namespace ON target_namespace.oid = target.relnamespace \
         CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) AS pair(column_number, target_number) \
         JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = pair.column_number \
         JOIN pg_attribute target_column \
              ON target_column.attrelid = fk.confrelid AND target_column.attnum = pair.target_number \
         WHERE fk.contype = 'f' AND {USER_SCHEMAS} AND {RELATION_KINDS} \
         ORDER BY c.oid, fk.conname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    let checks: Vec<(String, String)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, pg_get_constraintdef(ck.oid, true) \
         FROM pg_constraint ck \
         JOIN pg_class c ON c.oid = ck.conrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE ck.contype = 'c' AND {USER_SCHEMAS} AND {RELATION_KINDS} \
         ORDER BY c.oid, ck.conname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    // pg_get_indexdef(index, n, true) prints the n-th key column, or its
    // expression for an expression index; INCLUDE columns are left out.
    let indexes: Vec<(String, String, Vec<String>, bool, bool)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, index_class.relname::text, \
                ARRAY(SELECT pg_get_indexdef(ix.indexrelid, key_number, true) \
                      FROM generate_series(1, ix.indnkeyatts) AS key_number ORDER BY key_number), \
                ix.indisunique, ix.indisprimary \
         FROM pg_index ix \
         JOIN pg_class index_class ON index_class.oid = ix.indexrelid \
         JOIN pg_class c ON c.oid = ix.indrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE {USER_SCHEMAS} AND {RELATION_KINDS} \
         ORDER BY c.oid, index_class.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    let triggers: Vec<(String, String, i16, String)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, t.tgname::text, t.tgtype, pg_get_triggerdef(t.oid, true) \
         FROM pg_trigger t \
         JOIN pg_class c ON c.oid = t.tgrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE NOT t.tgisinternal AND {USER_SCHEMAS} AND {RELATION_KINDS} \
         ORDER BY c.oid, t.tgname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    Ok(relations
        .into_iter()
        .map(
            |(name, schema, kind, materialized, estimated_rows, definition)| TableInfo {
                materialized,
                estimated_rows,
                definition,
                checks: checks
                    .iter()
                    .filter(|check| check.0 == name)
                    .map(|(_, check)| check.clone())
                    .collect(),
                triggers: triggers
                    .iter()
                    .filter(|trigger| trigger.0 == name)
                    .map(|(_, trigger, trigger_type, definition)| TriggerInfo {
                        name: trigger.clone(),
                        timing: trigger_timing(*trigger_type),
                        events: trigger_events(*trigger_type),
                        definition: definition.clone(),
                    })
                    .collect(),
                columns: columns
                    .iter()
                    .filter(|column| column.0 == name)
                    .map(
                        |(_, column, data_type, notnull, pk, generated, computed, default)| {
                            ColumnInfo {
                                name: column.clone(),
                                data_type: data_type.clone(),
                                notnull: *notnull,
                                pk: *pk,
                                generated: *generated,
                                computed: *computed,
                                // A serial's nextval(…) is implied by `generated`.
                                default: if *generated { None } else { default.clone() },
                            }
                        },
                    )
                    .collect(),
                foreign_keys: foreign_keys
                    .iter()
                    .filter(|foreign_key| foreign_key.0 == name)
                    .map(|(_, column, to_table, to_column)| ForeignKey {
                        column: column.clone(),
                        to_table: to_table.clone(),
                        to_column: to_column.clone(),
                    })
                    .collect(),
                indexes: indexes
                    .iter()
                    .filter(|index| index.0 == name)
                    .map(|(_, index, columns, unique, primary)| IndexInfo {
                        name: index.clone(),
                        columns: columns.clone(),
                        unique: *unique,
                        primary: *primary,
                    })
                    .collect(),
                schema: Some(schema),
                name,
                kind,
            },
        )
        .collect())
}

/// Integration tests against a real server, enabled by setting
/// `GRAFT_TEST_POSTGRES` to `host:port:database:user:password`.
#[cfg(test)]
mod tests {
    use super::super::ssh_tunnel::SshTunnelConfig;
    use super::super::test_support::server_from_env;
    use super::*;

    #[tokio::test]
    async fn casts_bound_parameters_to_the_type_the_server_infers() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let mut connection = connect(&server, Some(password.as_str())).await.unwrap();
        run_on(
            &mut connection,
            "CREATE TEMP TABLE graft_parameters (id int, name text, born date); \
             INSERT INTO graft_parameters VALUES (1, 'a', '2020-01-01'), (2, 'b', '2021-06-01')",
            10,
        )
        .await
        .unwrap();
        let statement = ParameterizedStatement {
            fragments: vec![
                "SELECT name FROM graft_parameters WHERE id >= ".into(),
                " AND born > ".into(),
                " AND name <> ".into(),
                " LIMIT ".into(),
                "".into(),
            ],
            values: vec![
                Some("1".into()),
                Some("2020-06-01".into()),
                Some("x' OR '1'='1".into()),
                Some("10".into()),
            ],
        };
        let result = run_parameterized_on(&mut connection, &statement, 10)
            .await
            .unwrap();
        assert_eq!(result.rows, vec![vec![serde_json::json!("b")]]);

        let null_date = ParameterizedStatement {
            fragments: vec![
                "SELECT count(*) FROM graft_parameters WHERE born IS DISTINCT FROM ".into(),
                "".into(),
            ],
            values: vec![None],
        };
        let counted = run_parameterized_on(&mut connection, &null_date, 10)
            .await
            .unwrap();
        assert_eq!(counted.rows, vec![vec![serde_json::json!(2)]]);

        let bad_integer = ParameterizedStatement {
            fragments: vec![
                "SELECT * FROM graft_parameters WHERE id = ".into(),
                "".into(),
            ],
            values: vec![Some("abc".into())],
        };
        let error = run_parameterized_on(&mut connection, &bad_integer, 10)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("integer"), "{error}");
        connection.close().await.unwrap();
    }

    #[test]
    fn decodes_trigger_timing_and_events() {
        let before_insert_or_delete = TRIGGER_BEFORE | TRIGGER_INSERT | TRIGGER_DELETE;
        assert_eq!(trigger_timing(before_insert_or_delete), "BEFORE");
        assert_eq!(
            trigger_events(before_insert_or_delete),
            vec!["INSERT", "DELETE"]
        );
        assert_eq!(
            trigger_timing(TRIGGER_INSTEAD | TRIGGER_UPDATE),
            "INSTEAD OF"
        );
        assert_eq!(trigger_timing(TRIGGER_TRUNCATE), "AFTER");
    }

    #[tokio::test]
    async fn locates_a_syntax_error_in_the_submitted_sql() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let mut connection = connect(&server, Some(password.as_str())).await.unwrap();
        let sql = "SELECT 1;\nSELECT * FORM graft_nowhere";
        let error = run_on(&mut connection, sql, 10).await.unwrap_err();
        let position = error_position(&error).expect("PostgreSQL reports a position");
        assert!(sql[position..].starts_with("FORM"));
        connection.close().await.unwrap();
    }

    #[tokio::test]
    async fn runs_scripts_and_reads_the_schema() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let password = Some(password.as_str());
        run(
            &server,
            password,
            "DROP MATERIALIZED VIEW IF EXISTS graft_totals; DROP SEQUENCE IF EXISTS graft_invoice_numbers; \
             DROP VIEW IF EXISTS graft_vips; DROP TABLE IF EXISTS graft_orders, graft_customers; \
             DROP TYPE IF EXISTS graft_status; DROP SCHEMA IF EXISTS graft_archive CASCADE",
            10,
        )
        .await
        .unwrap();
        let created = run(
            &server,
            password,
            "CREATE TYPE graft_status AS ENUM ('open', 'paid', 'void');\n\
             CREATE TABLE graft_customers (id serial PRIMARY KEY, name text NOT NULL, vip boolean, \
               country char(2) DEFAULT 'eu' CHECK (country <> ''));\n\
             CREATE TABLE graft_orders (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, \
               customer_id int REFERENCES graft_customers(id), total numeric(10,2), placed_on date, \
               doubled numeric GENERATED ALWAYS AS (total * 2) STORED);\n\
             INSERT INTO graft_customers (name, vip) VALUES ('Ada', true), ('Linus', false);\n\
             CREATE INDEX graft_orders_double_total ON graft_orders ((total * 2));\n\
             CREATE SCHEMA graft_archive;\n\
             CREATE TYPE graft_archive.graft_level AS ENUM ('low', 'high');\n\
             CREATE TABLE graft_archive.graft_orders (id int PRIMARY KEY, \
               customer_id int REFERENCES graft_customers(id));\n\
             CREATE FUNCTION graft_archive.graft_touch() RETURNS trigger LANGUAGE plpgsql \
               AS $$ BEGIN RETURN NEW; END $$;\n\
             CREATE PROCEDURE graft_archive.graft_purge(older_than date) LANGUAGE sql \
               AS $$ DELETE FROM graft_orders WHERE placed_on < older_than $$;\n\
             CREATE TRIGGER graft_orders_touch BEFORE INSERT OR UPDATE ON graft_orders \
               FOR EACH ROW EXECUTE FUNCTION graft_archive.graft_touch();\n\
             CREATE MATERIALIZED VIEW graft_totals AS SELECT customer_id, sum(total) AS total \
               FROM graft_orders GROUP BY customer_id;\n\
             CREATE SEQUENCE graft_invoice_numbers INCREMENT BY 10;",
            10,
        )
        .await
        .unwrap();
        assert_eq!(created.rows_affected, 2);

        let selected = run(
            &server,
            password,
            "INSERT INTO graft_orders (customer_id, total, placed_on) VALUES (1, 12.50, '2026-12-16');\n\
             SELECT c.id, c.name, c.vip, o.total, o.placed_on FROM graft_customers c \
             LEFT JOIN graft_orders o ON o.customer_id = c.id ORDER BY c.id",
            1,
        )
        .await
        .unwrap();
        assert_eq!(
            selected.columns,
            vec!["id", "name", "vip", "total", "placed_on"]
        );

        let script = run(
            &server,
            password,
            "SELECT count(*) AS customers FROM graft_customers; SELECT name FROM graft_customers ORDER BY id",
            10,
        )
        .await
        .unwrap();
        assert_eq!(script.columns, vec!["name"]);
        assert_eq!(script.earlier_result_sets.len(), 1);
        assert_eq!(script.earlier_result_sets[0].columns, vec!["customers"]);
        assert_eq!(script.earlier_result_sets[0].total_rows, 1);
        assert_eq!(selected.total_rows, 2);
        assert!(selected.truncated);
        assert_eq!(
            selected.rows[0],
            vec![
                Value::from(1),
                Value::from("Ada"),
                Value::Bool(true),
                Value::from(12.5),
                Value::from("2026-12-16")
            ]
        );

        let error = run(&server, password, "SELECT * FROM graft_missing_table", 10).await;
        assert!(error.unwrap_err().contains("graft_missing_table"));

        run(
            &server,
            password,
            "ANALYZE graft_customers; \
             CREATE VIEW graft_vips AS SELECT id, name FROM graft_customers WHERE vip",
            1,
        )
        .await
        .unwrap();
        let introspected = introspect(&server, password).await.unwrap();
        let schema = &introspected.tables;
        let customers_table = schema
            .iter()
            .find(|table| table.name == "graft_customers")
            .unwrap();
        let country = customers_table
            .columns
            .iter()
            .find(|column| column.name == "country");
        assert_eq!(
            customers_table.checks.len(),
            1,
            "{:?}",
            customers_table.checks
        );
        assert!(customers_table.checks[0].starts_with("CHECK ("));
        assert!(customers_table.checks[0].contains("country"));
        assert_eq!(country.unwrap().default.as_deref(), Some("'eu'::bpchar"));
        assert!(
            customers_table.columns[0].default.is_none(),
            "a serial's nextval is not a default"
        );
        let vips = schema
            .iter()
            .find(|table| table.name == "graft_vips")
            .unwrap();
        assert_eq!(vips.kind, "view");
        let definition = vips.definition.as_deref().unwrap();
        assert!(
            definition.starts_with("CREATE OR REPLACE VIEW graft_vips AS\n"),
            "{definition}"
        );
        assert!(definition.contains("WHERE vip"), "{definition}");
        let orders = schema
            .iter()
            .find(|table| table.name == "graft_orders")
            .unwrap();
        assert_eq!(orders.kind, "table");
        assert!(orders.columns[0].pk && orders.columns[0].generated);
        assert!(orders.columns[0].computed, "identity ALWAYS");
        assert!(orders.columns[4].computed && !orders.columns[2].computed);
        assert_eq!(orders.foreign_keys[0].to_table, "graft_customers");
        assert_eq!(orders.foreign_keys[0].to_column, "id");
        let customers = schema
            .iter()
            .find(|table| table.name == "graft_customers")
            .unwrap();
        assert!(customers.columns[0].generated, "serial is generated");
        assert!(!customers.columns[0].computed, "serial takes a value");
        assert_eq!(customers.estimated_rows, Some(2), "analyzed: reltuples");
        let primary = orders.indexes.iter().find(|index| index.primary).unwrap();
        assert_eq!(primary.columns, vec!["id"]);
        assert!(orders
            .indexes
            .iter()
            .any(|index| index.columns == vec!["(total * 2::numeric)"]));

        let archived = schema
            .iter()
            .find(|table| table.name == "graft_archive.graft_orders")
            .expect("a schema outside the search_path is listed, qualified");
        assert_eq!(archived.schema.as_deref(), Some("graft_archive"));
        assert_eq!(archived.foreign_keys[0].to_table, "graft_customers");

        let trigger = &orders.triggers[0];
        assert_eq!(trigger.name, "graft_orders_touch");
        assert_eq!(trigger.timing, "BEFORE");
        assert_eq!(trigger.events, vec!["INSERT", "UPDATE"]);
        assert!(trigger
            .definition
            .starts_with("CREATE TRIGGER graft_orders_touch"));
        let purge = introspected
            .routines
            .iter()
            .find(|routine| routine.name == "graft_archive.graft_purge")
            .expect("routines outside the search_path are listed, qualified");
        assert_eq!(purge.kind, "procedure");
        assert_eq!(purge.arguments, "IN older_than date");
        assert!(purge.definition.contains("CREATE OR REPLACE PROCEDURE"));
        assert!(customers.columns[1].notnull);

        let status = introspected
            .enums
            .iter()
            .find(|enum_type| enum_type.name == "graft_status")
            .unwrap();
        assert_eq!(status.values, vec!["open", "paid", "void"]);

        let totals = introspected
            .tables
            .iter()
            .find(|table| table.name == "graft_totals")
            .unwrap();
        assert!(totals.materialized && totals.kind == "view");
        assert!(introspected
            .tables
            .iter()
            .filter(|table| table.name != "graft_totals")
            .all(|table| !table.materialized));

        let invoice_numbers = introspected
            .sequences
            .iter()
            .find(|sequence| sequence.name == "graft_invoice_numbers")
            .unwrap();
        assert_eq!(invoice_numbers.increment, 10);
        assert_eq!(invoice_numbers.data_type, "bigint");
        assert_eq!(invoice_numbers.owned_by, None);
        let serial = introspected
            .sequences
            .iter()
            .find(|sequence| sequence.name == "graft_customers_id_seq")
            .unwrap();
        assert_eq!(serial.owned_by.as_deref(), Some("graft_customers.id"));
        let identity = introspected
            .sequences
            .iter()
            .find(|sequence| sequence.name == "graft_orders_id_seq")
            .unwrap();
        assert_eq!(identity.owned_by.as_deref(), Some("graft_orders.id"));
        assert!(introspected
            .enums
            .iter()
            .any(|enum_type| enum_type.name == "graft_archive.graft_level"
                && enum_type.schema == "graft_archive"));

        assert!(server_version(&server, password)
            .await
            .unwrap()
            .starts_with("PostgreSQL"));
        run(
            &server,
            password,
            "DROP SCHEMA graft_archive CASCADE; DROP VIEW graft_vips; \
             DROP MATERIALIZED VIEW graft_totals; DROP SEQUENCE graft_invoice_numbers; \
             DROP TABLE graft_orders, graft_customers; DROP TYPE graft_status",
            10,
        )
        .await
        .unwrap();
    }

    /// Runs only with both `GRAFT_TEST_POSTGRES` and `GRAFT_TEST_SSH`
    /// (`user@host[:port]`, key access): reaches the server through a tunnel.
    #[tokio::test]
    async fn connects_through_an_ssh_tunnel() {
        let Some((mut server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let Ok(ssh_target) = std::env::var("GRAFT_TEST_SSH") else {
            return;
        };
        let (user, address) = ssh_target.split_once('@').unwrap();
        let (host, port) = address.split_once(':').unwrap_or((address, "22"));
        server.ssh = Some(SshTunnelConfig {
            host: host.into(),
            port: port.parse().unwrap(),
            user: user.into(),
        });
        let version = server_version(&server, Some(password.as_str()))
            .await
            .unwrap();
        assert!(version.starts_with("PostgreSQL"), "{version}");
    }
}
