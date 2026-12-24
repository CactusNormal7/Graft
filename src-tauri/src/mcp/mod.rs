//! `graft-mcp`: lets Claude (Desktop, Code) read Graft projects over the Model
//! Context Protocol, on stdio. It works without the app open, straight on the
//! `.graft` files it is given and their databases.
//!
//! Read-only by design: it lists projects, databases and blocks, reads the
//! schema, and runs queries that can't change anything (see
//! `db::run_read_only`). Only the projects named on its command line are
//! reachable, and passwords stay in the OS keychain, never in an answer.

mod project;

use std::path::PathBuf;

use rmcp::handler::server::{router::tool::ToolRouter, wrapper::Parameters};
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::schemars::JsonSchema;
use rmcp::{tool, tool_handler, tool_router, ServerHandler, ServiceExt};
use serde::{Deserialize, Serialize};

use crate::db::{self, ConnectionConfig};
use project::Project;

/// Rows a query answers with: enough to reason about, small enough for a context window.
const MAX_QUERY_ROWS: usize = 200;

const INSTRUCTIONS: &str = "Graft is a SQL editor on a canvas: a project holds SQL blocks \
(queries, migrations, scripts…) on pages, and one or more databases. Start with list_projects. \
Everything here is read-only: run_query refuses any statement that would change a database.";

#[derive(Clone)]
pub struct GraftServer {
    projects: Vec<PathBuf>,
    tool_router: ToolRouter<Self>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ProjectArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct DatabaseArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// Database name, as list_projects gives it; the main database when left out.
    database: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct BlockArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// Block id, as list_blocks gives it.
    block_id: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct QueryArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// One read-only SQL statement, in the database's dialect.
    sql: String,
    /// Database name, as list_projects gives it; the main database when left out.
    database: Option<String>,
}

#[derive(Serialize)]
struct ProjectSummary {
    name: String,
    path: String,
    databases: Vec<DatabaseSummary>,
    block_count: usize,
}

#[derive(Serialize)]
struct DatabaseSummary {
    name: String,
    engine: &'static str,
    /// Where it is, without any password.
    location: String,
}

/// A block in a listing: its SQL is left to read_block.
#[derive(Serialize)]
struct BlockSummary<'a> {
    id: &'a str,
    page: &'a str,
    title: &'a str,
    #[serde(rename = "type")]
    block_type: &'a str,
    database: &'a str,
    line_count: usize,
}

#[tool_router]
impl GraftServer {
    pub fn new(projects: Vec<PathBuf>) -> Self {
        Self {
            projects,
            tool_router: Self::tool_router(),
        }
    }

    #[tool(description = "List the Graft projects this server can read, with their databases.")]
    fn list_projects(&self) -> Result<String, String> {
        let summaries: Vec<ProjectSummary> = self
            .projects
            .iter()
            .map(|path| Project::load(path).map(|project| summarize(&project)))
            .collect::<Result<_, _>>()?;
        to_json(&summaries)
    }

    #[tool(
        description = "Read a database's structure: tables and views with their columns, keys, \
                       indexes and triggers, routines, enums and sequences."
    )]
    async fn get_schema(
        &self,
        Parameters(args): Parameters<DatabaseArgs>,
    ) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let database = project.database(args.database.as_deref())?;
        refuse_missing_sqlite_file(&database.connection)?;
        let schema = db::introspect_schema(database.connection.clone()).await?;
        to_json(&schema)
    }

    #[tool(
        description = "List a project's SQL blocks: id, page, title, type and the database each runs on."
    )]
    fn list_blocks(&self, Parameters(args): Parameters<ProjectArgs>) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let summaries: Vec<BlockSummary> = project
            .blocks
            .iter()
            .map(|block| BlockSummary {
                id: &block.id,
                page: &block.page,
                title: &block.title,
                block_type: &block.block_type,
                database: &block.database,
                line_count: block.sql.lines().count(),
            })
            .collect();
        to_json(&summaries)
    }

    #[tool(
        description = "Read one block's SQL. It may use {{name}} favorites, which the app expands \
                       before running, and :name parameters, which it binds."
    )]
    fn read_block(&self, Parameters(args): Parameters<BlockArgs>) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let block = project
            .blocks
            .iter()
            .find(|block| block.id == args.block_id)
            .ok_or_else(|| format!("No block {} in {}.", args.block_id, project.name))?;
        to_json(block)
    }

    #[tool(
        description = "Run one read-only SQL statement on a project's database and answer with \
                       its first 200 rows. Statements that would change the database are refused \
                       by the database itself."
    )]
    async fn run_query(&self, Parameters(args): Parameters<QueryArgs>) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let database = project.database(args.database.as_deref())?;
        refuse_missing_sqlite_file(&database.connection)?;
        let result = db::run_read_only(&database.connection, &args.sql, MAX_QUERY_ROWS).await?;
        to_json(&result)
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for GraftServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("graft", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}

impl GraftServer {
    /// The project named `wanted` (its name or its path), among those this server was given.
    fn find_project(&self, wanted: &str) -> Result<Project, String> {
        if let Some(path) = self
            .projects
            .iter()
            .find(|path| path.to_string_lossy() == wanted)
        {
            return Project::load(path);
        }
        let mut matches = Vec::new();
        for path in &self.projects {
            let project = Project::load(path)?;
            if project.name.eq_ignore_ascii_case(wanted) {
                matches.push(project);
            }
        }
        match matches.len() {
            1 => Ok(matches.remove(0)),
            0 => Err(format!("No project \"{wanted}\": see list_projects.")),
            _ => Err(format!(
                "Several projects are named \"{wanted}\": give its path."
            )),
        }
    }
}

fn summarize(project: &Project) -> ProjectSummary {
    ProjectSummary {
        name: project.name.clone(),
        path: project.path.to_string_lossy().into_owned(),
        databases: project
            .databases
            .iter()
            .map(|database| DatabaseSummary {
                name: database.name.clone(),
                engine: engine_name(&database.connection),
                location: describe_location(&database.connection),
            })
            .collect(),
        block_count: project.blocks.len(),
    }
}

fn engine_name(connection: &ConnectionConfig) -> &'static str {
    match connection {
        ConnectionConfig::Sqlite { .. } => "SQLite",
        ConnectionConfig::Postgres(_) => "PostgreSQL",
        ConnectionConfig::Mysql(_) => "MySQL",
    }
}

fn describe_location(connection: &ConnectionConfig) -> String {
    match connection {
        ConnectionConfig::Sqlite { path } => path.clone(),
        ConnectionConfig::Postgres(server) | ConnectionConfig::Mysql(server) => format!(
            "{}@{}:{}/{}",
            server.user, server.host, server.port, server.database
        ),
    }
}

/// Opening a missing SQLite file would create an empty database: never on Claude's behalf.
fn refuse_missing_sqlite_file(connection: &ConnectionConfig) -> Result<(), String> {
    match connection {
        ConnectionConfig::Sqlite { path } if !std::path::Path::new(path).exists() => {
            Err(format!("The database file {path} can't be found."))
        }
        _ => Ok(()),
    }
}

fn to_json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|error| error.to_string())
}

/// Serve the projects at `projects` on stdin/stdout until the client leaves.
pub async fn serve_stdio(projects: Vec<PathBuf>) -> Result<(), String> {
    let service = GraftServer::new(projects)
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|error| error.to_string())?;
    service.waiting().await.map_err(|error| error.to_string())?;
    Ok(())
}
