//! Database engines behind Graft's blocks: SQLite, PostgreSQL and MySQL.
//!
//! The frontend describes the project's database with a [`ConnectionConfig`]
//! and calls the commands below: [`execute_sql`] (or
//! [`execute_parameterized_sql`] for a statement with `:name` parameters),
//! [`introspect_schema`] and [`test_connection`]. Each engine module turns that into a connection, runs
//! the work, and answers with the same [`QueryResult`] / [`TableInfo`] shapes,
//! so the canvas never has to know which engine it talks to.
//!
//! Block runs share one session per project (see `session.rs`), so settings,
//! temporary tables and transactions carry over from one block to the next.
//! Introspection and connection tests use short-lived connections of their own.

pub mod access;
mod mysql;
mod mysql_access;
mod mysql_grants;
mod postgres;
mod postgres_access;
mod results;
mod same_server;
mod session;
mod sqlite;
mod ssh_tunnel;
#[cfg(test)]
mod test_support;
mod write_batch;

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::credentials;

pub use session::SessionStore;
pub use ssh_tunnel::close_all as close_ssh_tunnels;
use ssh_tunnel::SshTunnelConfig;
pub use write_batch::{BatchStatement, WriteConnection, WriteFailure, WriteSurroundings};

/// Default cap on how many rows are converted to JSON and shipped to the
/// frontend. The UI paginates anyway, and serializing a very large result over
/// the Tauri IPC bridge is what makes a big query feel slow.
const DEFAULT_MAX_ROWS: usize = 5_000;

/// A server that does not answer within this delay is reported as unreachable
/// instead of leaving the block spinning.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// The database a project works on, as described by the frontend.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "engine", rename_all = "lowercase")]
pub enum ConnectionConfig {
    Sqlite { path: String },
    Postgres(ServerConnection),
    Mysql(ServerConnection),
}

/// How a network connection negotiates TLS.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SslMode {
    Disable,
    /// Use TLS when the server offers it, plain text otherwise.
    #[default]
    Prefer,
    Require,
}

/// Settings shared by the PostgreSQL and MySQL engines. The password is never
/// part of it: it lives in the OS keychain under `credential_id`.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ServerConnection {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    /// Keychain entry holding the password, if one was saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_id: Option<String>,
    /// The bastion to tunnel through when the server is not directly reachable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh: Option<SshTunnelConfig>,
}

impl ConnectionConfig {
    /// Whether both reach the same database, by the app's own rule
    /// (`isSameTarget` in `src/domain/connections.ts`).
    pub fn is_same_target(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Sqlite { path }, Self::Sqlite { path: other }) => path == other,
            (Self::Postgres(server), Self::Postgres(other))
            | (Self::Mysql(server), Self::Mysql(other)) => server.is_same_target(other),
            _ => false,
        }
    }
}

impl ServerConnection {
    /// Same server, database and user, through the same bastion: the password
    /// and the TLS setting may differ (`isSameServerTarget` in the app).
    fn is_same_target(&self, other: &Self) -> bool {
        let is_same_host =
            |first: &str, second: &str| first.trim().to_lowercase() == second.trim().to_lowercase();
        let bastion = |server: &Self| server.ssh.as_ref().map_or("", |ssh| &ssh.host).to_owned();
        is_same_host(&self.host, &other.host)
            && is_same_host(&bastion(self), &bastion(other))
            && self.port == other.port
            && self.database.trim() == other.database.trim()
            && self.user.trim() == other.user.trim()
    }

    /// Where to open the database connection: the server itself, or the local
    /// end of its SSH tunnel.
    async fn endpoint(&self) -> Result<(String, u16), String> {
        match &self.ssh {
            Some(ssh) => ssh_tunnel::local_endpoint(ssh, &self.host, self.port).await,
            None => Ok((self.host.clone(), self.port)),
        }
    }

    /// The password to connect with: the one typed in a form that is not
    /// saved yet, otherwise the one stored in the keychain.
    fn resolve_password(&self, typed_password: Option<String>) -> Result<Option<String>, String> {
        if typed_password.is_some() {
            return Ok(typed_password);
        }
        match &self.credential_id {
            Some(credential_id) => credentials::read_password(credential_id),
            None => Ok(None),
        }
    }
}

