//! Running a batch on Claude's behalf, on a connection of its own: entirely or
//! not at all, one statement at a time, within a time limit, and with an
//! honest answer when the outcome cannot be known.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sqlx::{Executor, MySqlConnection, Row};

use super::session::{CancelTarget, EngineConnection};
use super::{mysql, postgres, sqlite, ConnectionConfig, QueryResult};

/// How long a statement may take to give up once interrupted.
const INTERRUPTION_GRACE: Duration = Duration::from_secs(5);

/// Only a volatile function may change data, end a session, write a file… The
/// native ones that only compute are left out, like the UUID generators of the
/// `uuid-ossp` extension, whatever else bears their name; so are the handlers that
/// `TABLESAMPLE system (1)` names.
const POSTGRES_ACTING_FUNCTIONS: &str = "SELECT DISTINCT p.proname::text FROM pg_proc p \
    JOIN pg_type t ON t.oid = p.prorettype \
    WHERE p.provolatile = 'v' AND t.typname <> 'tsm_handler' \
    AND NOT (p.pronamespace = 'pg_catalog'::regnamespace AND p.proname IN (\
        'nextval', 'currval', 'lastval', 'random', 'random_normal', 'gen_random_uuid', \
        'uuidv4', 'uuidv7', 'clock_timestamp', 'timeofday', 'current_query', \
        'array_sample', 'array_shuffle')) \
    AND NOT EXISTS (SELECT 1 FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid \
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e' \
        AND d.refclassid = 'pg_extension'::regclass AND e.extname = 'uuid-ossp')";
const POSTGRES_ROW_FUNCTIONS: &str = "SELECT DISTINCT p.proname::text FROM pg_proc p \
    JOIN pg_type t ON t.oid = p.proargtypes[0] \
    WHERE p.provolatile = 'v' AND p.pronargs = 1 AND t.typtype IN ('c', 'p')";
/// What each server knows of the functions loaded from a library; which of the
/// two tables exists, and may be read, depends on the server and the user.
const MYSQL_LOADED_FUNCTIONS: [&str; 2] = [
    "SELECT CAST(name AS CHAR) FROM mysql.func",
    "SELECT CAST(UDF_NAME AS CHAR) FROM performance_schema.user_defined_functions",
];
/// Modes that change what a quote or a backslash means, and those that bring them.
const MYSQL_LEXICAL_MODES: [&str; 8] = [
    "NO_BACKSLASH_ESCAPES",
    "ANSI_QUOTES",
    "ANSI",
    "DB2",
    "MAXDB",
    "MSSQL",
    "ORACLE",
    "POSTGRESQL",
];

/// A statement of the batch, already checked to be a single one.
pub struct BatchStatement<'a> {
    pub sql: &'a str,
    /// Whether the server can prepare it, and so refuse it if it reads
    /// several statements where Graft read one.
    pub is_preparable: bool,
}

/// What the text of a statement does not say: what surrounds the database.
#[derive(Debug, Default)]
pub struct WriteSurroundings {
    /// Other databases a statement could name (MySQL).
    pub other_databases: Vec<String>,
    /// Functions that may change anything: those of the database, and in
    /// PostgreSQL the native ones that are volatile.
    pub routines: Vec<String>,
    /// Those that take one row, which PostgreSQL also calls as `users.purge`.
    pub row_routines: Vec<String>,
    /// Tables whose changes can't be rolled back (MySQL: MyISAM, Aria…).
    pub tables_without_rollback: Vec<String>,
}

#[derive(Debug, PartialEq)]
pub enum WriteFailure {
    /// Nothing of the batch is in the database. `statement` is the index of
    /// the one that failed, if one did.
    NotApplied {
        statement: Option<usize>,
        message: String,
    },
    /// The connection was lost, or time ran out, once the change could
    /// already be final.
    Unknown { message: String },
}

