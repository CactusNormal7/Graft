//! `execute_write`: the one tool that changes a database. A call goes through,
//! in order: the project's switch and the production marks (`claude_access`),
//! what the SQL is (`write_guard`), what only the database knows, the
//! confirmation of risky statements, then the trace, the batch, and the
//! trace's outcome. Nothing runs without a trace saved first.

use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use super::confirmations::WriteRequest;
use super::inserts::Dialect;
use super::project::{Project, ProjectDatabase};
use super::write_guard::{review, StatementKind, WriteStatement};
use super::write_trace::{
    add_trace, complete_trace, ClaudeRun, RunOutcome, TraceTarget, TracedStatement,
};
use super::{
    describe_location, refuse_missing_sqlite_file, to_json, ExecuteWriteArgs, GraftServer,
    MAX_QUERY_ROWS,
};
use crate::claude_access;
use crate::db::{BatchStatement, QueryResult, WriteConnection, WriteFailure, WriteSurroundings};

/// Below the 60 s after which most MCP clients give up on a call.
const TIME_LIMIT: Duration = Duration::from_secs(40);

/// A statement that ran, as Claude reads it.
#[derive(Serialize)]
struct StatementReport<'a> {
    statement: &'a str,
    /// Absent when the engine counts none (a change of structure).
    #[serde(skip_serializing_if = "Option::is_none")]
    rows_affected: Option<u64>,
    /// The rows it returned (`RETURNING`), at most `MAX_QUERY_ROWS`.
    #[serde(skip_serializing_if = "Option::is_none")]
    returned: Option<Value>,
}

impl GraftServer {
    pub(super) async fn run_write(&self, args: ExecuteWriteArgs) -> Result<String, String> {
        // One write at a time: the next one sees what this one leaves, switch included.
        let _turn = self.write_turn.lock().await;
        let project = self.find_project(&args.project)?;
        let database = project.database(args.database.as_deref())?;
        self.check_access(&project, database)?;
        refuse_missing_sqlite_file(&database.connection)?;
        let mut statements = review(&args.sql, Dialect::of(&database.connection))
            .map_err(|reason| format!("Refused: {reason} Nothing was run."))?;

        let trace = TraceTarget {
            sql: args.sql.clone(),
            page: args.page.clone(),
            database_id: database.id.clone(),
        };
        let mut connection = match WriteConnection::open(&database.connection).await {
            Ok(connection) => connection,
            Err(error) => {
                return self
                    .report_unreachable(&project, database, &trace, &statements, error)
                    .await
            }
        };
        let surroundings = connection.surroundings().await?;
        judge_with_surroundings(&mut statements, &surroundings)
            .map_err(|reason| format!("Refused: {reason} Nothing was run."))?;
        self.require_confirmation(&project, database, &args, &statements)?;
        // Connecting may have taken a while: the user may have turned it off since.
        self.check_access(&project, database)?;

        let mut run = starting_run(&args.sql, database, &statements);
        let placed = self
            .edit_project(&project.path, |file| add_trace(file, &trace, &run))
            .await
            .map_err(|error| {
                format!("Refused: the block recording this write could not be saved ({error}). Nothing was run.")
            })?;

        let started = Instant::now();
        let is_in_transaction = !commits_on_its_own(database, &statements);
        let batch: Vec<BatchStatement> = statements.iter().map(batch_statement(database)).collect();
        let outcome = connection
            .run_batch(&batch, is_in_transaction, MAX_QUERY_ROWS, TIME_LIMIT)
            .await;
        run.elapsed_ms = u64::try_from(started.elapsed().as_millis()).ok();
        record_outcome(&mut run, &statements, &outcome);

        let recorded = self
            .edit_project(&project.path, |file| {
                complete_trace(file, &placed.id, &trace, &run)
            })
            .await;
        let location = format!("block {} on page \"{}\"", placed.id, placed.page);
        let trace_note = match recorded {
            Ok(()) => format!("Recorded in {location}."),
            Err(error) => format!(
                "WARNING: the outcome could not be saved in {location} ({error}), which still says \
                 it is running: tell the user."
            ),
        };
        answer(&statements, outcome, &trace_note)
    }

    fn check_access(&self, project: &Project, database: &ProjectDatabase) -> Result<(), String> {
        let file = self
            .access_file
            .as_deref()
            .ok_or("Refused: there is no user data directory to keep the user's permission in.")?;
        claude_access::check_write(file, &project.path, &database.name, &database.connection)
    }

