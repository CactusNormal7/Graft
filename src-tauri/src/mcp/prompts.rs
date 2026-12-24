//! MCP prompts: ready-made requests a user picks in Claude, each carrying the
//! context it needs (the schema, a plan) so Claude starts from the real
//! database rather than guesses.

use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{GetPromptResult, PromptMessage, Role};
use rmcp::schemars::JsonSchema;
use rmcp::{prompt, prompt_router, ErrorData};
use serde::Deserialize;

use super::{
    project::ProjectDatabase, refuse_missing_sqlite_file, sql_text, GraftServer, MAX_QUERY_ROWS,
};
use crate::db::{self, DatabaseSchema};

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub struct MigrationPromptArgs {
    /// Project name or path, as list_projects gives it.
    pub project: String,
    /// What the migration must achieve.
    pub goal: String,
    /// Database name; the main database when left out.
    pub database: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub struct PlanPromptArgs {
    /// Project name or path, as list_projects gives it.
    pub project: String,
    /// The query whose plan to explain.
    pub sql: String,
    /// Database name; the main database when left out.
    pub database: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
pub struct SchemaPromptArgs {
    /// Project name or path, as list_projects gives it.
    pub project: String,
    /// Database name; the main database when left out.
    pub database: Option<String>,
}

#[prompt_router(vis = "pub(super)")]
impl GraftServer {
    #[prompt(
        name = "write_migration",
        description = "Write a migration for a database of a Graft project."
    )]
    async fn write_migration(
        &self,
        Parameters(args): Parameters<MigrationPromptArgs>,
    ) -> Result<GetPromptResult, ErrorData> {
        let (database, schema) = self
            .schema_of(&args.project, args.database.as_deref())
            .await?;
        Ok(user_prompt(format!(
            "Write a migration for the {} database \"{}\" so that: {}\n\nCurrent schema:\n{}\n\
             Use its dialect, keep it safe to run twice where possible, and add the statements that \
             undo it as a comment. Save it with create_block (block_type \"migration\", database \
             \"{}\") rather than running it: the user reviews and runs it in Graft.",
            engine_name(&database),
            database.name,
            args.goal,
            summarize_schema(&schema),
            database.name
        )))
    }

    #[prompt(
        name = "explain_plan",
        description = "Explain a query's execution plan and suggest improvements."
    )]
    async fn explain_plan(
        &self,
        Parameters(args): Parameters<PlanPromptArgs>,
    ) -> Result<GetPromptResult, ErrorData> {
        let invalid = |message: String| ErrorData::invalid_params(message, None);
        let project = self.find_project(&args.project).map_err(invalid)?;
        let database = project
            .database(args.database.as_deref())
            .map_err(invalid)?;
        refuse_missing_sqlite_file(&database.connection).map_err(invalid)?;
        let explain = sql_text::explain_statement(&database.connection, &args.sql);
        let plan = db::run_read_only(&database.connection, &explain, MAX_QUERY_ROWS)
            .await
            .map_err(invalid)?;
        let plan_text: Vec<String> = plan
            .rows
            .iter()
            .map(|row| row.iter().map(cell_text).collect::<Vec<_>>().join(" | "))
            .collect();
        Ok(user_prompt(format!(
            "Explain this {} execution plan step by step for a DBA, point out the costly operations \
             and suggest indexes or rewrites.\n\nQuery:\n{}\n\nPlan ({}):\n{}",
            engine_name(database),
            args.sql,
            plan.columns.join(" | "),
            plan_text.join("\n")
        )))
    }

    #[prompt(
        name = "document_schema",
        description = "Write documentation for a database of a Graft project."
    )]
    async fn document_schema(
        &self,
        Parameters(args): Parameters<SchemaPromptArgs>,
    ) -> Result<GetPromptResult, ErrorData> {
        let (database, schema) = self
            .schema_of(&args.project, args.database.as_deref())
            .await?;
        Ok(user_prompt(format!(
            "Document the {} database \"{}\": the purpose of each table, its columns, the relations \
             (foreign keys) and notable constraints or indexes. Write Markdown.\n\n{}",
            engine_name(&database),
            database.name,
            summarize_schema(&schema)
        )))
    }
}

impl GraftServer {
    async fn schema_of(
        &self,
        project: &str,
        database: Option<&str>,
    ) -> Result<(ProjectDatabase, DatabaseSchema), ErrorData> {
        let invalid = |message: String| ErrorData::invalid_params(message, None);
        let project = self.find_project(project).map_err(invalid)?;
        let database = project.database(database).map_err(invalid)?;
        refuse_missing_sqlite_file(&database.connection).map_err(invalid)?;
        let schema = db::introspect_schema(database.connection.clone())
            .await
            .map_err(invalid)?;
        Ok((database.clone(), schema))
    }
}

fn user_prompt(text: String) -> GetPromptResult {
    GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
}

fn engine_name(database: &ProjectDatabase) -> &'static str {
    super::engine_name(&database.connection)
}

fn cell_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// One line per table or view: `name (column type [pk], …) → foreign keys`.
fn summarize_schema(schema: &DatabaseSchema) -> String {
    schema
        .tables
        .iter()
        .map(|table| {
            let columns: Vec<String> = table
                .columns
                .iter()
                .map(|column| {
                    let key = if column.pk { " pk" } else { "" };
                    format!("{} {}{key}", column.name, column.data_type)
                        .trim_end()
                        .to_string()
                })
                .collect();
            let references: Vec<String> = table
                .foreign_keys
                .iter()
                .map(|key| format!("{} → {}", key.column, key.to_table))
                .collect();
            let kind = if table.kind == "view" { "view " } else { "" };
            let links = if references.is_empty() {
                String::new()
            } else {
                format!("; references {}", references.join(", "))
            };
            format!("- {kind}{} ({}){links}", table.name, columns.join(", "))
        })
        .collect::<Vec<_>>()
        .join("\n")
}