/// Result of running a block's SQL.
#[derive(Serialize, Debug, Default, Clone)]
pub struct QueryResult {
    /// Column names (empty for statements that return no rows).
    pub columns: Vec<String>,
    /// Row values, each cell serialized to a JSON value. Capped at `max_rows`.
    pub rows: Vec<Vec<serde_json::Value>>,
    /// Row and column of the cells whose text only says what is there
    /// (`<16 bytes>`) and is not the value.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub opaque_cells: Vec<(usize, usize)>,
    /// Rows affected, for INSERT/UPDATE/DELETE/DDL statements.
    pub rows_affected: u64,
    /// Wall-clock execution time in milliseconds.
    pub elapsed_ms: u64,
    /// Total rows the query produced — may exceed `rows.len()`.
    pub total_rows: usize,
    /// True when `rows` was capped and isn't the whole result set.
    pub truncated: bool,
    /// The rows of the script's earlier statements that returned rows, in
    /// order; the fields above hold the last one. Absent for a single result.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub earlier_result_sets: Vec<ResultSet>,
}

/// The rows one statement of a script returned.
#[derive(Serialize, Debug, Default, PartialEq, Clone)]
pub struct ResultSet {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
    /// See [`QueryResult::opaque_cells`].
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub opaque_cells: Vec<(usize, usize)>,
    pub total_rows: usize,
    pub truncated: bool,
}

/// A failed run, as the block shows it: the message, and where the engine
/// located the problem in the submitted SQL when it says so.
#[derive(Serialize, Debug, PartialEq)]
pub struct SqlError {
    pub message: String,
    /// 0-based character offset in the submitted SQL. Only PostgreSQL reports
    /// one; the frontend reads the location out of other engines' messages.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<usize>,
}

impl From<String> for SqlError {
    fn from(message: String) -> Self {
        Self {
            message,
            position: None,
        }
    }
}

/// One column of a table/view.
#[derive(Serialize, Debug)]
pub struct ColumnInfo {
    pub name: String,
    /// Declared type, as the engine spells it (may be empty for SQLite views).
    pub data_type: String,
    pub notnull: bool,
    /// True when the column is part of the primary key.
    pub pk: bool,
    /// True when the database fills the value itself (SQLite rowid alias,
    /// PostgreSQL serial/identity, MySQL AUTO_INCREMENT).
    pub generated: bool,
    /// True when the database refuses any value written in it (`GENERATED
    /// ALWAYS`, as an expression or a PostgreSQL identity).
    pub computed: bool,
    /// The default value as SQL (`'eu'`, `0`, `now()`); absent without one,
    /// and for generated columns.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
}

/// A foreign key: `column` in this table references `to_table(to_column)`.
#[derive(Serialize, Debug)]
pub struct ForeignKey {
    pub column: String,
    pub to_table: String,
    /// Empty when the FK implicitly targets the parent's primary key.
    pub to_column: String,
}

/// An index of a table. `columns` holds column names, or the expression of
/// an expression index as the engine prints it.
#[derive(Serialize, Debug, PartialEq)]
pub struct IndexInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    /// True for the index backing the primary key.
    pub primary: bool,
}

/// A table or view, with everything the relation-aware features need.
#[derive(Serialize, Debug)]
pub struct TableInfo {
    /// The name to write in SQL: bare, or `schema.table` for a PostgreSQL
    /// relation outside the `search_path`.
    pub name: String,
    /// PostgreSQL schema (namespace) holding it; absent for SQLite and MySQL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    /// "table" or "view".
    pub kind: String,
    /// A PostgreSQL materialized view (`kind` is "view"): its rows are stored
    /// and change only on `REFRESH MATERIALIZED VIEW`.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub materialized: bool,
    pub columns: Vec<ColumnInfo>,
    pub foreign_keys: Vec<ForeignKey>,
    pub indexes: Vec<IndexInfo>,
    pub triggers: Vec<TriggerInfo>,
    /// The server's row-count estimate from its statistics (PostgreSQL,
    /// MySQL); absent for views, never-analyzed tables and SQLite.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_rows: Option<i64>,
    /// CHECK constraints, each as `CHECK (…)` (PostgreSQL, MySQL 8.0.16+,
    /// MariaDB); empty for SQLite and for servers that do not list them.
    pub checks: Vec<String>,
    /// A view's `CREATE` statement; absent for tables, and when the user may
    /// not read it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub definition: Option<String>,
}