    /// Risky statements only go through with the token of a first, refused call.
    fn require_confirmation(
        &self,
        project: &Project,
        database: &ProjectDatabase,
        args: &ExecuteWriteArgs,
        statements: &[WriteStatement],
    ) -> Result<(), String> {
        let concerns: Vec<&str> = statements
            .iter()
            .flat_map(|statement| &statement.concerns)
            .map(String::as_str)
            .collect();
        let request = WriteRequest {
            project: std::fs::canonicalize(&project.path).map_err(|error| error.to_string())?,
            database_id: database.id.clone(),
            connection: database.connection.clone(),
            sql: args.sql.clone(),
        };
        let mut confirmations = self
            .confirmations
            .lock()
            .map_err(|_| "Refused: the confirmations are out of order; restart graft-mcp.")?;
        // Some clients send an empty text for an argument left out.
        let token = args.confirmation_token.as_deref().map(str::trim);
        if let Some(token) = token.filter(|token| !token.is_empty()) {
            return confirmations.use_token(token, &request);
        }
        if concerns.is_empty() {
            return Ok(());
        }
        let token = confirmations.give_token(request)?;
        Err(format!(
            "Not run yet, a confirmation is needed on {}: {}. Nothing was changed. Show the user \
             this SQL and what it does; if they agree, call execute_write again with the exact same \
             arguments and confirmation_token \"{token}\" (it works once).",
            database.name,
            concerns.join("; ")
        ))
    }

    /// The database never answered: the attempt is recorded all the same.
    async fn report_unreachable(
        &self,
        project: &Project,
        database: &ProjectDatabase,
        trace: &TraceTarget,
        statements: &[WriteStatement],
        error: String,
    ) -> Result<String, String> {
        let run = ClaudeRun {
            outcome: RunOutcome::Failed,
            error: Some(error.clone()),
            ..starting_run(&trace.sql, database, statements)
        };
        let note = match self
            .edit_project(&project.path, |file| add_trace(file, trace, &run))
            .await
        {
            Ok(placed) => format!("Recorded in block {}.", placed.id),
            Err(error) => format!("The attempt could not be recorded: {error}."),
        };
        Err(format!(
            "Nothing was run: could not connect to {}: {error}. {note}",
            database.name
        ))
    }
}

/// What the text of the statements could not tell: names of other databases,
/// functions that may change data, tables that can't be rolled back.
fn judge_with_surroundings(
    statements: &mut [WriteStatement],
    surroundings: &WriteSurroundings,
) -> Result<(), String> {
    for statement in statements {
        if let Some(other) = statement.find_qualifier(&surroundings.other_databases) {
            return Err(format!(
                "{} names {other}, another database of the server: only the project's own may be \
                 changed (if {other} is an alias, rename it).",
                statement.label
            ));
        }
        if let Some(table) = statement.find_changed_table(&surroundings.tables_without_rollback) {
            return Err(format!(
                "the storage engine of {table} can't roll back, so a failure would leave half of \
                 the change."
            ));
        }
        let called = statement
            .find_called(&surroundings.routines)
            .or_else(|| statement.find_attribute(&surroundings.row_routines));
        if let Some(routine) = called {
            statement.concerns.push(format!(
                "{} calls {routine}, a function that may change anything",
                statement.label
            ));
        }
    }
    Ok(())
}

/// MySQL and MariaDB commit a change of structure by themselves; `review`
/// made sure it is alone.
fn commits_on_its_own(database: &ProjectDatabase, statements: &[WriteStatement]) -> bool {
    Dialect::of(&database.connection) == Dialect::Mysql
        && statements
            .iter()
            .any(|statement| statement.kind == StatementKind::Structure)
}

fn batch_statement(
    database: &ProjectDatabase,
) -> impl Fn(&WriteStatement) -> BatchStatement<'_> + use<> {
    // MySQL can't prepare every change of structure (CREATE TRIGGER…).
    let prepares_structure = Dialect::of(&database.connection) != Dialect::Mysql;
    move |statement| BatchStatement {
        sql: &statement.sql,
        is_preparable: prepares_structure || statement.kind != StatementKind::Structure,
    }
}

fn starting_run(sql: &str, database: &ProjectDatabase, statements: &[WriteStatement]) -> ClaudeRun {
    let traced = statements
        .iter()
        .map(|statement| TracedStatement {
            label: statement.label.clone(),
            rows_affected: None,
        })
        .collect();
    let location = format!(
        "{} ({})",
        database.name,
        describe_location(&database.connection)
    );
    ClaudeRun::starting(sql, location, traced)
}

fn record_outcome(
    run: &mut ClaudeRun,
    statements: &[WriteStatement],
    outcome: &Result<Vec<QueryResult>, WriteFailure>,
) {
    match outcome {
        Ok(results) => {
            run.outcome = RunOutcome::Applied;
            let counts = statements
                .iter()
                .zip(results)
                .map(|(statement, result)| rows_affected(statement, result));
            for (traced, count) in run.statements.iter_mut().zip(counts) {
                traced.rows_affected = count;
            }
        }
        Err(WriteFailure::NotApplied { statement, message }) => {
            run.outcome = RunOutcome::Failed;
            run.error = Some(failure_text(statements, *statement, message));
        }
        Err(WriteFailure::Unknown { message }) => {
            run.outcome = RunOutcome::Unknown;
            run.error = Some(message.clone());
        }
    }
}

