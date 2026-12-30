//! The database sessions shared by the blocks of the open project.
//!
//! Blocks run on a connection that stays open between runs, like a SQL
//! console: a `SET search_path`, a temporary table or a transaction opened in
//! one block is still there in the next. A project can use several databases,
//! so the store keeps one session per database; running on one leaves the
//! others as they are. A connection that broke (server restart, network loss)
//! is dropped so the next run reconnects.
//!
//! A running statement can be interrupted from a second connection
//! (PostgreSQL `pg_cancel_backend`, MySQL `KILL QUERY`) or, for SQLite, with
//! `sqlite3_interrupt` on the connection itself: the store keeps what that
//! needs outside the session lock, which the statement holds.
//!
//! A script that opens and commits its own transaction
//! ([`SqlToRun::Transaction`]) is all or nothing: when a statement fails, the
//! session does not stay inside the half-done transaction, where a later
//! commit would keep the statements that had passed. The changes made in a
//! result's rows ([`SqlToRun::RowChanges`]) are too, and a statement that does
//! not change exactly one row counts as a failure.

use sqlx::mysql::MySqlConnection;
use sqlx::postgres::PgConnection;
use sqlx::sqlite::SqliteConnection;
use sqlx::Connection;
use std::collections::HashMap;
use std::sync::{Mutex as SyncMutex, MutexGuard};
use std::time::Instant;
use tokio::sync::Mutex;

use super::{
    mysql, postgres, sqlite, ConnectionConfig, ParameterizedStatement, QueryResult,
    ServerConnection, SqlError, SqlToRun,
};

pub(super) enum EngineConnection {
    Sqlite(SqliteConnection),
    Postgres(PgConnection),
    Mysql(MySqlConnection),
}

impl EngineConnection {
    pub(super) async fn open(
        config: &ConnectionConfig,
        password: Option<&str>,
    ) -> Result<Self, String> {
        Ok(match config {
            ConnectionConfig::Sqlite { path } => Self::Sqlite(
                sqlite::connect(path)
                    .await
                    .map_err(|error| error.to_string())?,
            ),
            ConnectionConfig::Postgres(server) => {
                Self::Postgres(postgres::connect(server, password).await?)
            }
            ConnectionConfig::Mysql(server) => Self::Mysql(mysql::connect(server, password).await?),
        })
    }

    /// How to interrupt this connection's statements from another one.
    pub(super) async fn cancel_target(
        &mut self,
        config: &ConnectionConfig,
    ) -> Result<Option<CancelTarget>, String> {
        Ok(match (self, config) {
            (Self::Postgres(connection), ConnectionConfig::Postgres(server)) => {
                Some(CancelTarget::Postgres {
                    server: server.clone(),
                    backend_pid: postgres::backend_pid(connection).await?,
                })
            }
            (Self::Mysql(connection), ConnectionConfig::Mysql(server)) => {
                Some(CancelTarget::Mysql {
                    server: server.clone(),
                    connection_id: mysql::connection_id(connection).await?,
                })
            }
            (Self::Sqlite(connection), ConnectionConfig::Sqlite { .. }) => Some(
                CancelTarget::Sqlite(sqlite::InterruptHandle::of(connection).await?),
            ),
            _ => None,
        })
    }

    async fn run(
        &mut self,
        work: SqlToRun<'_>,
        max_rows: usize,
    ) -> Result<QueryResult, RunFailure> {
        match work {
            SqlToRun::Script(sql) | SqlToRun::Transaction(sql) => {
                Ok(self.run_script(sql, max_rows).await?)
            }
            SqlToRun::RowChanges(statements) => self.apply_row_changes(statements).await,
            SqlToRun::Parameterized(statement) => {
                Ok(self.run_parameterized(statement, max_rows).await?)
            }
        }
    }

    pub(super) async fn run_script(
        &mut self,
        sql: &str,
        max_rows: usize,
    ) -> Result<QueryResult, sqlx::Error> {
        match self {
            Self::Sqlite(connection) => sqlite::run_on(connection, sql, max_rows).await,
            Self::Postgres(connection) => postgres::run_on(connection, sql, max_rows).await,
            Self::Mysql(connection) => mysql::run_on(connection, sql, max_rows).await,
        }
    }

