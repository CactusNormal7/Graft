//! `graft-mcp`: lets Claude (Desktop, Code) work in Graft projects over the
//! Model Context Protocol, on stdio. It works without the app open, straight
//! on the `.graft` files it is given (or the projects opened in Graft) and
//! their databases.
//!
//! Guardrails:
//! - every query, block run and plan goes through `db::run_read_only`, where
//!   the database itself refuses writes;
//! - `execute_write` alone changes a database, when the user allowed it for
//!   that project in Graft (`claude_access`), never on a server marked as
//!   production, and leaves a block that records it (see `execute_write.rs`);
//! - Claude may create and edit blocks, saved to the project file, but they
//!   are not run: the user reviews and runs them in the app;
//! - only the projects named on the command line are reachable, or, with no
//!   argument, the projects opened in Graft (`known_projects`): never a path
//!   the client sends;
//! - passwords stay in the OS keychain, never in an answer.

mod blocks;
mod confirmations;
mod execute_write;
mod inserts;
mod project;
mod prompts;
mod resources;
mod row_reach;
mod sql_lexer;
mod sql_text;
mod write_guard;
mod write_trace;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::claude_access;
use crate::file_lock;
use crate::known_projects::KnownProjects;

use rmcp::handler::server::router::{prompt::PromptRouter, tool::ToolRouter};
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    Implementation, ListResourceTemplatesResult, ListResourcesResult, PaginatedRequestParams,
    ReadResourceRequestParams, ReadResourceResponse, ReadResourceResult, Resource,
    ResourceContents, ResourceTemplate, ServerCapabilities, ServerConfig,
};
use rmcp::schemars::JsonSchema;
use rmcp::service::RequestContext;
use rmcp::{
    prompt_handler, tool, tool_handler, tool_router, ErrorData, RoleServer, ServerHandler,
    ServiceExt,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::{self, ConnectionConfig, QueryResult};
use blocks::{BlockPatch, NewBlock};
use confirmations::Confirmations;
use inserts::Dialect;
use project::{Project, ProjectDatabase};
use resources::ResourceTarget;

/// Rows a query answers with: enough to reason about, small enough for a context window.
const MAX_QUERY_ROWS: usize = 200;

const INSTRUCTIONS: &str = "Graft is a SQL editor on a canvas: a project holds SQL blocks \
(queries, migrations, scripts…) on pages, and one or more databases. Start with list_projects, \
then get_schema and list_blocks. run_query, run_block, explain_query and generate_inserts only \
read: the database refuses any statement that would change it. To propose a change (a migration, \
a fix), write it into a block with create_block or update_block: it is saved to the project and \
shown on the canvas, and the user reviews and runs it in Graft. execute_write runs a change \
itself, when the user asks for it: it only works on projects whose claude_can_write is true, \
which the user alone can turn on in Graft's project settings, and never on a server marked as \
production. Each run is recorded as a block on the canvas. When it asks for a confirmation, ask \
the user before you confirm.";

#[derive(Clone)]
pub struct GraftServer {
    projects: ProjectScope,
    /// Where the user's permissions are; None without a user data directory.
    access_file: Option<PathBuf>,
    confirmations: Arc<Mutex<Confirmations>>,
    /// Held by the write in progress.
    write_turn: Arc<tokio::sync::Mutex<()>>,
    /// Held while a project file is read, changed and written back.
    file_turn: Arc<tokio::sync::Mutex<()>>,
    tool_router: ToolRouter<Self>,
    prompt_router: PromptRouter<Self>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ListBlocksArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// Only the blocks of this page (its name); every page when left out.
    page: Option<String>,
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

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct CreateBlockArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// The block's SQL, in the dialect of its database. Saved, never run.
    sql: String,
    /// Shown in the block's header; say what it does.
    title: Option<String>,
    /// query (default), migration, procedure, trigger, view or script.
    block_type: Option<String>,
    /// Page name, as list_blocks gives it; the first page when left out.
    page: Option<String>,
    /// Database name, as list_projects gives it; the main database when left out.
    database: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct UpdateBlockArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// Block id, as list_blocks gives it.
    block_id: String,
    /// New SQL; its last result is cleared. Saved, never run.
    sql: Option<String>,
    title: Option<String>,
    /// query, migration, procedure, trigger, view or script.
    block_type: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct InsertsArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// A read-only query whose rows become INSERTs (or give block_id).
    sql: Option<String>,
    /// A block whose rows become INSERTs, run read-only on its database.
    block_id: Option<String>,
    /// Database name for sql; the main database when left out.
    database: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct ExecuteWriteArgs {
    /// Project name or path, as list_projects gives it.
    project: String,
    /// One or more statements separated by `;`, in the database's dialect, without BEGIN or
    /// COMMIT: they are applied together or not at all.
    sql: String,
    /// Database name, as list_projects gives it; the main database when left out.
    database: Option<String>,
    /// Page that receives the block recording this write; the first page when left out.
    page: Option<String>,
    /// Only for a call that was refused with a token: that token, once the user agreed.
    confirmation_token: Option<String>,
}

#[derive(Serialize)]
struct ProjectSummary {
    name: String,
    path: String,
    /// Whether the user lets execute_write change its databases.
    claude_can_write: bool,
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
    pub fn new(projects: ProjectScope) -> Self {
        Self {
            projects,
            access_file: claude_access::default_path(),
            confirmations: Arc::default(),
            write_turn: Arc::default(),
            file_turn: Arc::default(),
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }

    #[tool(description = "List the Graft projects this server can read, with their databases.")]
    fn list_projects(&self) -> Result<String, String> {
        let summaries: Vec<ProjectSummary> = self
            .projects
            .paths()?
            .iter()
            .map(|path| Project::load(path).map(|project| self.summarize(&project)))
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
    fn list_blocks(&self, Parameters(args): Parameters<ListBlocksArgs>) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let is_wanted_page = |page: &str| {
            args.page
                .as_deref()
                .is_none_or(|wanted| wanted.eq_ignore_ascii_case(page))
        };
        let summaries: Vec<BlockSummary> = project
            .blocks
            .iter()
            .filter(|block| is_wanted_page(&block.page))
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
        to_json(project.block(&args.block_id)?)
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
        to_json(&read_only(database, &args.sql).await?)
    }

    #[tool(
        description = "Run a block's SQL read-only on its database, {{favorites}} expanded as in \
                       Graft, and answer with its first 200 rows. A block with :name parameters \
                       is refused: run its SQL with run_query, values written in."
    )]
    async fn run_block(&self, Parameters(args): Parameters<BlockArgs>) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let block = project.block(&args.block_id)?;
        let sql = runnable_sql(&project, &block.sql)?;
        to_json(&read_only(project.database_of(block)?, &sql).await?)
    }

    #[tool(
        description = "Show the plan the database would use for a statement (EXPLAIN, never \
                       ANALYZE: nothing is executed)."
    )]
    async fn explain_query(
        &self,
        Parameters(args): Parameters<QueryArgs>,
    ) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let database = project.database(args.database.as_deref())?;
        let explain = sql_text::explain_statement(&database.connection, &args.sql);
        to_json(&read_only(database, &explain).await?)
    }

    #[tool(
        description = "Turn the rows of a read-only query (or of a block) into INSERT statements \
                       for the best-matching table, parent rows before their children for a JOIN. \
                       Answers the SQL and warnings; nothing is inserted."
    )]
    async fn generate_inserts(
        &self,
        Parameters(args): Parameters<InsertsArgs>,
    ) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let (database, sql) = match (&args.block_id, &args.sql) {
            (Some(block_id), None) => {
                let block = project.block(block_id)?;
                (
                    project.database_of(block)?,
                    runnable_sql(&project, &block.sql)?,
                )
            }
            (None, Some(sql)) => (project.database(args.database.as_deref())?, sql.clone()),
            _ => return Err("Give either sql or block_id.".into()),
        };
        let result = read_only(database, &sql).await?;
        let schema = db::introspect_schema(database.connection.clone()).await?;
        let script =
            inserts::generate_inserts(&result, &schema.tables, Dialect::of(&database.connection));
        to_json(&serde_json::json!({ "sql": script.sql, "warnings": script.warnings }))
    }

    #[tool(
        description = "Add a SQL block to a project, below the others on its page. It is saved to \
                       the project file and shown on the canvas; it is never run here."
    )]
    async fn create_block(
        &self,
        Parameters(args): Parameters<CreateBlockArgs>,
    ) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let database_id = project.database(args.database.as_deref())?.id.clone();
        let new_block = NewBlock {
            sql: args.sql,
            title: args.title,
            block_type: args.block_type,
            page: args.page,
            database_id,
        };
        let placed = self
            .edit_project(&project.path, |file| blocks::create_block(file, new_block))
            .await?;
        to_json(&serde_json::json!({ "id": placed.id, "page": placed.page }))
    }

    #[tool(
        description = "Change a block's SQL, title or type. Saved to the project file; never run here."
    )]
    async fn update_block(
        &self,
        Parameters(args): Parameters<UpdateBlockArgs>,
    ) -> Result<String, String> {
        let project = self.find_project(&args.project)?;
        let patch = BlockPatch {
            sql: args.sql,
            title: args.title,
            block_type: args.block_type,
        };
        self.edit_project(&project.path, |file| {
            blocks::update_block(file, &args.block_id, patch)
        })
        .await?;
        to_json(&serde_json::json!({ "id": args.block_id }))
    }

    #[tool(
        description = "Change a project's database: INSERT, UPDATE, DELETE, and changes of \
                       structure (CREATE, ALTER, DROP…). Refused unless the user turned it on for \
                       this project in Graft, and always on a server marked as production. The \
                       statements run in one transaction: if one fails, none is applied. On MySQL \
                       and MariaDB, send each change of structure alone. An UPDATE or DELETE \
                       without WHERE, a DROP, a TRUNCATE and the like are first refused with a \
                       confirmation_token: ask the user, then call again with it. Answers the rows \
                       affected; every run is recorded as a block on the canvas. Use run_query to \
                       read.",
        annotations(
            title = "Change a database",
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false,
            open_world_hint = false
        )
    )]
    async fn execute_write(
        &self,
        Parameters(args): Parameters<ExecuteWriteArgs>,
    ) -> Result<String, String> {
        self.run_write(args).await
    }
}

