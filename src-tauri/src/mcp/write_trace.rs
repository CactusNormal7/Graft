//! The block that records a batch Claude ran on a database: its SQL, and in
//! `claudeRun` what came of it (`src/domain/claudeRun.ts` reads it). It is
//! saved before the batch runs, as `running`, then completed: a crash in
//! between leaves a block that says the outcome was never recorded.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use super::blocks::{create_block, find_block_data, NewBlock, PlacedBlock, CLAUDE_RUN_FIELD};

const BLOCK_TYPE: &str = "script";
/// Statement labels shown in the title.
const MAX_TITLE_LABELS: usize = 3;

const FNV_OFFSET_BASIS: u32 = 0x811c_9dc5;
const FNV_PRIME: u32 = 0x0100_0193;

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum RunOutcome {
    Running,
    Applied,
    Failed,
    Unknown,
}

/// One statement of the batch, without the rows it returned: the project
/// file is meant to be shared.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TracedStatement {
    pub label: String,
    /// Absent for a statement that changes no rows by itself, or did not run.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows_affected: Option<u64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeRun {
    pub outcome: RunOutcome,
    /// Unix time in milliseconds.
    pub started_at: u64,
    /// Name and location of the database it ran on.
    pub database: String,
    /// Fingerprint of the SQL that ran, to notice later edits.
    pub sql_fingerprint: String,
    pub statements: Vec<TracedStatement>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ClaudeRun {
    pub fn starting(sql: &str, database: String, statements: Vec<TracedStatement>) -> Self {
        Self {
            outcome: RunOutcome::Running,
            started_at: unix_milliseconds(),
            database,
            sql_fingerprint: fingerprint_sql(sql),
            statements,
            elapsed_ms: None,
            error: None,
        }
    }
}

/// Where a trace goes.
pub struct TraceTarget {
    pub sql: String,
    pub page: Option<String>,
    pub database_id: Option<String>,
}

/// Add the trace of a batch below the other blocks of its page.
pub fn add_trace(
    file: &mut Value,
    target: &TraceTarget,
    run: &ClaudeRun,
) -> Result<PlacedBlock, String> {
    let placed = create_block(
        file,
        NewBlock {
            sql: target.sql.clone(),
            title: Some(title_of(&run.statements)),
            block_type: Some(BLOCK_TYPE.into()),
            page: target.page.clone(),
            database_id: target.database_id.clone(),
        },
    )?;
    write_run(file, &placed.id, run)?;
    Ok(placed)
}

/// Complete the trace `block_id`; one deleted meanwhile is added again.
pub fn complete_trace(
    file: &mut Value,
    block_id: &str,
    target: &TraceTarget,
    run: &ClaudeRun,
) -> Result<(), String> {
    if write_run(file, block_id, run).is_ok() {
        return Ok(());
    }
    add_trace(file, target, run).map(|_| ())
}

fn write_run(file: &mut Value, block_id: &str, run: &ClaudeRun) -> Result<(), String> {
    let run = serde_json::to_value(run).map_err(|error| error.to_string())?;
    find_block_data(file, block_id)?.insert(CLAUDE_RUN_FIELD.into(), run);
    Ok(())
}

fn title_of(statements: &[TracedStatement]) -> String {
    let mut labels: Vec<&str> = Vec::new();
    for statement in statements {
        if !labels.contains(&statement.label.as_str()) {
            labels.push(&statement.label);
        }
    }
    let ellipsis = if labels.len() > MAX_TITLE_LABELS {
        "…"
    } else {
        ""
    };
    labels.truncate(MAX_TITLE_LABELS);
    format!("Claude: {}{ellipsis}", labels.join(", "))
}

fn unix_milliseconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}

/// The app's own fingerprint (`fingerprintSql` in `src/domain/migrationStatus.ts`).
fn fingerprint_sql(sql: &str) -> String {
    let words: Vec<&str> = sql
        .split(is_javascript_space)
        .filter(|word| !word.is_empty())
        .collect();
    let hash = words
        .join(" ")
        .encode_utf16()
        .fold(FNV_OFFSET_BASIS, |hash, unit| {
            (hash ^ u32::from(unit)).wrapping_mul(FNV_PRIME)
        });
    format!("{hash:x}")
}

/// What `\s` matches in the app.
fn is_javascript_space(character: char) -> bool {
    character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}')
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn target() -> TraceTarget {
        TraceTarget {
            sql: "UPDATE t SET a = 1 WHERE id = 1".into(),
            page: None,
            database_id: None,
        }
    }

    fn run(outcome: RunOutcome) -> ClaudeRun {
        let statements = vec![TracedStatement {
            label: "UPDATE".into(),
            rows_affected: Some(1),
        }];
        ClaudeRun {
            outcome,
            ..ClaudeRun::starting(&target().sql, "Main".into(), statements)
        }
    }

    fn project() -> Value {
        json!({ "pages": [{ "id": "page-1", "name": "Page 1", "nodes": [] }] })
    }

    #[test]
    fn records_the_run_then_its_outcome_in_the_same_block() {
        let mut file = project();
        let placed = add_trace(&mut file, &target(), &run(RunOutcome::Running)).unwrap();
        let data = |file: &Value| file["pages"][0]["nodes"][0]["data"].clone();
        assert_eq!(data(&file)["title"], "Claude: UPDATE");
        assert_eq!(data(&file)["claudeRun"]["outcome"], "running");
        complete_trace(&mut file, &placed.id, &target(), &run(RunOutcome::Applied)).unwrap();
        assert_eq!(data(&file)["claudeRun"]["outcome"], "applied");
        assert_eq!(data(&file)["claudeRun"]["statements"][0]["rowsAffected"], 1);
        assert_eq!(file["pages"][0]["nodes"].as_array().unwrap().len(), 1);
        assert!(super::super::blocks::update_block(
            &mut file,
            &placed.id,
            super::super::blocks::BlockPatch::default()
        )
        .is_err());
    }

    #[test]
    fn adds_the_trace_again_when_its_block_was_deleted() {
        let mut file = project();
        complete_trace(&mut file, "gone", &target(), &run(RunOutcome::Failed)).unwrap();
        assert_eq!(
            file["pages"][0]["nodes"][0]["data"]["claudeRun"]["outcome"],
            "failed"
        );
    }

    #[test]
    fn fingerprints_sql_as_the_app_does() {
        // Same values as src/domain/claudeRun.test.ts.
        assert_eq!(
            fingerprint_sql("  SELECT\n 1 "),
            fingerprint_sql("SELECT 1")
        );
        assert_eq!(fingerprint_sql("SELECT 'é€😀'"), "fbcdfe1d");
    }
}