    async fn run_parameterized(
        &mut self,
        statement: &ParameterizedStatement,
        max_rows: usize,
    ) -> Result<QueryResult, sqlx::Error> {
        match self {
            Self::Sqlite(connection) => {
                sqlite::run_parameterized_on(connection, statement, max_rows).await
            }
            Self::Postgres(connection) => {
                postgres::run_parameterized_on(connection, statement, max_rows).await
            }
            Self::Mysql(connection) => {
                mysql::run_parameterized_on(connection, statement, max_rows).await
            }
        }
    }

    /// Run the statements one by one, to check each of them before `COMMIT`.
    /// A failure leaves the transaction open: the caller rolls it back.
    async fn apply_row_changes(
        &mut self,
        statements: &[String],
    ) -> Result<QueryResult, RunFailure> {
        let started = Instant::now();
        let mut rows_affected = 0;
        let mut statement_start = 0;
        for (index, statement) in statements.iter().enumerate() {
            let changed_rows = self
                .run_script(statement, 1)
                .await
                .map_err(|error| RunFailure::Sql {
                    error,
                    statement_start,
                })?
                .rows_affected;
            let is_begin_or_commit = index == 0 || index == statements.len() - 1;
            if !is_begin_or_commit {
                if changed_rows != 1 {
                    let leading_space = statement.len() - statement.trim_start().len();
                    return Err(RunFailure::RowCount(SqlError {
                        message: row_count_message(statement.trim(), changed_rows),
                        position: Some(statement_start + leading_space),
                    }));
                }
                rows_affected += 1;
            }
            statement_start += statement.chars().count();
        }
        Ok(QueryResult {
            rows_affected,
            elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            ..QueryResult::default()
        })
    }

    async fn is_in_transaction(&mut self) -> Option<bool> {
        match self {
            Self::Sqlite(connection) => sqlite::is_in_transaction(connection).await,
            Self::Postgres(connection) => postgres::is_in_transaction(connection).await,
            Self::Mysql(connection) => mysql::is_in_transaction(connection).await,
        }
    }

    /// Undo what a failed script left in its transaction. Answers whether the
    /// connection is now known to be outside any transaction.
    pub(super) async fn roll_back(&mut self) -> bool {
        // Refused when the engine already ended the transaction itself: the
        // check below is what tells.
        let _ = self.run_script("ROLLBACK", 1).await;
        self.is_in_transaction().await == Some(false)
    }

    /// Why a transaction script can't run inside the transaction already open.
    async fn open_transaction_refusal(&mut self) -> &'static str {
        let is_autocommit_off = match self {
            Self::Mysql(connection) => mysql::is_autocommit_off(connection).await,
            Self::Sqlite(_) | Self::Postgres(_) => false,
        };
        if is_autocommit_off {
            AUTOCOMMIT_OFF_REFUSAL
        } else {
            OPEN_TRANSACTION_REFUSAL
        }
    }

    pub(super) async fn close(self) {
        // Closing politely only spares the server a dangling connection; a
        // failure here changes nothing for the user, the socket goes anyway.
        let _ = match self {
            Self::Sqlite(connection) => connection.close().await,
            Self::Postgres(connection) => connection.close().await,
            Self::Mysql(connection) => connection.close().await,
        };
    }
}

/// What interrupting the session's running statement takes: for a server,
/// the session's id on it, used from a second connection.
#[derive(Clone)]
pub(super) enum CancelTarget {
    /// Only valid while the session's connection is open: the store only
    /// publishes it while a statement runs, under the lock closing also takes.
    Sqlite(sqlite::InterruptHandle),
    Postgres {
        server: ServerConnection,
        backend_pid: i32,
    },
    Mysql {
        server: ServerConnection,
        connection_id: u64,
    },
}

struct Session {
    connection: EngineConnection,
    cancel_target: Option<CancelTarget>,
}

/// Running the script would commit or break the transaction already open on
/// the session: MySQL commits it on `BEGIN`, PostgreSQL on the script's
/// `COMMIT`, SQLite refuses to nest.
const OPEN_TRANSACTION_REFUSAL: &str = "A transaction is already open on this database. \
     Commit it or roll it back first, then run this script again. Nothing was run.";
/// Without autocommit, ending a transaction is not enough: MySQL is at once
/// inside the next one.
const AUTOCOMMIT_OFF_REFUSAL: &str = "Autocommit is off on this session, so a transaction is \
     always open. Commit it or roll it back, run SET autocommit = 1, then run this script again. \
     Nothing was run.";
const ROLLED_BACK_NOTICE: &str = "The script's transaction was rolled back.";