/// A trigger on a table or view.
#[derive(Serialize, Debug)]
pub struct TriggerInfo {
    pub name: String,
    /// "BEFORE", "AFTER" or "INSTEAD OF".
    pub timing: String,
    /// "INSERT", "UPDATE", "DELETE" and/or "TRUNCATE".
    pub events: Vec<String>,
    /// The `CREATE TRIGGER` statement.
    pub definition: String,
}

/// A stored function or procedure (PostgreSQL, MySQL; SQLite has none).
#[derive(Serialize, Debug)]
pub struct RoutineInfo {
    /// The name to write in SQL: bare, or `schema.name` for a PostgreSQL
    /// routine outside the `search_path`.
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    /// "function" or "procedure".
    pub kind: String,
    /// Parameter list as the engine prints it, e.g. `customer_id integer`.
    pub arguments: String,
    /// The `CREATE` statement, empty when the user may not read it.
    pub definition: String,
}

/// A PostgreSQL sequence. Those behind a `serial` or identity column are
/// listed too, with the column that owns them.
#[derive(Serialize, Debug)]
pub struct SequenceInfo {
    /// The name to write in SQL: bare, or `schema.name` for a sequence
    /// outside the `search_path`.
    pub name: String,
    pub schema: String,
    pub data_type: String,
    pub increment: i64,
    /// `table.column` it feeds, when a column owns it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owned_by: Option<String>,
}

/// A PostgreSQL enum type. MySQL writes its enums in the column type, and
/// SQLite has none.
#[derive(Serialize, Debug)]
pub struct EnumInfo {
    /// The name to write in SQL: bare, or `schema.name` for a type outside
    /// the `search_path`.
    pub name: String,
    pub schema: String,
    /// Labels in their declared order.
    pub values: Vec<String>,
}

/// Everything the explorer shows about a database.
#[derive(Serialize, Debug)]
pub struct DatabaseSchema {
    pub tables: Vec<TableInfo>,
    pub routines: Vec<RoutineInfo>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub enums: Vec<EnumInfo>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sequences: Vec<SequenceInfo>,
}

/// Stands for an index part that is an expression when the engine does not
/// print it (SQLite, MariaDB).
const EXPRESSION_PLACEHOLDER: &str = "(expression)";

/// One column of one index, as SQLite and MySQL list them: one row per column.
struct IndexColumnRow {
    table: String,
    index: String,
    unique: bool,
    primary: bool,
    column: String,
}

/// Fold index-column rows (ordered by table, index, then column position)
/// into one `IndexInfo` per index, grouped by table name.
fn group_index_columns(rows: Vec<IndexColumnRow>) -> HashMap<String, Vec<IndexInfo>> {
    let mut indexes_by_table: HashMap<String, Vec<IndexInfo>> = HashMap::new();
    for row in rows {
        let indexes = indexes_by_table.entry(row.table).or_default();
        match indexes.last_mut() {
            Some(index) if index.name == row.index => index.columns.push(row.column),
            _ => indexes.push(IndexInfo {
                name: row.index,
                columns: vec![row.column],
                unique: row.unique,
                primary: row.primary,
            }),
        }
    }
    indexes_by_table
}

/// Execute a block's SQL on the project's session. `max_rows` caps how many
/// rows are returned (defaults to `DEFAULT_MAX_ROWS`). `is_transaction` marks a
/// script that opens and commits its own transaction (see
/// [`SqlToRun::Transaction`]). Errors come back as display strings.
#[tauri::command]
pub async fn execute_sql(
    sessions: State<'_, SessionStore>,
    connection: ConnectionConfig,
    sql: String,
    max_rows: Option<usize>,
    is_transaction: Option<bool>,
) -> Result<QueryResult, SqlError> {
    let work = if is_transaction.unwrap_or(false) {
        SqlToRun::Transaction(&sql)
    } else {
        SqlToRun::Script(&sql)
    };
    let max_rows = max_rows.unwrap_or(DEFAULT_MAX_ROWS).max(1);
    let resolve_password = || match &connection {
        ConnectionConfig::Sqlite { .. } => Ok(None),
        ConnectionConfig::Postgres(server) | ConnectionConfig::Mysql(server) => {
            server.resolve_password(None)
        }
    };
    sessions
        .run(&connection, resolve_password, work, max_rows)
        .await
}