pub struct WriteConnection {
    connection: EngineConnection,
    /// Sent before each statement: the settings `sql_lexer` reads the SQL
    /// with, whatever the server, the role or an earlier statement chose.
    lexical_settings: Option<String>,
    cancel_target: Option<CancelTarget>,
    password: Option<String>,
}

struct Batch<'a> {
    statements: &'a [BatchStatement<'a>],
    lexical_settings: Option<&'a str>,
    is_in_transaction: bool,
    max_rows: usize,
}

/// Where a batch is, shared with the timer that watches it.
struct Progress {
    /// What was sent may already be final.
    may_be_final: AtomicBool,
    is_out_of_time: AtomicBool,
}

/// What stopped a batch, before it is known whether something stayed.
struct Stop {
    statement: Option<usize>,
    message: String,
    /// The connection still answers, and is outside any transaction.
    is_undone: bool,
}

impl WriteConnection {
    pub async fn open(config: &ConnectionConfig) -> Result<Self, String> {
        let password = match config {
            ConnectionConfig::Sqlite { .. } => None,
            ConnectionConfig::Postgres(server) | ConnectionConfig::Mysql(server) => {
                server.resolve_password(None)?
            }
        };
        Self::open_with_password(config, password).await
    }

    async fn open_with_password(
        config: &ConnectionConfig,
        password: Option<String>,
    ) -> Result<Self, String> {
        let mut connection = EngineConnection::open(config, password.as_deref()).await?;
        let lexical_settings = connection.lexical_settings().await?;
        let cancel_target = connection.cancel_target(config).await?;
        Ok(Self {
            connection,
            lexical_settings,
            cancel_target,
            password,
        })
    }

    pub async fn surroundings(&mut self) -> Result<WriteSurroundings, String> {
        self.connection
            .read_surroundings()
            .await
            .map_err(|error| error.to_string())
    }

    /// Run the statements in one transaction, or on their own (MySQL commits a
    /// change of structure by itself). Answers one result per statement.
    pub async fn run_batch(
        mut self,
        statements: &[BatchStatement<'_>],
        is_in_transaction: bool,
        max_rows: usize,
        time_limit: Duration,
    ) -> Result<Vec<QueryResult>, WriteFailure> {
        // Without a transaction, each statement is final as soon as it is sent.
        let progress = Progress {
            may_be_final: AtomicBool::new(!is_in_transaction),
            is_out_of_time: AtomicBool::new(false),
        };
        let cancel_target = self.cancel_target.take();
        let outcome = {
            let batch = Batch {
                statements,
                lexical_settings: self.lexical_settings.as_deref(),
                is_in_transaction,
                max_rows,
            };
            let run = self.connection.run_statements(&batch, &progress);
            tokio::pin!(run);
            match tokio::time::timeout(time_limit, &mut run).await {
                Ok(outcome) => outcome,
                Err(_) => {
                    progress.is_out_of_time.store(true, Ordering::SeqCst);
                    let limit = format!("Stopped after {} s", time_limit.as_secs());
                    // Best effort: a server that can't be told gets the grace period too.
                    if let Some(target) = &cancel_target {
                        let interruption = target.interrupt(self.password.as_deref());
                        let _ = tokio::time::timeout(INTERRUPTION_GRACE, interruption).await;
                    }
                    match tokio::time::timeout(INTERRUPTION_GRACE, &mut run).await {
                        Ok(outcome) => outcome.map_err(|stop| Stop {
                            message: format!("{limit}: {}", stop.message),
                            ..stop
                        }),
                        Err(_) => Err(Stop {
                            statement: None,
                            message: format!("{limit}, without an answer"),
                            is_undone: false,
                        }),
                    }
                }
            }
        };
        match outcome {
            Ok(results) => {
                self.connection.close().await;
                Ok(results)
            }
            // Dropping the connection makes the server roll back what was not committed.
            Err(stop) if stop.is_undone || !progress.may_be_final.load(Ordering::SeqCst) => {
                Err(WriteFailure::NotApplied {
                    statement: stop.statement,
                    message: stop.message,
                })
            }
            Err(stop) => Err(WriteFailure::Unknown {
                message: stop.message,
            }),
        }
    }
}

impl EngineConnection {
    /// The statement that sets how this session reads quotes and backslashes,
    /// as `sql_lexer` does. SQLite has none: it is set here, for good.
    async fn lexical_settings(&mut self) -> Result<Option<String>, String> {
        match self {
            Self::Sqlite(connection) => {
                sqlite::read_double_quotes_as_names(connection).await?;
                Ok(None)
            }
            Self::Postgres(_) => Ok(Some("SET standard_conforming_strings = on".into())),
            Self::Mysql(connection) => {
                // Once only: it would commit an open transaction.
                connection
                    .execute("SET SESSION autocommit = 1")
                    .await
                    .map_err(|error| error.to_string())?;
                let row = connection
                    .fetch_one("SELECT CAST(@@SESSION.sql_mode AS CHAR)")
                    .await
                    .map_err(|error| error.to_string())?;
                let mode: String = row.try_get(0).map_err(|error| error.to_string())?;
                Ok(Some(format!(
                    "SET SESSION sql_mode = '{}'",
                    without_lexical_modes(&mode)
                )))
            }
        }
    }