/// Why a run stopped.
enum RunFailure {
    /// The engine refused a statement, which starts `statement_start`
    /// characters into the SQL submitted.
    Sql {
        error: sqlx::Error,
        statement_start: usize,
    },
    /// A change did not touch exactly its row.
    RowCount(SqlError),
}

impl From<sqlx::Error> for RunFailure {
    fn from(error: sqlx::Error) -> Self {
        Self::Sql {
            error,
            statement_start: 0,
        }
    }
}

impl RunFailure {
    fn into_sql_error(self) -> SqlError {
        match self {
            Self::Sql {
                error,
                statement_start,
            } => SqlError {
                position: postgres::error_position(&error)
                    .map(|position| statement_start + position),
                message: match postgres::error_detail(&error) {
                    Some(detail) => format!("{error}\n{detail}"),
                    None => error.to_string(),
                },
            },
            Self::RowCount(error) => error,
        }
    }
}

fn row_count_message(statement: &str, changed_rows: u64) -> String {
    let statement = shortened_statement(statement);
    if changed_rows == 0 {
        return format!(
            "No row was changed by: {statement}\nThe row may have been deleted, or its key changed, since \
             the table was read. Or another change here already deleted it (ON DELETE CASCADE), a \
             trigger skipped it, or its key is a rounded number that can't be matched exactly."
        );
    }
    format!("{changed_rows} rows instead of one were changed by: {statement}")
}

/// Characters of a statement kept on each side of the cut: the table, and the
/// condition that tells which row.
const STATEMENT_EXCERPT_LENGTH: usize = 150;

fn shortened_statement(statement: &str) -> String {
    let length = statement.chars().count();
    if length <= 2 * STATEMENT_EXCERPT_LENGTH {
        return statement.to_owned();
    }
    let start: String = statement.chars().take(STATEMENT_EXCERPT_LENGTH).collect();
    let end: String = statement
        .chars()
        .skip(length - STATEMENT_EXCERPT_LENGTH)
        .collect();
    format!("{start} … {end}")
}

#[derive(Default)]
pub struct SessionStore {
    /// One session per database, keyed by [`session_key`]. Runs are serialized
    /// by this lock, as in a console: one statement at a time.
    sessions: Mutex<HashMap<String, Session>>,
    /// The running statement's target, readable while that statement holds
    /// `sessions`, so it can be cancelled. None between runs.
    cancel_target: SyncMutex<Option<CancelTarget>>,
}

impl SessionStore {
    /// Run `work` on the session for `config`, opening (or replacing) it first
    /// if needed. The password is only looked up when a connection is opened.
    pub(crate) async fn run(
        &self,
        config: &ConnectionConfig,
        resolve_password: impl FnOnce() -> Result<Option<String>, String>,
        work: SqlToRun<'_>,
        max_rows: usize,
    ) -> Result<QueryResult, SqlError> {
        let key = session_key(config);
        let mut sessions = self.sessions.lock().await;
        if !sessions.contains_key(&key) {
            let password = resolve_password()?;
            let mut connection = EngineConnection::open(config, password.as_deref()).await?;
            let cancel_target = connection.cancel_target(config).await?;
            sessions.insert(
                key.clone(),
                Session {
                    connection,
                    cancel_target,
                },
            );
        }
        let session = sessions.get_mut(&key).expect("the session was just opened");
        let is_transaction_script =
            matches!(work, SqlToRun::Transaction(_) | SqlToRun::RowChanges(_));
        // A session that cannot answer (None) is broken: running tells why.
        if is_transaction_script && session.connection.is_in_transaction().await == Some(true) {
            let refusal = session.connection.open_transaction_refusal().await;
            return Err(SqlError::from(refusal.to_string()));
        }
        *self.lock_cancel_target() = session.cancel_target.clone();
        let outcome = session.connection.run(work, max_rows).await;
        *self.lock_cancel_target() = None;
        match outcome {
            Ok(result) => Ok(result),
            Err(RunFailure::Sql { error, .. }) if is_connection_lost(&error) => {
                sessions.remove(&key);
                Err(SqlError::from(format!(
                    "{error} (the connection was lost; the next run reconnects)"
                )))
            }
            Err(failure) => {
                let SqlError { message, position } = failure.into_sql_error();
                if !is_transaction_script {
                    return Err(SqlError { message, position });
                }
                if !session.connection.roll_back().await {
                    // Dropping the connection makes the engine roll back.
                    sessions.remove(&key);
                }
                Err(SqlError {
                    message: format!("{message}\n{ROLLED_BACK_NOTICE}"),
                    position,
                })
            }
        }
    }