/// Only what changes rows has a count: SQLite repeats the previous
/// statement's for anything else. With `RETURNING`, one row comes back for
/// each row changed, and `QueryResult` counts no other.
fn rows_affected(statement: &WriteStatement, result: &QueryResult) -> Option<u64> {
    if statement.kind != StatementKind::Rows {
        return None;
    }
    if result.columns.is_empty() {
        return Some(result.rows_affected);
    }
    u64::try_from(result.total_rows).ok()
}

fn failure_text(statements: &[WriteStatement], failed: Option<usize>, message: &str) -> String {
    match failed.and_then(|index| Some((index, statements.get(index)?))) {
        Some((index, statement)) if statements.len() > 1 => format!(
            "Statement {} of {} ({}) failed: {message}",
            index + 1,
            statements.len(),
            statement.label
        ),
        _ => message.to_string(),
    }
}

fn answer(
    statements: &[WriteStatement],
    outcome: Result<Vec<QueryResult>, WriteFailure>,
    trace_note: &str,
) -> Result<String, String> {
    match outcome {
        Ok(results) => {
            let reports: Vec<StatementReport> = statements
                .iter()
                .zip(&results)
                .map(|(statement, result)| StatementReport {
                    statement: &statement.label,
                    rows_affected: rows_affected(statement, result),
                    returned: returned_rows(result),
                })
                .collect();
            let total: u64 = reports
                .iter()
                .filter_map(|report| report.rows_affected)
                .sum();
            to_json(&json!({
                "outcome": "applied",
                "rows_affected": total,
                "statements": reports,
                "trace": trace_note,
            }))
        }
        Err(WriteFailure::NotApplied { statement, message }) => Err(format!(
            "{}\nNothing was applied. {trace_note}",
            failure_text(statements, statement, &message)
        )),
        Err(WriteFailure::Unknown { message }) => Err(format!(
            "OUTCOME UNKNOWN: {message}. The connection was lost while the change was becoming \
             final: it may or may not be in the database. Check with run_query before anything \
             else, and do not simply run it again. {trace_note}"
        )),
    }
}

