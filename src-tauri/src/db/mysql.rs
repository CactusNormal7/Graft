//! MySQL / MariaDB engine.
//!
//! Block SQL is sent as a plain text query (no bound arguments), which accepts
//! scripts with several statements and returns every value as text; numbers
//! and booleans are restored from the column type.
//!
//! Introspection covers the connection's database (`DATABASE()`).
//! `information_schema` columns are cast to `CHAR` because some servers report
//! them as binary strings.

use std::collections::HashMap;

use futures_util::TryStreamExt;
use serde_json::Value;
use sqlx::mysql::{
    MySqlConnectOptions, MySqlConnection, MySqlDatabaseError, MySqlRow, MySqlSslMode,
};
use sqlx::{Column, ConnectOptions, Connection, Either, Executor, Row, TypeInfo, ValueRef};

use super::results::{bytes_label, text_cell_to_json, Cell, ResultCollector};
use super::{
    connect_with_timeout, group_index_columns, integer_value, ColumnInfo, DatabaseSchema,
    ForeignKey, IndexColumnRow, ParameterizedStatement, QueryResult, RoutineInfo, ServerConnection,
    SslMode, TableInfo, TriggerInfo, EXPRESSION_PLACEHOLDER,
};

pub(super) async fn connect(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<MySqlConnection, String> {
    let (host, port) = server.endpoint().await?;
    let mut options = MySqlConnectOptions::new()
        .host(&host)
        .port(port)
        .database(&server.database)
        .username(&server.user)
        .ssl_mode(match server.ssl_mode {
            SslMode::Disable => MySqlSslMode::Disabled,
            SslMode::Prefer => MySqlSslMode::Preferred,
            SslMode::Require => MySqlSslMode::Required,
        });
    if let Some(password) = password {
        options = options.password(password);
    }
    connect_with_timeout(server, options.connect()).await
}

fn cell_to_json(row: &MySqlRow, index: usize) -> Cell {
    let Ok(raw) = row.try_get_raw(index) else {
        return Value::Null.into();
    };
    if raw.is_null() {
        return Value::Null.into();
    }
    let type_name = raw.type_info().name().to_string();
    // Text-protocol values are raw bytes; binary columns may not be UTF-8.
    match row.try_get_unchecked::<Vec<u8>, _>(index) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => text_cell_to_json(&text, &type_name).into(),
            Err(error) => bytes_label(error.into_bytes().len()),
        },
        Err(_) => Cell::Label(format!("<{type_name}>")),
    }
}

fn column_names(row: &MySqlRow) -> Vec<String> {
    row.columns()
        .iter()
        .map(|column| column.name().to_string())
        .collect()
}

/// Run a block's SQL on an open connection (a session kept between blocks).
pub(super) async fn run_on(
    connection: &mut MySqlConnection,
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

/// Run one statement read-only on a fresh connection: the session and its
/// transaction are both read-only, so even a DDL statement's implicit commit
/// lands in a read-only transaction. Preparing it first refuses several
/// statements; it then runs through the text protocol, like a block.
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
    connection: &mut MySqlConnection,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    connection.describe(sql).await?;
    connection
        .execute("SET SESSION TRANSACTION READ ONLY")
        .await?;
    connection.execute("START TRANSACTION READ ONLY").await?;
    let result = run_on(connection, sql, max_rows).await;
    connection.execute("ROLLBACK").await?;
    result
}

/// Run one statement with `:name` parameters as a server-side prepared
/// statement driven from SQL: the statement and the values are bound into user
/// variables with prepared `SET`s (never spliced into SQL), then `PREPARE` and
/// `EXECUTE … USING` run it. Going through `EXECUTE` keeps the text protocol,
/// so the result decodes like any other block's, and the values act as
/// literals: no collation clash with columns, and `LIMIT ?` is accepted.
pub(super) async fn run_parameterized_on(
    connection: &mut MySqlConnection,
    statement: &ParameterizedStatement,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    sqlx::query(&format!("SET {STATEMENT_VARIABLE} = ?"))
        .bind(statement.sql_with(|_| "?".to_string()))
        .execute(&mut *connection)
        .await?;
    for (index, value) in statement.values.iter().enumerate() {
        let assignment = format!("SET {} = ?", parameter_variable(index + 1));
        let query = sqlx::query(&assignment);
        let query = match value.as_deref() {
            None => query.bind(None::<String>),
            Some(text) => match integer_value(text) {
                Some(number) => query.bind(number),
                None => query.bind(text),
            },
        };
        query.execute(&mut *connection).await?;
    }
    // Preparing again under the same name replaces the previous statement, so
    // it is never deallocated explicitly.
    connection
        .execute(format!("PREPARE {PREPARED_STATEMENT} FROM {STATEMENT_VARIABLE}").as_str())
        .await?;
    let variables: Vec<String> = (1..=statement.values.len())
        .map(parameter_variable)
        .collect();
    let execute = format!(
        "EXECUTE {PREPARED_STATEMENT} USING {}",
        variables.join(", ")
    );
    run_on(connection, &execute, max_rows).await
}