/// Apply the changes made in a result's rows, entirely or not at all (see
/// [`SqlToRun::RowChanges`]). The statements put end to end are the block's
/// SQL: an error is located in it.
#[tauri::command]
pub async fn apply_row_changes(
    sessions: State<'_, SessionStore>,
    connection: ConnectionConfig,
    statements: Vec<String>,
) -> Result<QueryResult, SqlError> {
    let resolve_password = || match &connection {
        ConnectionConfig::Sqlite { .. } => Ok(None),
        ConnectionConfig::Postgres(server) | ConnectionConfig::Mysql(server) => {
            server.resolve_password(None)
        }
    };
    let work = SqlToRun::RowChanges(&statements);
    sessions
        .run(&connection, resolve_password, work, DEFAULT_MAX_ROWS)
        .await
}

/// One statement whose `:name` parameters the frontend cut out: the SQL reads
/// `fragments[0]`, parameter 1, `fragments[1]`, …, `fragments[n]`. The values
/// never enter the SQL text: each engine binds them on the session first (see
/// `run_parameterized_on` in each engine module). `None` is SQL `NULL`.
#[derive(Deserialize, Debug)]
pub struct ParameterizedStatement {
    pub fragments: Vec<String>,
    pub values: Vec<Option<String>>,
}

impl ParameterizedStatement {
    fn validate(&self) -> Result<(), String> {
        if self.values.is_empty() {
            return Err("A parameterized statement needs at least one parameter.".into());
        }
        if self.fragments.len() != self.values.len() + 1 {
            return Err(format!(
                "Expected {} SQL fragments around {} parameter(s), got {}.",
                self.values.len() + 1,
                self.values.len(),
                self.fragments.len()
            ));
        }
        Ok(())
    }

    /// The statement with parameter `position` (1-based) written as `placeholder(position)`.
    fn sql_with(&self, placeholder: impl Fn(usize) -> String) -> String {
        let mut sql = self.fragments[0].clone();
        for (index, fragment) in self.fragments[1..].iter().enumerate() {
            sql.push_str(&placeholder(index + 1));
            sql.push_str(fragment);
        }
        sql
    }
}

/// A value bound as an integer rather than text, so `LIMIT :n` works on the
/// engines that type parameters by value (MySQL, SQLite). Leading zeros stay
/// text: `007` is more likely a code than a number.
fn integer_value(value: &str) -> Option<i64> {
    let digits = value.strip_prefix('-').unwrap_or(value);
    let is_plain_integer = !digits.is_empty()
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'));
    if is_plain_integer {
        value.parse().ok()
    } else {
        None
    }
}