    /// Interrupt the statement running now, whatever its database. Answers
    /// false when nothing runs.
    pub async fn cancel(
        &self,
        resolve_password: impl FnOnce(&ServerConnection) -> Result<Option<String>, String>,
    ) -> Result<bool, String> {
        if self.interrupt_sqlite_statement() {
            return Ok(true);
        }
        let target = self.lock_cancel_target().clone();
        match target {
            // A SQLite target here appeared after the check above: its statement is just starting.
            None | Some(CancelTarget::Sqlite(_)) => return Ok(false),
            Some(CancelTarget::Postgres {
                server,
                backend_pid,
            }) => {
                let password = resolve_password(&server)?;
                postgres::cancel_backend(&server, password.as_deref(), backend_pid).await?;
            }
            Some(CancelTarget::Mysql {
                server,
                connection_id,
            }) => {
                let password = resolve_password(&server)?;
                mysql::kill_query(&server, password.as_deref(), connection_id).await?;
            }
        }
        Ok(true)
    }

    /// Whether the session on this database is inside a transaction: false
    /// without a session, None when the session could not answer.
    pub async fn is_in_transaction(&self, config: &ConnectionConfig) -> Option<bool> {
        match self.sessions.lock().await.get_mut(&session_key(config)) {
            Some(session) => session.connection.is_in_transaction().await,
            None => Some(false),
        }
    }

    /// Interrupt a SQLite session's statement; false when the session is not SQLite.
    fn interrupt_sqlite_statement(&self) -> bool {
        let target = self.lock_cancel_target();
        let Some(CancelTarget::Sqlite(handle)) = target.as_ref() else {
            return false;
        };
        // SAFETY: the target is only set while its statement runs, under the
        // `sessions` lock, so the connection is open and cannot close while
        // this lock is held (see `CancelTarget::Sqlite`).
        unsafe { handle.interrupt() };
        true
    }

    fn lock_cancel_target(&self) -> MutexGuard<'_, Option<CancelTarget>> {
        // The value is a plain id: a panic elsewhere cannot leave it half-written.
        self.cancel_target
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Close the session on one database, or every session with None:
    /// temporary tables, settings and any open transaction are discarded (an
    /// uncommitted transaction is rolled back by the server).
    pub async fn reset(&self, config: Option<&ConnectionConfig>) {
        let mut sessions = self.sessions.lock().await;
        let closing: Vec<Session> = match config {
            Some(config) => sessions.remove(&session_key(config)).into_iter().collect(),
            None => sessions.drain().map(|(_, session)| session).collect(),
        };
        for session in closing {
            session.connection.close().await;
        }
    }
}

/// Identifies the database a session is connected to, and the bastion it is
/// reached through. The password is not part of it: changing it does not
/// invalidate an authenticated connection.
fn session_key(config: &ConnectionConfig) -> String {
    let server_key = |engine: &str, server: &ServerConnection| {
        let route = match &server.ssh {
            Some(ssh) => format!("&ssh={}@{}:{}", ssh.user, ssh.host, ssh.port),
            None => String::new(),
        };
        format!(
            "{engine}://{}@{}:{}/{}?ssl={:?}{route}",
            server.user, server.host, server.port, server.database, server.ssl_mode
        )
    };
    match config {
        ConnectionConfig::Sqlite { path } => format!("sqlite://{path}"),
        ConnectionConfig::Postgres(server) => server_key("postgres", server),
        ConnectionConfig::Mysql(server) => server_key("mysql", server),
    }
}