    async fn read_surroundings(&mut self) -> Result<WriteSurroundings, sqlx::Error> {
        match self {
            Self::Sqlite(_) => Ok(WriteSurroundings::default()),
            Self::Postgres(connection) => Ok(WriteSurroundings {
                routines: names(connection.fetch_all(POSTGRES_ACTING_FUNCTIONS).await?)?,
                row_routines: names(connection.fetch_all(POSTGRES_ROW_FUNCTIONS).await?)?,
                ..WriteSurroundings::default()
            }),
            Self::Mysql(connection) => Ok(WriteSurroundings {
                row_routines: Vec::new(),
                other_databases: names(
                    connection
                        .fetch_all(
                            "SELECT CAST(SCHEMA_NAME AS CHAR) FROM information_schema.SCHEMATA \
                             WHERE SCHEMA_NAME <> 'information_schema' \
                             AND LOWER(SCHEMA_NAME) <> LOWER(DATABASE())",
                        )
                        .await?,
                )?,
                routines: mysql_routines(connection).await?,
                tables_without_rollback: names(
                    connection
                        .fetch_all(
                            "SELECT CAST(t.TABLE_NAME AS CHAR) FROM information_schema.TABLES t \
                             JOIN information_schema.ENGINES e ON e.ENGINE = t.ENGINE \
                             WHERE t.TABLE_SCHEMA = DATABASE() \
                             AND COALESCE(e.TRANSACTIONS, 'NO') <> 'YES'",
                        )
                        .await?,
                )?,
            }),
        }
    }

    async fn run_statements(
        &mut self,
        batch: &Batch<'_>,
        progress: &Progress,
    ) -> Result<Vec<QueryResult>, Stop> {
        let is_in_transaction = batch.is_in_transaction;
        if is_in_transaction {
            if let Err(error) = self.run_script(self.begin_statement(), 1).await {
                return Err(self.undo(None, error).await);
            }
        }
        let mut results = Vec::with_capacity(batch.statements.len());
        for (index, statement) in batch.statements.iter().enumerate() {
            if let Some(settings) = batch.lexical_settings {
                if let Err(error) = self.run_script(settings, 1).await {
                    return Err(self.undo(Some(index), error).await);
                }
            }
            match self.run_single(statement, batch.max_rows).await {
                Ok(result) => results.push(result),
                Err(error) => return Err(self.undo(Some(index), error).await),
            }
            // An interrupted statement may still answer (MySQL's SLEEP does).
            if is_in_transaction && progress.is_out_of_time.load(Ordering::SeqCst) {
                return Err(self.undo(Some(index), "interrupted").await);
            }
        }
        if is_in_transaction {
            progress.may_be_final.store(true, Ordering::SeqCst);
            if let Err(error) = self.run_script("COMMIT", 1).await {
                return Err(self.undo(None, error).await);
            }
        }
        Ok(results)
    }