/// What a block run sends to the session.
pub(crate) enum SqlToRun<'a> {
    /// A whole script, possibly several statements, sent as is.
    Script(&'a str),
    /// A script that begins with `BEGIN` and ends with `COMMIT`: refused when
    /// the session is already inside a transaction, rolled back when it fails.
    Transaction(&'a str),
    /// The changes made in a result's rows: a transaction cut after each `;`,
    /// from `BEGIN` to `COMMIT`. Every statement between them must change
    /// exactly one row, or none of them is applied.
    RowChanges(&'a [String]),
    /// One statement with bound `:name` parameters.
    Parameterized(&'a ParameterizedStatement),
}

/// Execute one statement with `:name` parameters on the project's session.
/// The values are bound, never spliced into the SQL.
#[tauri::command]
pub async fn execute_parameterized_sql(
    sessions: State<'_, SessionStore>,
    connection: ConnectionConfig,
    statement: ParameterizedStatement,
    max_rows: Option<usize>,
) -> Result<QueryResult, SqlError> {
    statement.validate()?;
    let max_rows = max_rows.unwrap_or(DEFAULT_MAX_ROWS).max(1);
    let resolve_password = || match &connection {
        ConnectionConfig::Sqlite { .. } => Ok(None),
        ConnectionConfig::Postgres(server) | ConnectionConfig::Mysql(server) => {
            server.resolve_password(None)
        }
    };
    sessions
        .run(
            &connection,
            resolve_password,
            SqlToRun::Parameterized(&statement),
            max_rows,
        )
        .await
}

/// Interrupt the statement running on the project's session. Answers false
/// when the engine offers no way to (SQLite) or nothing is running.
#[tauri::command]
pub async fn cancel_query(sessions: State<'_, SessionStore>) -> Result<bool, String> {
    sessions
        .cancel(|server| server.resolve_password(None))
        .await
}

/// Whether the session on this database is inside a transaction (None: the
/// session could not answer).
#[tauri::command]
pub async fn transaction_state(
    sessions: State<'_, SessionStore>,
    connection: ConnectionConfig,
) -> Result<Option<bool>, String> {
    Ok(sessions.is_in_transaction(&connection).await)
}

/// Close the session on this database, or every session without one: discards
/// temporary tables and settings, and rolls back a transaction left open. The
/// next run starts a fresh session.
#[tauri::command]
pub async fn reset_session(
    sessions: State<'_, SessionStore>,
    connection: Option<ConnectionConfig>,
) -> Result<(), String> {
    sessions.reset(connection.as_ref()).await;
    Ok(())
}

/// Read the database structure: tables/views (columns, foreign keys, indexes,
/// triggers) and routines. Powers autocompletion, the schema explorer and the
/// ORM features.
#[tauri::command]
pub async fn introspect_schema(connection: ConnectionConfig) -> Result<DatabaseSchema, String> {
    match connection {
        ConnectionConfig::Sqlite { path } => sqlite::introspect(&path).await,
        ConnectionConfig::Postgres(server) => {
            let password = server.resolve_password(None)?;
            postgres::introspect(&server, password.as_deref()).await
        }
        ConnectionConfig::Mysql(server) => {
            let password = server.resolve_password(None)?;
            mysql::introspect(&server, password.as_deref()).await
        }
    }
}

/// Run `sql` without letting it change the database: SQLite opens the file
/// read-only; PostgreSQL and MySQL run one statement in a read-only
/// transaction on a fresh connection, then roll back. For tools that act on
/// someone's behalf (the MCP server), never for the blocks.
pub async fn run_read_only(
    connection: &ConnectionConfig,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, String> {
    match connection {
        ConnectionConfig::Sqlite { path } => sqlite::run_read_only(path, sql, max_rows)
            .await
            .map_err(|error| error.to_string()),
        ConnectionConfig::Postgres(server) => {
            let password = server.resolve_password(None)?;
            postgres::run_read_only(server, password.as_deref(), sql, max_rows).await
        }
        ConnectionConfig::Mysql(server) => {
            let password = server.resolve_password(None)?;
            mysql::run_read_only(server, password.as_deref(), sql, max_rows).await
        }
    }
}

/// Check that a connection works, before it is saved. `password` is the one
/// typed in the form; when absent, the keychain entry is used.
/// Answers with the server version on success.
#[tauri::command]
pub async fn test_connection(
    connection: ConnectionConfig,
    password: Option<String>,
) -> Result<String, String> {
    match connection {
        ConnectionConfig::Sqlite { path } => sqlite::server_version(&path).await,
        ConnectionConfig::Postgres(server) => {
            let password = server.resolve_password(password)?;
            postgres::server_version(&server, password.as_deref()).await
        }
        ConnectionConfig::Mysql(server) => {
            let password = server.resolve_password(password)?;
            mysql::server_version(&server, password.as_deref()).await
        }
    }
}

/// Bound a connection attempt by [`CONNECT_TIMEOUT`], with a readable error.
async fn connect_with_timeout<C, F>(server: &ServerConnection, connect: F) -> Result<C, String>
where
    F: std::future::Future<Output = Result<C, sqlx::Error>>,
{
    match tokio::time::timeout(CONNECT_TIMEOUT, connect).await {
        Ok(connection) => connection.map_err(|error| error.to_string()),
        Err(_) => Err(format!(
            "{}:{} did not answer within {} seconds",
            server.host,
            server.port,
            CONNECT_TIMEOUT.as_secs()
        )),
    }
}

/// Skip leading whitespace and SQL comments (`-- …` and `/* … */`) so the
/// statement keyword can be inspected.
fn strip_leading_comments(sql: &str) -> &str {
    let mut rest = sql.trim_start();
    loop {
        if let Some(after) = rest.strip_prefix("--") {
            rest = after
                .find('\n')
                .map_or("", |i| &after[i + 1..])
                .trim_start();
        } else if let Some(after) = rest.strip_prefix("/*") {
            rest = after
                .find("*/")
                .map_or("", |i| &after[i + 2..])
                .trim_start();
        } else {
            return rest;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rebuilds_a_parameterized_statement_with_engine_placeholders() {
        let statement = ParameterizedStatement {
            fragments: vec![
                "SELECT * FROM t WHERE a = ".into(),
                " AND b = ".into(),
                "".into(),
            ],
            values: vec![Some("1".into()), Some("x".into())],
        };
        assert!(statement.validate().is_ok());
        assert_eq!(
            statement.sql_with(|position| format!("${position}")),
            "SELECT * FROM t WHERE a = $1 AND b = $2"
        );
        let missing_fragment = ParameterizedStatement {
            fragments: vec!["SELECT ".into(), "".into()],
            values: vec![Some("1".into()), Some("2".into())],
        };
        assert!(missing_fragment.validate().is_err());
        let no_parameter = ParameterizedStatement {
            fragments: vec!["SELECT 1".into()],
            values: vec![],
        };
        assert!(no_parameter.validate().is_err());
    }

    #[test]
    fn binds_only_plain_integers_as_numbers() {
        assert_eq!(integer_value("42"), Some(42));
        assert_eq!(integer_value("-7"), Some(-7));
        assert_eq!(integer_value("0"), Some(0));
        assert_eq!(integer_value("007"), None);
        assert_eq!(integer_value("4.2"), None);
        assert_eq!(integer_value("-"), None);
        assert_eq!(integer_value(""), None);
        assert_eq!(integer_value("99999999999999999999"), None);
    }

    fn index_column(table: &str, index: &str, column: &str) -> IndexColumnRow {
        IndexColumnRow {
            table: table.into(),
            index: index.into(),
            unique: index.starts_with("uq"),
            primary: false,
            column: column.into(),
        }
    }

    #[test]
    fn groups_index_columns_per_table_and_index() {
        let grouped = group_index_columns(vec![
            index_column("orders", "idx_orders_customer", "customer_id"),
            index_column("orders", "uq_orders_number", "year"),
            index_column("orders", "uq_orders_number", "number"),
            index_column("users", "uq_users_email", "email"),
        ]);
        let orders = &grouped["orders"];
        assert_eq!(orders.len(), 2);
        assert_eq!(orders[1].columns, vec!["year", "number"]);
        assert!(orders[1].unique);
        assert_eq!(grouped["users"][0].name, "uq_users_email");
    }

    #[test]
    fn parses_connection_configs_from_the_frontend() {
        let sqlite: ConnectionConfig =
            serde_json::from_str(r#"{"engine":"sqlite","path":"/tmp/a.db"}"#).unwrap();
        assert!(matches!(sqlite, ConnectionConfig::Sqlite { path } if path == "/tmp/a.db"));

        let postgres: ConnectionConfig = serde_json::from_str(
            r#"{"engine":"postgres","host":"db","port":5432,"database":"app","user":"me",
                "sslMode":"require","credentialId":"graft-1"}"#,
        )
        .unwrap();
        let ConnectionConfig::Postgres(server) = postgres else {
            panic!("expected a postgres connection");
        };
        assert_eq!(server.ssl_mode, SslMode::Require);
        assert_eq!(server.credential_id.as_deref(), Some("graft-1"));

        let mysql: ConnectionConfig = serde_json::from_str(
            r#"{"engine":"mysql","host":"db","port":3306,"database":"app","user":"me"}"#,
        )
        .unwrap();
        let ConnectionConfig::Mysql(server) = mysql else {
            panic!("expected a mysql connection");
        };
        assert_eq!(server.ssl_mode, SslMode::Prefer);
    }

    #[test]
    fn a_typed_password_wins_over_the_keychain() {
        let server = ServerConnection {
            host: "db".into(),
            port: 5432,
            database: "app".into(),
            user: "me".into(),
            ssl_mode: SslMode::Prefer,
            credential_id: None,
            ssh: None,
        };
        assert_eq!(
            server
                .resolve_password(Some("typed".into()))
                .unwrap()
                .as_deref(),
            Some("typed")
        );
        assert_eq!(server.resolve_password(None).unwrap(), None);
    }

    /// What every engine must refuse in read-only mode; each one would leave a
    /// trace in `graft_read_only` if it went through.
    const WRITE_ATTEMPTS: [&str; 4] = [
        "INSERT INTO graft_read_only VALUES (2)",
        "DELETE FROM graft_read_only",
        "CREATE TABLE graft_read_only_new (n INT)",
        "COMMIT; DELETE FROM graft_read_only",
    ];

    #[tokio::test]
    async fn sqlite_read_only_reads_and_never_writes() {
        let dir = std::env::temp_dir().join(format!("graft-read-only-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db").to_string_lossy().into_owned();
        let mut setup = sqlite::connect(&path).await.unwrap();
        sqlite::run_on(
            &mut setup,
            "CREATE TABLE graft_read_only (n INT); INSERT INTO graft_read_only VALUES (1)",
            10,
        )
        .await
        .unwrap();

        for attempt in WRITE_ATTEMPTS {
            assert!(
                sqlite::run_read_only(&path, attempt, 10).await.is_err(),
                "{attempt}"
            );
        }
        let counted = sqlite::run_read_only(&path, "SELECT count(*) FROM graft_read_only", 10)
            .await
            .unwrap();
        assert_eq!(counted.rows[0][0], serde_json::Value::from(1));

        let missing = dir.join("missing.db").to_string_lossy().into_owned();
        assert!(sqlite::run_read_only(&missing, "SELECT 1", 10)
            .await
            .is_err());
        assert!(
            !std::path::Path::new(&missing).exists(),
            "no empty database is created"
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn postgres_read_only_reads_and_never_writes() {
        let Some((server, password)) = test_support::server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let mut setup = postgres::connect(&server, Some(&password)).await.unwrap();
        postgres::run_on(
            &mut setup,
            "DROP TABLE IF EXISTS graft_read_only, graft_read_only_new; \
             CREATE TABLE graft_read_only (n INT); INSERT INTO graft_read_only VALUES (1)",
            10,
        )
        .await
        .unwrap();

        for attempt in WRITE_ATTEMPTS {
            assert!(
                postgres::run_read_only(&server, Some(&password), attempt, 10)
                    .await
                    .is_err(),
                "{attempt}"
            );
        }
        let counted = postgres::run_read_only(
            &server,
            Some(&password),
            "SELECT count(*) AS n FROM graft_read_only",
            10,
        )
        .await
        .unwrap();
        assert_eq!(counted.rows[0][0], serde_json::Value::from(1));
        let tables = postgres::run_read_only(
            &server,
            Some(&password),
            "SELECT count(*) FROM pg_tables WHERE tablename = 'graft_read_only_new'",
            10,
        )
        .await
        .unwrap();
        assert_eq!(tables.rows[0][0], serde_json::Value::from(0));
        postgres::run_on(&mut setup, "DROP TABLE graft_read_only", 10)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn mysql_read_only_reads_and_never_writes() {
        let Some((server, password)) = test_support::server_from_env("GRAFT_TEST_MYSQL") else {
            return;
        };
        let mut setup = mysql::connect(&server, Some(&password)).await.unwrap();
        for statement in [
            "DROP TABLE IF EXISTS graft_read_only, graft_read_only_new",
            "CREATE TABLE graft_read_only (n INT)",
            "INSERT INTO graft_read_only VALUES (1)",
        ] {
            mysql::run_on(&mut setup, statement, 10).await.unwrap();
        }

        for attempt in WRITE_ATTEMPTS {
            assert!(
                mysql::run_read_only(&server, Some(&password), attempt, 10)
                    .await
                    .is_err(),
                "{attempt}"
            );
        }
        let counted = mysql::run_read_only(
            &server,
            Some(&password),
            "SELECT count(*) FROM graft_read_only",
            10,
        )
        .await
        .unwrap();
        assert_eq!(counted.rows[0][0], serde_json::Value::from(1));
        let tables = mysql::run_read_only(
            &server,
            Some(&password),
            "SELECT count(*) FROM information_schema.tables \
             WHERE table_schema = DATABASE() AND table_name = 'graft_read_only_new'",
            10,
        )
        .await
        .unwrap();
        assert_eq!(tables.rows[0][0], serde_json::Value::from(0));
        mysql::run_on(&mut setup, "DROP TABLE graft_read_only", 10)
            .await
            .unwrap();
    }
}