/// Errors after which the connection can't be trusted any more. A SQL error
/// (syntax, constraint…) keeps the session, as in any SQL console.
fn is_connection_lost(error: &sqlx::Error) -> bool {
    matches!(
        error,
        sqlx::Error::Io(_)
            | sqlx::Error::Tls(_)
            | sqlx::Error::Protocol(_)
            | sqlx::Error::WorkerCrashed
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_password() -> Result<Option<String>, String> {
        Ok(None)
    }

    fn temporary_database(name: &str) -> (std::path::PathBuf, ConnectionConfig) {
        let dir = std::env::temp_dir().join(format!("graft-session-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let config = ConnectionConfig::Sqlite {
            path: path.to_string_lossy().into_owned(),
        };
        (dir, config)
    }

    #[tokio::test]
    async fn keeps_session_state_between_runs_until_reset() {
        let (dir, config) = temporary_database("state");
        let sessions = SessionStore::default();

        sessions
            .run(
                &config,
                no_password,
                SqlToRun::Script("CREATE TEMP TABLE scratch (n INTEGER)"),
                10,
            )
            .await
            .unwrap();
        sessions
            .run(
                &config,
                no_password,
                SqlToRun::Script("INSERT INTO scratch VALUES (1), (2)"),
                10,
            )
            .await
            .unwrap();
        let counted = sessions
            .run(
                &config,
                no_password,
                SqlToRun::Script("SELECT COUNT(*) AS n FROM scratch"),
                10,
            )
            .await
            .unwrap();
        assert_eq!(counted.rows[0][0], serde_json::Value::from(2));

        sessions.reset(Some(&config)).await;
        let error = sessions
            .run(
                &config,
                no_password,
                SqlToRun::Script("SELECT * FROM scratch"),
                10,
            )
            .await
            .unwrap_err();
        assert!(
            error.message.contains("scratch"),
            "temporary table is gone after a reset: {error:?}"
        );

        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn each_database_keeps_its_own_session() {
        let (first_dir, first) = temporary_database("first");
        let (second_dir, second) = temporary_database("second");
        let sessions = SessionStore::default();
        let create_scratch = || SqlToRun::Script("CREATE TEMP TABLE scratch (n INTEGER)");
        let read_scratch = || SqlToRun::Script("SELECT * FROM scratch");

        sessions
            .run(&first, no_password, create_scratch(), 10)
            .await
            .unwrap();
        sessions
            .run(&second, no_password, create_scratch(), 10)
            .await
            .unwrap();
        assert!(
            sessions
                .run(&first, no_password, read_scratch(), 10)
                .await
                .is_ok(),
            "running on the second database left the first session alone"
        );

        sessions.reset(Some(&first)).await;
        assert!(sessions
            .run(&first, no_password, read_scratch(), 10)
            .await
            .is_err());
        assert!(
            sessions
                .run(&second, no_password, read_scratch(), 10)
                .await
                .is_ok(),
            "resetting one database keeps the other session"
        );

        sessions.reset(None).await;
        assert!(sessions
            .run(&second, no_password, read_scratch(), 10)
            .await
            .is_err());

        std::fs::remove_dir_all(first_dir).ok();
        std::fs::remove_dir_all(second_dir).ok();
    }

    /// Open a transaction, check the session reports it (and that asking did
    /// not change it), then close it.
    async fn reports_an_open_transaction(
        config: ConnectionConfig,
        password: Option<String>,
        begin: &str,
    ) {
        let sessions = SessionStore::default();
        let with_password = || Ok(password.clone());
        assert_eq!(
            sessions.is_in_transaction(&config).await,
            Some(false),
            "no session yet"
        );

        sessions
            .run(&config, with_password, SqlToRun::Script("SELECT 1"), 10)
            .await
            .unwrap();
        assert_eq!(sessions.is_in_transaction(&config).await, Some(false));

        sessions
            .run(&config, with_password, SqlToRun::Script(begin), 10)
            .await
            .unwrap();
        assert_eq!(sessions.is_in_transaction(&config).await, Some(true));
        assert_eq!(
            sessions.is_in_transaction(&config).await,
            Some(true),
            "asking twice keeps it open"
        );

        sessions
            .run(&config, with_password, SqlToRun::Script("ROLLBACK"), 10)
            .await
            .unwrap();
        assert_eq!(sessions.is_in_transaction(&config).await, Some(false));
    }

    #[tokio::test]
    async fn reports_an_open_sqlite_transaction() {
        let (dir, config) = temporary_database("transaction");
        reports_an_open_transaction(config, None, "BEGIN").await;
        std::fs::remove_dir_all(dir).ok();
    }

    /// Needs `GRAFT_TEST_POSTGRES` (see `test_support.rs`).
    #[tokio::test]
    async fn reports_an_open_postgres_transaction() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_POSTGRES")
        else {
            return;
        };
        reports_an_open_transaction(ConnectionConfig::Postgres(server), Some(password), "BEGIN")
            .await;
    }

    /// Needs `GRAFT_TEST_MYSQL` (see `test_support.rs`).
    #[tokio::test]
    async fn reports_an_open_mysql_transaction() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_MYSQL")
        else {
            return;
        };
        reports_an_open_transaction(
            ConnectionConfig::Mysql(server),
            Some(password),
            "START TRANSACTION",
        )
        .await;
    }

    /// A script that fails halfway leaves nothing behind, even after a later
    /// COMMIT, and never touches a transaction the user had already opened.
    async fn applies_a_transaction_script_entirely_or_not_at_all(
        config: ConnectionConfig,
        password: Option<String>,
    ) {
        let sessions = SessionStore::default();
        let run = |work| sessions.run(&config, || Ok(password.clone()), work, 10);
        let count_rows = || async {
            run(SqlToRun::Script("SELECT count(*) FROM graft_atomic"))
                .await
                .unwrap()
                .rows[0][0]
                .clone()
        };
        run(SqlToRun::Script(
            "DROP TABLE IF EXISTS graft_atomic; \
             CREATE TABLE graft_atomic (id INTEGER PRIMARY KEY); \
             INSERT INTO graft_atomic VALUES (1)",
        ))
        .await
        .unwrap();

        let failing_script = "BEGIN; INSERT INTO graft_atomic VALUES (2); \
             INSERT INTO graft_atomic VALUES (1); INSERT INTO graft_atomic VALUES (3); COMMIT;";
        let error = run(SqlToRun::Transaction(failing_script))
            .await
            .unwrap_err();
        assert!(error.message.ends_with(ROLLED_BACK_NOTICE), "{error:?}");
        assert_eq!(sessions.is_in_transaction(&config).await, Some(false));
        // SQLite refuses a COMMIT without a transaction; the servers ignore it.
        let _ = run(SqlToRun::Script("COMMIT")).await;
        assert_eq!(count_rows().await, serde_json::Value::from(1));

        run(SqlToRun::Script("BEGIN")).await.unwrap();
        run(SqlToRun::Script("INSERT INTO graft_atomic VALUES (10)"))
            .await
            .unwrap();
        let script = "BEGIN; INSERT INTO graft_atomic VALUES (2); COMMIT;";
        let refusal = run(SqlToRun::Transaction(script)).await.unwrap_err();
        assert_eq!(refusal.message, OPEN_TRANSACTION_REFUSAL);
        assert_eq!(sessions.is_in_transaction(&config).await, Some(true));
        run(SqlToRun::Script("ROLLBACK")).await.unwrap();
        assert_eq!(count_rows().await, serde_json::Value::from(1));

        run(SqlToRun::Transaction(script)).await.unwrap();
        assert_eq!(count_rows().await, serde_json::Value::from(2));
        run(SqlToRun::Script("DROP TABLE graft_atomic"))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn applies_a_sqlite_transaction_script_entirely_or_not_at_all() {
        let (dir, config) = temporary_database("atomic");
        applies_a_transaction_script_entirely_or_not_at_all(config, None).await;
        std::fs::remove_dir_all(dir).ok();
    }

    /// Needs `GRAFT_TEST_POSTGRES` (see `test_support.rs`).
    #[tokio::test]
    async fn applies_a_postgres_transaction_script_entirely_or_not_at_all() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_POSTGRES")
        else {
            return;
        };
        let config = ConnectionConfig::Postgres(server);
        applies_a_transaction_script_entirely_or_not_at_all(config, Some(password)).await;
    }

    /// Needs `GRAFT_TEST_MYSQL` (see `test_support.rs`).
    #[tokio::test]
    async fn applies_a_mysql_transaction_script_entirely_or_not_at_all() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_MYSQL")
        else {
            return;
        };
        let config = ConnectionConfig::Mysql(server);
        applies_a_transaction_script_entirely_or_not_at_all(config, Some(password)).await;
    }

    /// Every statement must change its own row and no other, or nothing is kept.
    async fn applies_row_changes_only_when_each_changes_one_row(
        config: ConnectionConfig,
        password: Option<String>,
    ) {
        let sessions = SessionStore::default();
        let setup = SqlToRun::Script(
            "DROP TABLE IF EXISTS graft_row_changes; \
             CREATE TABLE graft_row_changes (id INTEGER PRIMARY KEY, name VARCHAR(20)); \
             INSERT INTO graft_row_changes VALUES (1, 'a'), (2, 'a'), (3, 'c')",
        );
        sessions
            .run(&config, || Ok(password.clone()), setup, 10)
            .await
            .unwrap();
        let apply = |changes: &[&str]| {
            let mut statements = vec!["-- é\nBEGIN;".to_owned()];
            statements.extend(changes.iter().map(|change| format!("\n{change};")));
            statements.push("\nCOMMIT;".to_owned());
            statements
        };
        let missing = "UPDATE graft_row_changes SET name = 'x' WHERE id = 9";
        let several = "DELETE FROM graft_row_changes WHERE name = 'a'";
        let attempts = [missing, several].map(|wrong| {
            let valid = "UPDATE graft_row_changes SET name = 'z' WHERE id = 3";
            (wrong, apply(&[valid, wrong]))
        });
        // Writing the value already there still finds the row.
        let valid_changes = apply(&[
            "UPDATE graft_row_changes SET name = 'a' WHERE id = 1",
            "DELETE FROM graft_row_changes WHERE id = 3",
            "INSERT INTO graft_row_changes VALUES (4, 'd')",
        ]);
        let run = |work| sessions.run(&config, || Ok(password.clone()), work, 10);
        let names = || async {
            let read = SqlToRun::Script("SELECT name FROM graft_row_changes ORDER BY id");
            serde_json::to_string(&run(read).await.unwrap().rows).unwrap()
        };

        for (wrong, statements) in &attempts {
            let error = run(SqlToRun::RowChanges(statements)).await.unwrap_err();
            assert!(error.message.contains(wrong), "{error:?}");
            assert!(error.message.ends_with(ROLLED_BACK_NOTICE), "{error:?}");
            let sql: Vec<char> = statements.concat().chars().collect();
            let located: String = sql[error.position.unwrap()..].iter().collect();
            assert!(located.starts_with(wrong), "{located}");
            assert_eq!(sessions.is_in_transaction(&config).await, Some(false));
            assert_eq!(names().await, r#"[["a"],["a"],["c"]]"#);
        }

        let applied = run(SqlToRun::RowChanges(&valid_changes)).await.unwrap();
        assert_eq!(applied.rows_affected, 3);
        assert_eq!(names().await, r#"[["a"],["a"],["d"]]"#);
        run(SqlToRun::Script("DROP TABLE graft_row_changes"))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn applies_sqlite_row_changes_only_when_each_changes_one_row() {
        let (dir, config) = temporary_database("row-changes");
        applies_row_changes_only_when_each_changes_one_row(config, None).await;
        std::fs::remove_dir_all(dir).ok();
    }

    /// Needs `GRAFT_TEST_POSTGRES` (see `test_support.rs`).
    #[tokio::test]
    async fn applies_postgres_row_changes_only_when_each_changes_one_row() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_POSTGRES")
        else {
            return;
        };
        let config = ConnectionConfig::Postgres(server);
        applies_row_changes_only_when_each_changes_one_row(config, Some(password)).await;
    }

    /// Needs `GRAFT_TEST_MYSQL` (see `test_support.rs`).
    #[tokio::test]
    async fn applies_mysql_row_changes_only_when_each_changes_one_row() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_MYSQL")
        else {
            return;
        };
        let config = ConnectionConfig::Mysql(server);
        applies_row_changes_only_when_each_changes_one_row(config, Some(password)).await;
    }

    /// Needs `GRAFT_TEST_MYSQL` (see `test_support.rs`).
    #[tokio::test]
    async fn says_how_to_leave_a_mysql_session_without_autocommit() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_MYSQL")
        else {
            return;
        };
        let config = ConnectionConfig::Mysql(server);
        let sessions = SessionStore::default();
        let run = |work| sessions.run(&config, || Ok(Some(password.clone())), work, 10);
        run(SqlToRun::Script("SET autocommit = 0; BEGIN"))
            .await
            .unwrap();
        let script = SqlToRun::Transaction("BEGIN; SELECT 1; COMMIT;");
        let refusal = run(script).await.unwrap_err();
        assert_eq!(refusal.message, AUTOCOMMIT_OFF_REFUSAL);
        run(SqlToRun::Script("ROLLBACK; SET autocommit = 1"))
            .await
            .unwrap();
        let script = SqlToRun::Transaction("BEGIN; SELECT 1; COMMIT;");
        assert!(run(script).await.is_ok(), "the advice works");
    }

    #[test]
    fn keeps_both_ends_of_a_long_statement() {
        let statement = format!("UPDATE t SET a = '{}' WHERE id = 2;", "é".repeat(1000));
        let shortened = shortened_statement(&statement);
        assert!(shortened.starts_with("UPDATE t SET a = "));
        assert!(shortened.ends_with("WHERE id = 2;"));
        assert!(shortened.chars().count() < 320);
        assert_eq!(shortened_statement("DELETE FROM t"), "DELETE FROM t");
    }

    /// Start a long statement, cancel it from the side, and check it stopped
    /// early and the session still works.
    async fn cancels_a_long_statement(
        config: ConnectionConfig,
        password: String,
        long_statement: &str,
    ) {
        let sessions = std::sync::Arc::new(SessionStore::default());
        let with_password = {
            let password = password.clone();
            move || Ok(Some(password))
        };
        sessions
            .run(
                &config,
                with_password.clone(),
                SqlToRun::Script("SELECT 1"),
                10,
            )
            .await
            .unwrap();

        let started = std::time::Instant::now();
        let running = {
            let sessions = sessions.clone();
            let config = config.clone();
            let long_statement = long_statement.to_owned();
            tokio::spawn(async move {
                sessions
                    .run(
                        &config,
                        with_password,
                        SqlToRun::Script(&long_statement),
                        10,
                    )
                    .await
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let was_cancelled = sessions
            .cancel(|_| Ok(Some(password.clone())))
            .await
            .unwrap();
        assert!(was_cancelled);
        let outcome = running.await.unwrap();
        assert!(outcome.is_err(), "the cancelled statement fails");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(4),
            "the statement stopped early"
        );

        let after = sessions
            .run(
                &config,
                || Ok(Some(password.clone())),
                SqlToRun::Script("SELECT 2"),
                10,
            )
            .await;
        assert!(after.is_ok(), "the session survives a cancel: {after:?}");
        assert!(
            !sessions
                .cancel(|_| Ok(Some(password.clone())))
                .await
                .unwrap(),
            "nothing to cancel between runs"
        );
        sessions.reset(None).await;
    }

    #[tokio::test]
    async fn cancels_a_long_sqlite_statement() {
        let (dir, config) = temporary_database("cancel");
        cancels_a_long_statement(
            config,
            String::new(),
            "WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counter \
             WHERE n < 1000000000) SELECT count(*) FROM counter",
        )
        .await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn cancels_a_long_postgres_statement() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_POSTGRES")
        else {
            return;
        };
        cancels_a_long_statement(
            ConnectionConfig::Postgres(server),
            password,
            "SELECT pg_sleep(10)",
        )
        .await;
    }

    #[tokio::test]
    async fn cancels_a_long_mysql_statement() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_MYSQL")
        else {
            return;
        };
        cancels_a_long_statement(
            ConnectionConfig::Mysql(server),
            password,
            "SELECT SLEEP(10)",
        )
        .await;
    }

    /// Needs `GRAFT_TEST_POSTGRES` (see `test_support.rs`).
    #[tokio::test]
    async fn a_transaction_spans_several_runs() {
        let Some((server, password)) =
            super::super::test_support::server_from_env("GRAFT_TEST_POSTGRES")
        else {
            return;
        };
        let config = ConnectionConfig::Postgres(server);
        let sessions = SessionStore::default();
        let with_password = || Ok(Some(password.clone()));

        sessions
            .run(
                &config,
                with_password,
                SqlToRun::Script(
                    "DROP TABLE IF EXISTS graft_session; CREATE TABLE graft_session (n int)",
                ),
                10,
            )
            .await
            .unwrap();
        sessions
            .run(
                &config,
                with_password,
                SqlToRun::Script("BEGIN; INSERT INTO graft_session VALUES (1)"),
                10,
            )
            .await
            .unwrap();
        sessions
            .run(&config, with_password, SqlToRun::Script("ROLLBACK"), 10)
            .await
            .unwrap();
        let counted = sessions
            .run(
                &config,
                with_password,
                SqlToRun::Script("SELECT count(*) FROM graft_session"),
                10,
            )
            .await
            .unwrap();
        assert_eq!(
            counted.rows[0][0],
            serde_json::Value::from(0),
            "the insert was rolled back"
        );

        sessions
            .run(
                &config,
                with_password,
                SqlToRun::Script("DROP TABLE graft_session"),
                10,
            )
            .await
            .unwrap();
    }

    #[test]
    fn the_password_is_not_part_of_the_session_key() {
        let server = |credential_id: &str| ServerConnection {
            host: "db".into(),
            port: 5432,
            database: "app".into(),
            user: "me".into(),
            ssl_mode: super::super::SslMode::Prefer,
            credential_id: Some(credential_id.into()),
            ssh: None,
        };
        assert_eq!(
            session_key(&ConnectionConfig::Postgres(server("a"))),
            session_key(&ConnectionConfig::Postgres(server("b")))
        );
    }
}