    fn begin_statement(&self) -> &'static str {
        match self {
            // Takes the write lock at once, rather than fail halfway through.
            Self::Sqlite(_) => "BEGIN IMMEDIATE",
            Self::Postgres(_) => "BEGIN",
            Self::Mysql(_) => "START TRANSACTION",
        }
    }

    async fn run_single(
        &mut self,
        statement: &BatchStatement<'_>,
        max_rows: usize,
    ) -> Result<QueryResult, sqlx::Error> {
        if statement.is_preparable {
            match self {
                Self::Sqlite(_) => {}
                Self::Postgres(connection) => {
                    connection.prepare(statement.sql).await?;
                }
                Self::Mysql(connection) => {
                    connection.prepare(statement.sql).await?;
                }
            }
        }
        self.run_script(statement.sql, max_rows).await
    }

    async fn undo(&mut self, statement: Option<usize>, reason: impl ToString) -> Stop {
        Stop {
            statement,
            message: reason.to_string(),
            is_undone: self.roll_back().await,
        }
    }
}

impl CancelTarget {
    /// Stop what the connection is running, from outside it.
    async fn interrupt(&self, password: Option<&str>) -> Result<(), String> {
        match self {
            // SAFETY: `run_batch` keeps the connection borrowed by the statement it interrupts.
            Self::Sqlite(handle) => {
                unsafe { handle.interrupt() };
                Ok(())
            }
            Self::Postgres {
                server,
                backend_pid,
            } => postgres::cancel_backend(server, password, *backend_pid).await,
            Self::Mysql {
                server,
                connection_id,
            } => mysql::kill_query(server, password, *connection_id).await,
        }
    }
}

async fn mysql_routines(connection: &mut MySqlConnection) -> Result<Vec<String>, sqlx::Error> {
    let stored = "SELECT CAST(ROUTINE_NAME AS CHAR) FROM information_schema.ROUTINES \
                  WHERE ROUTINE_TYPE = 'FUNCTION'";
    let mut routines = names(connection.fetch_all(stored).await?)?;
    for loaded in MYSQL_LOADED_FUNCTIONS {
        // Best effort: the user may not have the right to read these tables.
        if let Ok(rows) = connection.fetch_all(loaded).await {
            routines.extend(names(rows)?);
        }
    }
    Ok(routines)
}

fn without_lexical_modes(sql_mode: &str) -> String {
    let kept: Vec<&str> = sql_mode
        .split(',')
        .filter(|mode| !MYSQL_LEXICAL_MODES.contains(mode))
        .collect();
    kept.join(",")
}