const STATEMENT_VARIABLE: &str = "@graft_statement";
const PREPARED_STATEMENT: &str = "graft_statement";

fn parameter_variable(position: usize) -> String {
    format!("@graft_parameter_{position}")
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
    let version: String = sqlx::query_scalar("SELECT CAST(VERSION() AS CHAR)")
        .fetch_one(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    let engine = if version.to_ascii_lowercase().contains("mariadb") {
        "MariaDB"
    } else {
        "MySQL"
    };
    Ok(format!("{engine} {version}"))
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
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(DatabaseSchema {
        tables,
        routines,
        enums: Vec::new(),
        sequences: Vec::new(),
    })
}

/// The id of `connection` on the server, to interrupt its statements.
pub(super) async fn connection_id(connection: &mut MySqlConnection) -> Result<u64, String> {
    sqlx::query_scalar("SELECT CONNECTION_ID()")
        .fetch_one(connection)
        .await
        .map_err(|error| error.to_string())
}

/// Whether `connection` is inside a transaction. MariaDB says it
/// (`@@in_transaction`); MySQL has no such variable and is asked indirectly.
pub(super) async fn is_in_transaction(connection: &mut MySqlConnection) -> Option<bool> {
    match connection.fetch_one("SELECT @@in_transaction").await {
        Ok(row) => {
            // MariaDB types it as an unsigned or signed integer depending on the version.
            let in_transaction = row.try_get_unchecked::<i64, _>(0).ok()?;
            Some(in_transaction != 0)
        }
        Err(sqlx::Error::Database(_)) => keeps_savepoints(connection).await,
        Err(_) => None,
    }
}

/// Whether `connection` turned `autocommit` off: the server then opens a
/// transaction again as soon as one ends.
pub(super) async fn is_autocommit_off(connection: &mut MySqlConnection) -> bool {
    match connection.fetch_one("SELECT @@autocommit = 0").await {
        Ok(row) => row
            .try_get_unchecked::<i64, _>(0)
            .is_ok_and(|is_off| is_off != 0),
        Err(_) => false,
    }
}

/// MySQL error number for a savepoint that does not exist.
const ER_SP_DOES_NOT_EXIST: u16 = 1305;

/// Whether a savepoint outlives its statement, which only happens inside a
/// transaction (always, then, with `autocommit` off). Leaves nothing behind.
async fn keeps_savepoints(connection: &mut MySqlConnection) -> Option<bool> {
    connection
        .execute("SAVEPOINT graft_transaction_check")
        .await
        .ok()?;
    match connection
        .execute("RELEASE SAVEPOINT graft_transaction_check")
        .await
    {
        Ok(_) => Some(true),
        Err(sqlx::Error::Database(error)) => {
            let number = error.try_downcast_ref::<MySqlDatabaseError>()?.number();
            (number == ER_SP_DOES_NOT_EXIST).then_some(false)
        }
        Err(_) => None,
    }
}

/// Interrupt the statement connection `connection_id` is running, leaving the
/// connection itself open.
pub(super) async fn kill_query(
    server: &ServerConnection,
    password: Option<&str>,
    connection_id: u64,
) -> Result<(), String> {
    let mut connection = connect(server, password).await?;
    // KILL takes no bound parameter; the id is a number, not user text.
    connection
        .execute(format!("KILL QUERY {connection_id}").as_str())
        .await
        .map_err(|error| error.to_string())?;
    connection.close().await.map_err(|error| error.to_string())
}

fn quote_identifier(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

/// information_schema only keeps a trigger's parts: rebuild its statement.
fn trigger_definition(name: &str, timing: &str, event: &str, table: &str, body: &str) -> String {
    format!(
        "CREATE TRIGGER {} {timing} {event} ON {} FOR EACH ROW {body}",
        quote_identifier(name),
        quote_identifier(table)
    )
}

/// CHECK constraints by table. MySQL before 8.0.16 has no such table: no
/// constraints to show then, rather than no schema at all.
async fn read_checks(connection: &mut MySqlConnection) -> HashMap<String, Vec<String>> {
    let rows: Result<Vec<(String, String)>, sqlx::Error> = sqlx::query_as(
        "SELECT CAST(t.TABLE_NAME AS CHAR), CAST(CONCAT('CHECK (', c.CHECK_CLAUSE, ')') AS CHAR) \
         FROM information_schema.TABLE_CONSTRAINTS t \
         JOIN information_schema.CHECK_CONSTRAINTS c \
           ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME \
         WHERE t.CONSTRAINT_SCHEMA = DATABASE() AND t.CONSTRAINT_TYPE = 'CHECK' \
         ORDER BY t.TABLE_NAME, t.CONSTRAINT_NAME",
    )
    .fetch_all(&mut *connection)
    .await;
    let mut checks_by_table: HashMap<String, Vec<String>> = HashMap::new();
    for (table, check) in rows.unwrap_or_default() {
        checks_by_table.entry(table).or_default().push(check);
    }
    checks_by_table
}

async fn read_triggers(
    connection: &mut MySqlConnection,
) -> Result<HashMap<String, Vec<TriggerInfo>>, sqlx::Error> {
    let rows: Vec<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT CAST(EVENT_OBJECT_TABLE AS CHAR), CAST(TRIGGER_NAME AS CHAR), \
                CAST(ACTION_TIMING AS CHAR), CAST(EVENT_MANIPULATION AS CHAR), \
                CAST(ACTION_STATEMENT AS CHAR) \
         FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() \
         ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER",
    )
    .fetch_all(&mut *connection)
    .await?;

    let mut triggers_by_table: HashMap<String, Vec<TriggerInfo>> = HashMap::new();
    for (table, name, timing, event, body) in rows {
        let definition = trigger_definition(&name, &timing, &event, &table, &body);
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

/// Functions and procedures of the current database, with their full
/// `CREATE` statement (empty when the user lacks the privilege to see it).
async fn read_routines(connection: &mut MySqlConnection) -> Result<Vec<RoutineInfo>, sqlx::Error> {
    // Parameter 0 of a function is its return value, not an argument.
    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT CAST(r.ROUTINE_NAME AS CHAR), CAST(r.ROUTINE_TYPE AS CHAR), \
                CAST(GROUP_CONCAT(CONCAT_WS(' ', p.PARAMETER_MODE, p.PARAMETER_NAME, p.DTD_IDENTIFIER) \
                                  ORDER BY p.ORDINAL_POSITION SEPARATOR ', ') AS CHAR) \
         FROM information_schema.ROUTINES r \
         LEFT JOIN information_schema.PARAMETERS p \
                ON p.SPECIFIC_SCHEMA = r.ROUTINE_SCHEMA AND p.SPECIFIC_NAME = r.SPECIFIC_NAME \
               AND p.ROUTINE_TYPE = r.ROUTINE_TYPE AND p.ORDINAL_POSITION > 0 \
         WHERE r.ROUTINE_SCHEMA = DATABASE() \
         GROUP BY r.ROUTINE_NAME, r.ROUTINE_TYPE \
         ORDER BY r.ROUTINE_NAME",
    )
    .fetch_all(&mut *connection)
    .await?;

    let mut routines = Vec::with_capacity(rows.len());
    for (name, routine_type, arguments) in rows {
        let definition = read_routine_definition(connection, &routine_type, &name).await;
        routines.push(RoutineInfo {
            kind: routine_type.to_lowercase(),
            name,
            schema: None,
            arguments: arguments.unwrap_or_default(),
            definition,
        });
    }
    Ok(routines)
}

/// The routine's `CREATE` statement. Empty when the server will not show it
/// (the statement is NULL, or refused, without the privilege to read the
/// body): the explorer still lists the routine, and says it cannot open it.
async fn read_routine_definition(
    connection: &mut MySqlConnection,
    routine_type: &str,
    name: &str,
) -> String {
    // `routine_type` comes from information_schema: PROCEDURE or FUNCTION.
    let statement = format!("SHOW CREATE {routine_type} {}", quote_identifier(name));
    let Ok(row) = connection.fetch_one(statement.as_str()).await else {
        return String::new();
    };
    // Some servers send the statement as binary: read raw bytes.
    row.try_get_unchecked::<Option<Vec<u8>>, _>(ROUTINE_DEFINITION_COLUMN)
        .ok()
        .flatten()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

/// Position of the `Create Procedure` / `Create Function` column in the
/// answer to `SHOW CREATE PROCEDURE | FUNCTION`.
const ROUTINE_DEFINITION_COLUMN: usize = 2;

/// MySQL always names the primary key's index `PRIMARY`.
const MYSQL_PRIMARY_INDEX: &str = "PRIMARY";

/// Table, name, type, NOT NULL, primary key, auto-increment, default, extra.
type ColumnRow = (
    String,
    String,
    String,
    i64,
    i64,
    i64,
    Option<String>,
    String,
);

/// Types whose default MySQL prints as a bare literal that SQL takes as is.
const BARE_DEFAULT_TYPES: [&str; 10] = [
    "tinyint",
    "smallint",
    "mediumint",
    "int",
    "bigint",
    "decimal",
    "numeric",
    "float",
    "double",
    "bit",
];

/// `information_schema.COLUMNS.COLUMN_DEFAULT` as SQL. MariaDB (10.2.7+)
/// already prints literals quoted and expressions bare; MySQL 8 prints a
/// string literal unquoted, and flags an expression with `DEFAULT_GENERATED`.
/// Both spell an explicit `DEFAULT NULL` as `NULL`, which is no default.
fn default_as_sql(
    raw: Option<&str>,
    data_type: &str,
    extra: &str,
    is_mariadb: bool,
) -> Option<String> {
    let raw = raw.filter(|value| !value.eq_ignore_ascii_case("NULL"))?;
    if is_mariadb {
        return Some(raw.to_string());
    }
    if extra.contains("DEFAULT_GENERATED") {
        return Some(format!("({raw})"));
    }
    let lowercase_type = data_type.to_ascii_lowercase();
    if BARE_DEFAULT_TYPES
        .iter()
        .any(|bare| lowercase_type.starts_with(bare))
    {
        return Some(raw.to_string());
    }
    Some(format!("'{}'", raw.replace('\'', "''")))
}

/// Whether `EXTRA` describes a `GENERATED ALWAYS AS` column (`VIRTUAL
/// GENERATED`, `STORED GENERATED`), not an expression default
/// (`DEFAULT_GENERATED`).
fn is_computed(extra: &str) -> bool {
    extra.to_ascii_uppercase().contains(" GENERATED")
}

async fn read_tables(connection: &mut MySqlConnection) -> Result<Vec<TableInfo>, sqlx::Error> {
    let mut triggers_by_table = read_triggers(connection).await?;
    let mut checks_by_table = read_checks(connection).await;
    // TABLE_ROWS is an estimate for InnoDB and NULL for a view.
    // VIEW_DEFINITION is empty when the user may not read the view's definition.
    let tables: Vec<(String, String, Option<i64>, Option<String>)> = sqlx::query_as(
        "SELECT CAST(t.TABLE_NAME AS CHAR), IF(t.TABLE_TYPE = 'VIEW', 'view', 'table'), \
                CAST(t.TABLE_ROWS AS SIGNED), \
                CAST(IF(v.VIEW_DEFINITION <> '', \
                  CONCAT('CREATE OR REPLACE VIEW `', REPLACE(t.TABLE_NAME, '`', '``'), '` AS\\n', v.VIEW_DEFINITION), \
                  NULL) AS CHAR) \
         FROM information_schema.TABLES t \
         LEFT JOIN information_schema.VIEWS v \
           ON v.TABLE_SCHEMA = t.TABLE_SCHEMA AND v.TABLE_NAME = t.TABLE_NAME \
         WHERE t.TABLE_SCHEMA = DATABASE() \
         ORDER BY t.TABLE_NAME",
    )
    .fetch_all(&mut *connection)
    .await?;

    let is_mariadb: i64 = sqlx::query_scalar("SELECT CAST(VERSION() LIKE '%MariaDB%' AS SIGNED)")
        .fetch_one(&mut *connection)
        .await?;
    let columns: Vec<ColumnRow> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), CAST(COLUMN_NAME AS CHAR), CAST(COLUMN_TYPE AS CHAR), \
                CAST(IS_NULLABLE = 'NO' AS SIGNED), CAST(COLUMN_KEY = 'PRI' AS SIGNED), \
                CAST(EXTRA LIKE '%auto_increment%' AS SIGNED), \
                CAST(COLUMN_DEFAULT AS CHAR), CAST(EXTRA AS CHAR) \
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() \
         ORDER BY TABLE_NAME, ORDINAL_POSITION",
    )
    .fetch_all(&mut *connection)
    .await?;

    let foreign_keys: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), CAST(COLUMN_NAME AS CHAR), \
                CAST(REFERENCED_TABLE_NAME AS CHAR), CAST(REFERENCED_COLUMN_NAME AS CHAR) \
         FROM information_schema.KEY_COLUMN_USAGE \
         WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL \
         ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION",
    )
    .fetch_all(&mut *connection)
    .await?;

    // COLUMN_NAME is NULL for a functional index; MariaDB has no EXPRESSION
    // column to print it, so both engines show a placeholder.
    let index_rows: Vec<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), CAST(INDEX_NAME AS CHAR), CAST(NON_UNIQUE AS SIGNED), \
                CAST(COLUMN_NAME AS CHAR) \
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() \
         ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
    )
    .fetch_all(&mut *connection)
    .await?;
    let mut indexes_by_table = group_index_columns(
        index_rows
            .into_iter()
            .map(|(table, index, non_unique, column)| IndexColumnRow {
                table,
                primary: index == MYSQL_PRIMARY_INDEX,
                index,
                unique: non_unique == 0,
                column: column.unwrap_or_else(|| EXPRESSION_PLACEHOLDER.to_owned()),
            })
            .collect(),
    );

    Ok(tables
        .into_iter()
        .map(|(name, kind, estimated_rows, definition)| TableInfo {
            materialized: false,
            estimated_rows,
            definition,
            checks: checks_by_table.remove(&name).unwrap_or_default(),
            indexes: indexes_by_table.remove(&name).unwrap_or_default(),
            triggers: triggers_by_table.remove(&name).unwrap_or_default(),
            schema: None,
            columns: columns
                .iter()
                .filter(|column| column.0 == name)
                .map(
                    |(_, column, data_type, notnull, pk, generated, default, extra)| ColumnInfo {
                        name: column.clone(),
                        data_type: data_type.clone(),
                        notnull: *notnull != 0,
                        pk: *pk != 0,
                        generated: *generated != 0 || is_computed(extra),
                        computed: is_computed(extra),
                        default: default_as_sql(
                            default.as_deref(),
                            data_type,
                            extra,
                            is_mariadb != 0,
                        ),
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
            name,
            kind,
        })
        .collect())
}

/// Integration tests against a real server, enabled by setting
/// `GRAFT_TEST_MYSQL` to `host:port:database:user:password`.
#[cfg(test)]
mod tests {
    use super::super::test_support::server_from_env;
    use super::*;

    #[tokio::test]
    async fn binds_parameters_into_session_variables() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_MYSQL") else {
            return;
        };
        let mut connection = connect(&server, Some(password.as_str())).await.unwrap();
        run_on(
            &mut connection,
            "CREATE TEMPORARY TABLE graft_parameters (id INT, name VARCHAR(40)); \
             INSERT INTO graft_parameters VALUES (1, 'a'), (2, 'b')",
            10,
        )
        .await
        .unwrap();
        let statement = ParameterizedStatement {
            fragments: vec![
                "SELECT id, name FROM graft_parameters WHERE id > ".into(),
                " AND name <> ".into(),
                " LIMIT ".into(),
                "".into(),
            ],
            values: vec![
                Some("1".into()),
                Some("x' OR '1'='1".into()),
                Some("5".into()),
            ],
        };
        let result = run_parameterized_on(&mut connection, &statement, 10)
            .await
            .unwrap();
        assert_eq!(
            result.rows,
            vec![vec![serde_json::json!(2), serde_json::json!("b")]]
        );
        let null_value = ParameterizedStatement {
            fragments: vec!["SELECT ".into(), " IS NULL AS missing".into()],
            values: vec![None],
        };
        let null_result = run_parameterized_on(&mut connection, &null_value, 10)
            .await
            .unwrap();
        assert_eq!(null_result.rows, vec![vec![serde_json::json!(1)]]);
        connection.close().await.unwrap();
    }

    #[test]
    fn spells_mysql_defaults_as_sql() {
        assert_eq!(
            default_as_sql(Some("eu"), "varchar(2)", "", false).as_deref(),
            Some("'eu'")
        );
        assert_eq!(
            default_as_sql(Some("it's"), "text", "", false).as_deref(),
            Some("'it''s'")
        );
        assert_eq!(
            default_as_sql(Some("0"), "int unsigned", "", false).as_deref(),
            Some("0")
        );
        assert_eq!(
            default_as_sql(
                Some("CURRENT_TIMESTAMP"),
                "timestamp",
                "DEFAULT_GENERATED",
                false
            )
            .as_deref(),
            Some("(CURRENT_TIMESTAMP)")
        );
        assert_eq!(
            default_as_sql(Some("'eu'"), "varchar(2)", "", true).as_deref(),
            Some("'eu'")
        );
        assert_eq!(default_as_sql(Some("NULL"), "varchar(2)", "", true), None);
        assert_eq!(default_as_sql(None, "int", "", false), None);
    }

    #[tokio::test]
    async fn runs_scripts_and_reads_the_schema() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_MYSQL") else {
            return;
        };
        let password = Some(password.as_str());
        run(
            &server,
            password,
            "DROP PROCEDURE IF EXISTS graft_purge; DROP VIEW IF EXISTS graft_vips; \
             DROP TABLE IF EXISTS graft_orders, graft_customers",
            10,
        )
        .await
        .unwrap();
        let created = run(
            &server,
            password,
            "CREATE TABLE graft_customers (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, \
               vip BOOLEAN, country CHAR(2) DEFAULT 'eu' CHECK (country <> ''));\n\
             CREATE TABLE graft_orders (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, customer_id INT, \
               total DECIMAL(10,2), placed_on DATE DEFAULT (CURRENT_DATE), \
               doubled DECIMAL(12,2) GENERATED ALWAYS AS (total * 2) STORED, \
               FOREIGN KEY (customer_id) REFERENCES graft_customers(id));\n\
             INSERT INTO graft_customers (name, vip) VALUES ('Ada', TRUE), ('Linus', FALSE);\n\
             CREATE TRIGGER graft_orders_positive BEFORE INSERT ON graft_orders FOR EACH ROW \
               SET NEW.total = ABS(NEW.total);\n\
             CREATE PROCEDURE graft_purge(IN older_than DATE) \
               DELETE FROM graft_orders WHERE placed_on < older_than;",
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
            "CREATE VIEW graft_vips AS SELECT id, name FROM graft_customers WHERE vip",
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
        assert_eq!(country.unwrap().default.as_deref(), Some("'eu'"));
        assert!(
            customers_table.columns[0].default.is_none(),
            "AUTO_INCREMENT has no default"
        );
        let vips = schema
            .iter()
            .find(|table| table.name == "graft_vips")
            .unwrap();
        assert_eq!(vips.kind, "view");
        let definition = vips.definition.as_deref().unwrap();
        assert!(
            definition.starts_with("CREATE OR REPLACE VIEW `graft_vips` AS\n"),
            "{definition}"
        );
        let orders = schema
            .iter()
            .find(|table| table.name == "graft_orders")
            .unwrap();
        assert!(orders.columns[0].pk && orders.columns[0].generated);
        assert!(!orders.columns[0].computed && !orders.columns[3].computed);
        assert!(orders.columns[4].computed && orders.columns[4].generated);
        assert!(orders.estimated_rows.is_some(), "TABLE_ROWS estimate");
        assert_eq!(orders.foreign_keys[0].to_table, "graft_customers");
        assert_eq!(orders.foreign_keys[0].to_column, "id");
        let trigger = &orders.triggers[0];
        assert_eq!(
            (trigger.timing.as_str(), trigger.events[0].as_str()),
            ("BEFORE", "INSERT")
        );
        assert!(trigger
            .definition
            .starts_with("CREATE TRIGGER `graft_orders_positive`"));
        let purge = introspected
            .routines
            .iter()
            .find(|routine| routine.name == "graft_purge")
            .unwrap();
        assert_eq!(purge.kind, "procedure");
        assert_eq!(purge.arguments, "IN older_than date");
        assert!(purge.definition.contains("PROCEDURE `graft_purge`"));
        let primary = orders.indexes.iter().find(|index| index.primary).unwrap();
        assert_eq!(primary.columns, vec!["id"]);
        assert!(
            orders
                .indexes
                .iter()
                .any(|index| !index.unique && index.columns == vec!["customer_id"]),
            "the foreign key gets its own index"
        );
        let customers = schema
            .iter()
            .find(|table| table.name == "graft_customers")
            .unwrap();
        assert!(customers.columns[1].notnull);

        let version = server_version(&server, password).await.unwrap();
        assert!(version.starts_with("MySQL") || version.starts_with("MariaDB"));
        run(
            &server,
            password,
            "DROP PROCEDURE graft_purge; DROP VIEW graft_vips; DROP TABLE graft_orders, graft_customers",
            10,
        )
        .await
        .unwrap();
    }
}
