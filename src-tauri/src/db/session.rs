//! The database session shared by the blocks of the open project.
//!
//! Blocks run on one connection that stays open between runs, like a SQL
//! console: a `SET search_path`, a temporary table or a transaction opened in
//! one block is still there in the next. Graft works on one project at a time,
//! so the store keeps a single session; running against another database
//! closes the previous one. A connection that broke (server restart, network
//! loss) is dropped so the next run reconnects.
//!
//! A running statement can be interrupted from a second connection
//! (PostgreSQL `pg_cancel_backend`, MySQL `KILL QUERY`) or, for SQLite, with
//! `sqlite3_interrupt` on the connection itself: the store keeps what that
//! needs outside the session lock, which the statement holds.

use sqlx::mysql::MySqlConnection;
use sqlx::postgres::PgConnection;
use sqlx::sqlite::SqliteConnection;
use sqlx::Connection;
use std::sync::{Mutex as SyncMutex, MutexGuard};
use tokio::sync::Mutex;

use super::{
    mysql, postgres, sqlite, ConnectionConfig, QueryResult, ServerConnection, SqlError, SqlToRun,
};

enum EngineConnection {
    Sqlite(SqliteConnection),
    Postgres(PgConnection),
    Mysql(MySqlConnection),
}

impl EngineConnection {
    async fn open(config: &ConnectionConfig, password: Option<&str>) -> Result<Self, String> {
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
    async fn cancel_target(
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
    ) -> Result<QueryResult, sqlx::Error> {
        match (self, work) {
            (Self::Sqlite(connection), SqlToRun::Script(sql)) => {
                sqlite::run_on(connection, sql, max_rows).await
            }
            (Self::Postgres(connection), SqlToRun::Script(sql)) => {
                postgres::run_on(connection, sql, max_rows).await
            }
            (Self::Mysql(connection), SqlToRun::Script(sql)) => {
                mysql::run_on(connection, sql, max_rows).await
            }
            (Self::Sqlite(connection), SqlToRun::Parameterized(statement)) => {
                sqlite::run_parameterized_on(connection, statement, max_rows).await
            }
            (Self::Postgres(connection), SqlToRun::Parameterized(statement)) => {
                postgres::run_parameterized_on(connection, statement, max_rows).await
            }
            (Self::Mysql(connection), SqlToRun::Parameterized(statement)) => {
                mysql::run_parameterized_on(connection, statement, max_rows).await
            }
        }
    }

    async fn is_in_transaction(&mut self) -> Option<bool> {
        match self {
            Self::Sqlite(connection) => sqlite::is_in_transaction(connection).await,
            Self::Postgres(connection) => postgres::is_in_transaction(connection).await,
            Self::Mysql(connection) => mysql::is_in_transaction(connection).await,
        }
    }

    async fn close(self) {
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
enum CancelTarget {
    /// Only valid while the session's connection is open: the store clears
    /// it, under its lock, before closing that connection.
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
    /// Which database this connection belongs to (see [`session_key`]).
    key: String,
    connection: EngineConnection,
}

#[derive(Default)]
pub struct SessionStore {
    current: Mutex<Option<Session>>,
    /// Readable while a statement holds `current`, so it can be cancelled.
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
        let mut current = self.current.lock().await;
        if current.as_ref().is_some_and(|session| session.key != key) {
            if let Some(previous) = current.take() {
                *self.lock_cancel_target() = None;
                previous.connection.close().await;
            }
        }
        if current.is_none() {
            let password = resolve_password()?;
            let mut connection = EngineConnection::open(config, password.as_deref()).await?;
            *self.lock_cancel_target() = connection.cancel_target(config).await?;
            *current = Some(Session { key, connection });
        }

        let session = current.as_mut().expect("a session was just opened");
        match session.connection.run(work, max_rows).await {
            Ok(result) => Ok(result),
            Err(error) => {
                if is_connection_lost(&error) {
                    *self.lock_cancel_target() = None;
                    *current = None;
                    return Err(SqlError::from(format!(
                        "{error} (the connection was lost; the next run reconnects)"
                    )));
                }
                Err(SqlError {
                    message: error.to_string(),
                    position: postgres::error_position(&error),
                })
            }
        }
    }

    /// Interrupt the statement running on the session. Answers false when
    /// there is no session.
    pub async fn cancel(
        &self,
        resolve_password: impl FnOnce(&ServerConnection) -> Result<Option<String>, String>,
    ) -> Result<bool, String> {
        if self.interrupt_sqlite_statement() {
            return Ok(true);
        }
        let target = self.lock_cancel_target().clone();
        match target {
            // A SQLite target here appeared after the check above: nothing ran yet.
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

    /// Whether the session is inside a transaction: false without a session,
    /// None when the engine cannot tell (MySQL, unlike MariaDB).
    pub async fn is_in_transaction(&self) -> Option<bool> {
        match self.current.lock().await.as_mut() {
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
        // SAFETY: the connection is open while the target is set, and it
        // cannot close while this lock is held (see `CancelTarget::Sqlite`).
        unsafe { handle.interrupt() };
        true
    }

    fn lock_cancel_target(&self) -> MutexGuard<'_, Option<CancelTarget>> {
        // The value is a plain id: a panic elsewhere cannot leave it half-written.
        self.cancel_target
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Close the session: temporary tables, settings and any open transaction
    /// are discarded (an uncommitted transaction is rolled back by the server).
    pub async fn reset(&self) {
        *self.lock_cancel_target() = None;
        if let Some(session) = self.current.lock().await.take() {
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

        sessions.reset().await;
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
    async fn switching_database_replaces_the_session() {
        let (first_dir, first) = temporary_database("first");
        let (second_dir, second) = temporary_database("second");
        let sessions = SessionStore::default();

        sessions
            .run(
                &first,
                no_password,
                SqlToRun::Script("CREATE TEMP TABLE only_here (n INTEGER)"),
                10,
            )
            .await
            .unwrap();
        sessions
            .run(&second, no_password, SqlToRun::Script("SELECT 1"), 10)
            .await
            .unwrap();
        assert!(sessions
            .run(
                &first,
                no_password,
                SqlToRun::Script("SELECT * FROM only_here"),
                10
            )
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
            sessions.is_in_transaction().await,
            Some(false),
            "no session yet"
        );

        sessions
            .run(&config, with_password, SqlToRun::Script("SELECT 1"), 10)
            .await
            .unwrap();
        assert_eq!(sessions.is_in_transaction().await, Some(false));

        sessions
            .run(&config, with_password, SqlToRun::Script(begin), 10)
            .await
            .unwrap();
        assert_eq!(sessions.is_in_transaction().await, Some(true));
        assert_eq!(
            sessions.is_in_transaction().await,
            Some(true),
            "asking twice keeps it open"
        );

        sessions
            .run(&config, with_password, SqlToRun::Script("ROLLBACK"), 10)
            .await
            .unwrap();
        assert_eq!(sessions.is_in_transaction().await, Some(false));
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

    /// Needs `GRAFT_TEST_MYSQL` pointing at MariaDB (MySQL cannot tell).
    #[tokio::test]
    async fn reports_an_open_mariadb_transaction() {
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
        sessions.reset().await;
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