fn names<R: Row>(rows: Vec<R>) -> Result<Vec<String>, sqlx::Error>
where
    usize: sqlx::ColumnIndex<R>,
    String: for<'r> sqlx::Decode<'r, R::Database> + sqlx::Type<R::Database>,
{
    rows.iter().map(|row| row.try_get(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::super::test_support::server_from_env;
    use super::*;

    const LIMIT: Duration = Duration::from_secs(20);

    struct Database {
        config: ConnectionConfig,
        password: Option<String>,
        /// Never ends by itself.
        endless_statement: &'static str,
    }

    impl Database {
        async fn connect(&self) -> WriteConnection {
            WriteConnection::open_with_password(&self.config, self.password.clone())
                .await
                .unwrap()
        }

        async fn run(&self, sql: &[&str], limit: Duration) -> Result<Vec<u64>, WriteFailure> {
            let batch: Vec<BatchStatement> = sql
                .iter()
                .map(|sql| BatchStatement {
                    sql,
                    is_preparable: true,
                })
                .collect();
            let results = self
                .connect()
                .await
                .run_batch(&batch, true, 10, limit)
                .await?;
            Ok(results.iter().map(|result| result.rows_affected).collect())
        }

        async fn count(&self, table: &str) -> usize {
            let mut connection = self.connect().await.connection;
            let rows = connection
                .run_script(&format!("SELECT * FROM {table}"), 10)
                .await
                .unwrap();
            rows.total_rows
        }

        async fn set_up(&self, statement: &str) {
            let mut connection = self.connect().await.connection;
            connection.run_script(statement, 1).await.unwrap();
        }
    }

    async fn applies_all_or_nothing(database: &Database, table: &str) {
        database
            .set_up(&format!("DROP TABLE IF EXISTS {table}"))
            .await;
        database
            .set_up(&format!("CREATE TABLE {table} (n INT PRIMARY KEY)"))
            .await;
        let insert = format!("INSERT INTO {table} VALUES (1), (2)");
        let update = format!("UPDATE {table} SET n = 3 WHERE n = 2");
        assert_eq!(
            database.run(&[&insert, &update], LIMIT).await.unwrap(),
            [2, 1]
        );

        let more = format!("INSERT INTO {table} VALUES (4)");
        let failure = database.run(&[&more, &insert], LIMIT).await.unwrap_err();
        assert!(
            matches!(
                failure,
                WriteFailure::NotApplied {
                    statement: Some(1),
                    ..
                }
            ),
            "{failure:?}"
        );
        assert_eq!(database.count(table).await, 2);

        let short = Duration::from_secs(1);
        let failure = database
            .run(&[&more, database.endless_statement], short)
            .await
            .unwrap_err();
        assert!(
            matches!(&failure, WriteFailure::NotApplied { message, .. } if message.contains("1 s")),
            "{failure:?}"
        );
        assert_eq!(database.count(table).await, 2);
        database.set_up(&format!("DROP TABLE {table}")).await;
    }

    #[tokio::test]
    async fn sqlite_applies_all_or_nothing() {
        let directory = std::env::temp_dir().join(format!("graft-batch-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let database = Database {
            config: ConnectionConfig::Sqlite {
                path: directory.join("t.db").to_string_lossy().into_owned(),
            },
            password: None,
            endless_statement: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n FROM r) \
                                SELECT max(n) FROM r",
        };
        applies_all_or_nothing(&database, "graft_batch").await;

        let always_true = r#"SELECT 1 WHERE "1""#;
        let failure = database.run(&[always_true], LIMIT).await.unwrap_err();
        assert!(format!("{failure:?}").contains("no such column"));
        std::fs::remove_dir_all(directory).ok();
    }

    #[tokio::test]
    async fn postgres_applies_all_or_nothing() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let database = Database {
            config: ConnectionConfig::Postgres(server),
            password: Some(password),
            endless_statement: "SELECT pg_sleep(600)",
        };
        applies_all_or_nothing(&database, "graft_batch").await;

        let two_in_one = "INSERT INTO nowhere VALUES (1); DELETE FROM nowhere";
        let failure = database.run(&[two_in_one], LIMIT).await.unwrap_err();
        assert!(format!("{failure:?}").contains("multiple commands"));
        assert!(failed_commit_is_not_applied(&database).await);

        database
            .set_up(
                "DROP TABLE IF EXISTS graft_purged CASCADE; CREATE TABLE graft_purged (id INT); \
                 CREATE FUNCTION graft_purge(graft_purged) RETURNS int LANGUAGE sql AS 'SELECT 1'",
            )
            .await;
        let surroundings = database.connect().await.surroundings().await.unwrap();
        database.set_up("DROP TABLE graft_purged CASCADE").await;
        let is_routine = |name: &str| surroundings.routines.iter().any(|known| known == name);
        for acting in [
            "graft_purge",
            "pg_terminate_backend",
            "lo_export",
            "setval",
            "pg_reload_conf",
        ] {
            assert!(is_routine(acting), "{acting}");
        }
        for harmless in ["nextval", "gen_random_uuid", "random", "lower", "now"] {
            assert!(!is_routine(harmless), "{harmless}");
        }
        assert!(surroundings
            .row_routines
            .contains(&"graft_purge".to_string()));

        knows_the_uuid_generators(&database).await;

        let after_a_change = ["SET standard_conforming_strings = off", r"SELECT '\'"];
        database.run(&after_a_change, LIMIT).await.unwrap();
    }

    async fn knows_the_uuid_generators(database: &Database) {
        database
            .set_up(
                "CREATE EXTENSION IF NOT EXISTS \"uuid-ossp\"; \
                 CREATE FUNCTION uuid_generate_v1(int) RETURNS int LANGUAGE sql AS 'SELECT 1'",
            )
            .await;
        let surroundings = database.connect().await.surroundings().await.unwrap();
        database
            .set_up("DROP FUNCTION uuid_generate_v1(int); DROP EXTENSION \"uuid-ossp\"")
            .await;
        let is_routine = |name: &str| surroundings.routines.iter().any(|known| known == name);
        assert!(!is_routine("uuid_generate_v4"));
        assert!(is_routine("uuid_generate_v1"), "not the extension's own");
    }

    /// A deferred constraint only fails at `COMMIT`.
    async fn failed_commit_is_not_applied(database: &Database) -> bool {
        database
            .set_up(
                "DROP TABLE IF EXISTS graft_deferred; CREATE TABLE graft_deferred \
                 (n INT PRIMARY KEY, m INT REFERENCES graft_deferred DEFERRABLE INITIALLY DEFERRED)",
            )
            .await;
        let failure = database
            .run(&["INSERT INTO graft_deferred VALUES (1, 2)"], LIMIT)
            .await;
        let is_empty = database.count("graft_deferred").await == 0;
        database.set_up("DROP TABLE graft_deferred").await;
        is_empty && matches!(failure, Err(WriteFailure::NotApplied { .. }))
    }

    #[tokio::test]
    async fn mysql_applies_all_or_nothing() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_MYSQL") else {
            return;
        };
        let database = Database {
            config: ConnectionConfig::Mysql(server),
            password: Some(password),
            endless_statement: "SELECT SLEEP(600)",
        };
        applies_all_or_nothing(&database, "graft_batch").await;

        database
            .set_up("DROP TABLE IF EXISTS graft_no_rollback")
            .await;
        database
            .set_up("CREATE TABLE graft_no_rollback (n INT) ENGINE = MyISAM")
            .await;
        let surroundings = database.connect().await.surroundings().await.unwrap();
        assert!(surroundings
            .tables_without_rollback
            .contains(&"graft_no_rollback".to_string()));
        database.set_up("DROP TABLE graft_no_rollback").await;

        let after_a_change = [
            "SET SESSION sql_mode = 'ANSI,NO_BACKSLASH_ESCAPES'",
            r#"SELECT "\"""#,
        ];
        database.run(&after_a_change, LIMIT).await.unwrap();
    }

    #[test]
    fn keeps_only_the_modes_that_do_not_change_how_sql_reads() {
        let ansi =
            "REAL_AS_FLOAT,PIPES_AS_CONCAT,ANSI_QUOTES,IGNORE_SPACE,ANSI,STRICT_TRANS_TABLES";
        assert_eq!(
            without_lexical_modes(ansi),
            "REAL_AS_FLOAT,PIPES_AS_CONCAT,IGNORE_SPACE,STRICT_TRANS_TABLES"
        );
        assert_eq!(without_lexical_modes("NO_BACKSLASH_ESCAPES"), "");
    }
}