fn returned_rows(result: &QueryResult) -> Option<Value> {
    (!result.columns.is_empty()).then(|| {
        json!({
            "columns": result.columns,
            "rows": result.rows,
            "total_rows": result.total_rows,
        })
    })
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use super::*;
    use crate::mcp::ProjectScope;

    /// A project on a SQLite file, and a server that lets Claude change it.
    struct Scratch {
        directory: PathBuf,
        project: PathBuf,
        server: GraftServer,
    }

    impl Scratch {
        async fn new(name: &str) -> Self {
            let directory =
                std::env::temp_dir().join(format!("graft-write-{}-{name}", std::process::id()));
            std::fs::create_dir_all(&directory).unwrap();
            let directory = std::fs::canonicalize(directory).unwrap();
            let database = json!({ "engine": "sqlite", "path": directory.join("shop.db") });
            std::fs::write(directory.join("shop.db"), "").unwrap();
            let project = directory.join("shop.graft");
            let file = json!({
                "name": "shop",
                "connection": database,
                "pages": [{ "id": "p1", "name": "Page 1", "nodes": [], "edges": [] }],
            });
            std::fs::write(&project, file.to_string()).unwrap();

            let access_file = directory.join("claude-access.json");
            let mut projects = serde_json::Map::new();
            projects.insert(
                project.display().to_string(),
                json!({ "databases": [database] }),
            );
            let access = json!({ "productionServers": [], "projects": projects });
            std::fs::write(&access_file, access.to_string()).unwrap();
            let scratch = Self {
                server: server_for(&project, access_file),
                directory,
                project,
            };
            scratch
                .write("CREATE TABLE items (id INTEGER PRIMARY KEY)", None)
                .await
                .unwrap();
            scratch
        }

        async fn write(&self, sql: &str, token: Option<String>) -> Result<String, String> {
            self.server
                .run_write(ExecuteWriteArgs {
                    project: "shop".into(),
                    sql: sql.into(),
                    database: None,
                    page: None,
                    confirmation_token: token,
                })
                .await
        }

        fn outcomes(&self) -> Vec<String> {
            outcomes(&self.project)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.directory).ok();
        }
    }

    fn server_for(project: &Path, access_file: PathBuf) -> GraftServer {
        let mut server = GraftServer::new(ProjectScope::Given(vec![project.into()]));
        server.access_file = Some(access_file);
        server
    }

    fn outcomes(project: &Path) -> Vec<String> {
        let file: Value = serde_json::from_str(&std::fs::read_to_string(project).unwrap()).unwrap();
        file["pages"][0]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|node| {
                node["data"]["claudeRun"]["outcome"]
                    .as_str()
                    .unwrap()
                    .into()
            })
            .collect()
    }

    #[tokio::test]
    async fn every_attempt_leaves_one_completed_block() {
        let scratch = Scratch::new("trace").await;
        let answer = scratch.write("INSERT INTO items VALUES (1), (2)", None);
        assert!(answer.await.unwrap().contains("\"rows_affected\":2"));
        let failure = scratch
            .write(
                "INSERT INTO items VALUES (3); INSERT INTO items VALUES (1)",
                None,
            )
            .await
            .unwrap_err();
        assert!(failure.contains("Nothing was applied"), "{failure}");
        assert_eq!(scratch.outcomes(), ["applied", "applied", "failed"]);
    }

    #[tokio::test]
    async fn counts_the_rows_changed_when_they_are_returned() {
        let scratch = Scratch::new("returning").await;
        for (sql, changed) in [
            ("INSERT INTO items VALUES (1), (2), (3) RETURNING id", 3),
            ("UPDATE items SET id = id + 10 WHERE id > 1 RETURNING id", 2),
            ("DELETE FROM items WHERE id = 1 RETURNING id", 1),
        ] {
            let answer = scratch.write(sql, None).await.unwrap();
            let expected = format!("\"rows_affected\":{changed}");
            assert!(answer.contains(&expected), "{answer}");
        }
    }

    /// The project disappears while the statement runs.
    #[tokio::test(flavor = "multi_thread")]
    async fn says_when_the_outcome_could_not_be_saved() {
        let scratch = Arc::new(Scratch::new("lost-trace").await);
        let write = tokio::spawn({
            let scratch = Arc::clone(&scratch);
            async move {
                let long_insert = "INSERT INTO items WITH RECURSIVE r(n) AS (SELECT 1 \
                                   UNION ALL SELECT n + 1 FROM r WHERE n < 2000000) SELECT n FROM r";
                scratch.write(long_insert, None).await
            }
        });
        while scratch.outcomes().last().unwrap() != "running" {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        std::fs::remove_file(&scratch.project).unwrap();
        let answer = write.await.unwrap().unwrap();
        assert!(
            answer.contains("WARNING: the outcome could not be saved"),
            "{answer}"
        );
    }

    #[tokio::test]
    async fn a_risky_statement_waits_for_its_token() {
        let scratch = Scratch::new("token").await;
        scratch
            .write("INSERT INTO items VALUES (1)", None)
            .await
            .unwrap();
        let blank = Some(String::new());
        let refusal = scratch.write("DELETE FROM items", blank).await.unwrap_err();
        assert_eq!(scratch.outcomes().len(), 2);
        let token = refusal
            .split("confirmation_token \"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .map(String::from);
        let answer = scratch.write("DELETE FROM items", token.clone()).await;
        assert!(answer.unwrap().contains("\"rows_affected\":1"));
        assert!(scratch.write("DELETE FROM items", token).await.is_err());
    }

    /// Nothing may run without its record: here the project's page is gone
    /// when the block is to be added.
    #[tokio::test]
    async fn nothing_runs_when_the_block_cannot_be_saved() {
        let scratch = Scratch::new("no-trace").await;
        let args = ExecuteWriteArgs {
            project: "shop".into(),
            sql: "INSERT INTO items VALUES (1)".into(),
            database: None,
            page: Some("No such page".into()),
            confirmation_token: None,
        };
        let refusal = scratch.server.run_write(args).await.unwrap_err();
        assert!(refusal.contains("Nothing was run"), "{refusal}");
        // Would fail on a duplicate key had the first call run.
        scratch
            .write("INSERT INTO items VALUES (1)", None)
            .await
            .unwrap();
    }

    /// Through two servers, as when two conversations each start `graft-mcp`.
    #[tokio::test(flavor = "multi_thread")]
    async fn writes_sent_together_all_keep_their_block() {
        const WRITES: usize = 40;
        let scratch = Scratch::new("together").await;
        let access_file = scratch.directory.join("claude-access.json");
        let other = server_for(&scratch.project, access_file);
        let writes: Vec<_> = (0..WRITES)
            .map(|id| {
                let server = if id % 2 == 0 { &scratch.server } else { &other };
                let server = server.clone();
                let args = ExecuteWriteArgs {
                    project: "shop".into(),
                    sql: format!("INSERT INTO items VALUES ({id})"),
                    database: None,
                    page: None,
                    confirmation_token: None,
                };
                tokio::spawn(async move { server.run_write(args).await })
            })
            .collect();
        for write in writes {
            write.await.unwrap().unwrap();
        }
        assert_eq!(scratch.outcomes(), vec!["applied"; WRITES + 1]);
    }
}