#[tool_handler(router = self.tool_router)]
#[prompt_handler(router = self.prompt_router)]
impl ServerHandler for GraftServer {
    fn get_info(&self) -> ServerConfig {
        let capabilities = ServerCapabilities::builder()
            .enable_tools()
            .enable_prompts()
            .enable_resources()
            .build();
        ServerConfig::new(capabilities)
            .with_server_info(Implementation::new("graft", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, ErrorData> {
        let mut listed = Vec::new();
        let paths = self
            .projects
            .paths()
            .map_err(|error| ErrorData::internal_error(error, None))?;
        for path in &paths {
            let project =
                Project::load(path).map_err(|error| ErrorData::internal_error(error, None))?;
            listed.push(
                Resource::new(
                    resources::schema_uri(&project.name),
                    format!("{} — schema", project.name),
                )
                .with_mime_type("application/json"),
            );
            for block in &project.blocks {
                listed.push(
                    Resource::new(
                        resources::block_uri(&project.name, &block.id),
                        format!("{} — {}", project.name, block.title),
                    )
                    .with_mime_type("application/sql"),
                );
            }
        }
        Ok(ListResourcesResult::with_all_items(listed))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, ErrorData> {
        Ok(ListResourceTemplatesResult::with_all_items(vec![
            ResourceTemplate::new(
                resources::SCHEMA_URI_TEMPLATE,
                "Schema of a project's main database",
            )
            .with_mime_type("application/json"),
            ResourceTemplate::new(resources::BLOCK_URI_TEMPLATE, "SQL of a block")
                .with_mime_type("application/sql"),
        ]))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, ErrorData> {
        let invalid = |message: String| ErrorData::invalid_params(message, None);
        let target = resources::parse_resource_uri(&request.uri)
            .ok_or_else(|| invalid(format!("Unknown resource {}", request.uri)))?;
        let text = match target {
            ResourceTarget::Schema { project } => {
                let project = self.find_project(&project).map_err(invalid)?;
                let database = project.database(None).map_err(invalid)?;
                refuse_missing_sqlite_file(&database.connection).map_err(invalid)?;
                let schema = db::introspect_schema(database.connection.clone())
                    .await
                    .map_err(invalid)?;
                to_json(&schema).map_err(invalid)?
            }
            ResourceTarget::Block { project, block_id } => {
                let project = self.find_project(&project).map_err(invalid)?;
                project.block(&block_id).map_err(invalid)?.sql.clone()
            }
        };
        Ok(ReadResourceResult::new(vec![ResourceContents::text(text, request.uri)]).into())
    }
}

impl GraftServer {
    /// The project named `wanted` (its name or its path), among those this server was given.
    fn find_project(&self, wanted: &str) -> Result<Project, String> {
        let paths = self.projects.paths()?;
        if let Some(path) = paths.iter().find(|path| path.to_string_lossy() == wanted) {
            return Project::load(path);
        }
        let mut matches = Vec::new();
        for path in &paths {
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

    fn summarize(&self, project: &Project) -> ProjectSummary {
        ProjectSummary {
            name: project.name.clone(),
            path: project.path.to_string_lossy().into_owned(),
            claude_can_write: self
                .access_file
                .as_deref()
                .is_some_and(|file| claude_access::is_project_allowed(file, &project.path)),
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

    /// Change a project file and, when the app has it open, have it show the
    /// change at once (live bridge). A closed app is fine: it reads the file
    /// when it next opens it.
    async fn edit_project<T>(
        &self,
        path: &Path,
        edit: impl FnOnce(&mut Value) -> Result<T, String>,
    ) -> Result<T, String> {
        let outcome = {
            let _turn = self.file_turn.lock().await;
            // The app and the other graft-mcp processes write there too.
            let _files = file_lock::lock_files()?;
            let mut file = project::read_project_json(path)?;
            let outcome = edit(&mut file)?;
            project::write_project_json(path, &file)?;
            outcome
        };
        if let Some(bridge_file) = crate::bridge::default_path() {
            let project_path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            crate::bridge::notify(&bridge_file, &project_path).await;
        }
        Ok(outcome)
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

/// `sql` run read-only on `database`, its first rows only.
async fn read_only(database: &ProjectDatabase, sql: &str) -> Result<QueryResult, String> {
    refuse_missing_sqlite_file(&database.connection)?;
    db::run_read_only(&database.connection, sql, MAX_QUERY_ROWS).await
}

/// A block's SQL as the app would run it: favorites expanded. Parameters
/// need values only the app's editor holds, so such a block is refused.
fn runnable_sql(project: &Project, sql: &str) -> Result<String, String> {
    let parameters = sql_text::parameter_names(sql);
    if !parameters.is_empty() {
        let names: Vec<String> = parameters.iter().map(|name| format!(":{name}")).collect();
        return Err(format!(
            "This block uses parameters ({}): run its SQL with run_query, values written in.",
            names.join(", ")
        ));
    }
    Ok(sql_text::expand_favorites(sql, &project.favorites))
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

/// The projects the server may reach.
#[derive(Clone)]
pub enum ProjectScope {
    /// Exactly these files, named on the command line.
    Given(Vec<PathBuf>),
    /// The projects opened in Graft, listed in this file. It is read again
    /// at each call, so a project opened in the meantime is there.
    OpenedInGraft(PathBuf),
}

impl ProjectScope {
    fn paths(&self) -> Result<Vec<PathBuf>, String> {
        match self {
            ProjectScope::Given(paths) => Ok(paths.clone()),
            ProjectScope::OpenedInGraft(file) => Ok(KnownProjects::load(file)?.existing()),
        }
    }
}

/// Serve the projects of `projects` on stdin/stdout until the client leaves.
pub async fn serve_stdio(projects: ProjectScope) -> Result<(), String> {
    let service = GraftServer::new(projects)
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|error| error.to_string())?;
    service.waiting().await.map_err(|error| error.to_string())?;
    Ok(())
}
