//! The parts of a `.graft` file the MCP server needs: its databases and its
//! blocks. Read fresh from disk on every call, so it always sees what the app
//! last saved. The full format lives in `src/store/notebookFormat.ts`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::ConnectionConfig;
use crate::notebook::write_project;

use super::sql_text::Favorite;

/// How the main database is named, as in the app (`MAIN_DATABASE_NAME`).
pub const MAIN_DATABASE_NAME: &str = "Main";
/// Shown as the database of a block whose database left the project.
const REMOVED_DATABASE: &str = "(removed)";

#[derive(Deserialize)]
struct ProjectFile {
    name: Option<String>,
    /// v7+: the main database. Absent before v7, where `dbPath` held a SQLite file.
    connection: Option<ConnectionConfig>,
    #[serde(rename = "dbPath")]
    legacy_db_path: Option<String>,
    #[serde(default)]
    databases: Vec<AddedDatabase>,
    /// v4+: pages; older files keep one flat canvas in `nodes`.
    #[serde(default)]
    pages: Vec<PageFile>,
    #[serde(default)]
    nodes: Vec<NodeFile>,
    /// Favorites, referenced as `{{name}}` in blocks.
    #[serde(default)]
    snippets: Vec<Favorite>,
}

#[derive(Deserialize)]
struct AddedDatabase {
    id: String,
    name: String,
    connection: ConnectionConfig,
}

#[derive(Deserialize)]
struct PageFile {
    name: String,
    #[serde(default)]
    nodes: Vec<NodeFile>,
}

#[derive(Deserialize)]
struct NodeFile {
    id: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    data: Value,
}

/// A database the project can run on.
#[derive(Debug, Clone)]
pub struct ProjectDatabase {
    /// None for the main database, as a block's absent `databaseId`.
    pub id: Option<String>,
    pub name: String,
    pub connection: ConnectionConfig,
}

/// A SQL block, as Claude reads it.
#[derive(Serialize)]
pub struct Block {
    /// The added database it runs on; None for the main one (and a removed one).
    #[serde(skip)]
    pub database_id: Option<String>,
    pub id: String,
    pub page: String,
    pub title: String,
    #[serde(rename = "type")]
    pub block_type: String,
    /// The database it runs on; "(removed)" when the project lost it.
    pub database: String,
    pub sql: String,
}

pub struct Project {
    pub name: String,
    pub path: PathBuf,
    pub databases: Vec<ProjectDatabase>,
    pub blocks: Vec<Block>,
    pub favorites: Vec<Favorite>,
}

impl Project {
    pub fn load(path: &Path) -> Result<Self, String> {
        let text = std::fs::read_to_string(path)
            .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
        let file: ProjectFile = serde_json::from_str(&text)
            .map_err(|error| format!("{} is not a Graft project: {error}", path.display()))?;
        Ok(Self::from_file(file, path))
    }

    fn from_file(file: ProjectFile, path: &Path) -> Self {
        let main_connection = file.connection.or_else(|| {
            file.legacy_db_path
                .map(|path| ConnectionConfig::Sqlite { path })
        });
        let mut databases: Vec<ProjectDatabase> = main_connection
            .map(|connection| ProjectDatabase {
                id: None,
                name: MAIN_DATABASE_NAME.into(),
                connection,
            })
            .into_iter()
            .collect();
        databases.extend(file.databases.into_iter().map(|added| ProjectDatabase {
            id: Some(added.id),
            name: added.name,
            connection: added.connection,
        }));

        let pages = if file.pages.is_empty() {
            vec![PageFile {
                name: "Page 1".into(),
                nodes: file.nodes,
            }]
        } else {
            file.pages
        };
        let blocks = pages
            .into_iter()
            .flat_map(|page| {
                let page_name = page.name;
                page.nodes
                    .into_iter()
                    .filter(|node| node.kind.as_deref().unwrap_or("sqlBlock") == "sqlBlock")
                    .map(move |node| (page_name.clone(), node))
            })
            .map(|(page, node)| block_from_node(page, node, &databases))
            .collect();

        Self {
            name: file.name.unwrap_or_else(|| "untitled".into()),
            path: path.to_path_buf(),
            databases,
            blocks,
            favorites: file.snippets,
        }
    }

    pub fn block(&self, block_id: &str) -> Result<&Block, String> {
        self.blocks
            .iter()
            .find(|block| block.id == block_id)
            .ok_or_else(|| format!("No block {block_id} in {}: see list_blocks.", self.name))
    }

    /// The database a block runs on; an error when the project lost it, as
    /// the app refuses to run such a block rather than use another database.
    pub fn database_of(&self, block: &Block) -> Result<&ProjectDatabase, String> {
        self.databases
            .iter()
            .find(|database| database.id == block.database_id)
            .ok_or_else(|| {
                format!(
                    "The database of block {} was removed from the project.",
                    block.id
                )
            })
    }

    /// The database named `name` (case ignored), the main one when None.
    pub fn database(&self, name: Option<&str>) -> Result<&ProjectDatabase, String> {
        let wanted = name.unwrap_or(MAIN_DATABASE_NAME);
        self.databases
            .iter()
            .find(|database| database.name.eq_ignore_ascii_case(wanted))
            .ok_or_else(|| {
                let names: Vec<&str> = self.databases.iter().map(|d| d.name.as_str()).collect();
                format!(
                    "No database \"{wanted}\" in {}. Its databases: {}.",
                    self.name,
                    if names.is_empty() {
                        "none".into()
                    } else {
                        names.join(", ")
                    }
                )
            })
    }
}

fn block_from_node(page: String, node: NodeFile, databases: &[ProjectDatabase]) -> Block {
    let text = |key: &str| {
        node.data
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let database_id = node.data.get("databaseId").and_then(Value::as_str);
    let database = databases
        .iter()
        .find(|database| database.id.as_deref() == database_id)
        .map_or_else(|| REMOVED_DATABASE.into(), |database| database.name.clone());
    Block {
        database_id: database_id.map(str::to_string),
        id: node.id,
        page,
        title: text("title"),
        block_type: text("blockType"),
        database,
        sql: text("sql"),
    }
}

/// The project file as JSON, to edit it without losing any field.
pub fn read_project_json(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    serde_json::from_str(&text)
        .map_err(|error| format!("{} is not a Graft project: {error}", path.display()))
}

/// Write the edited project back, atomically, laid out as the app writes it.
/// The caller holds `file_lock` since it read the file.
pub fn write_project_json(path: &Path, file: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(file).map_err(|error| error.to_string())?;
    write_project(path, &text)
        .map_err(|error| format!("Could not save {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(json: &str) -> Project {
        Project::from_file(
            serde_json::from_str(json).unwrap(),
            Path::new("/p/app.graft"),
        )
    }

    #[test]
    fn reads_databases_and_blocks_of_a_v8_file() {
        let project = project(
            r#"{
              "version": 8, "name": "app",
              "connection": { "engine": "sqlite", "path": "/data/app.db" },
              "databases": [{ "id": "database-1", "name": "Reporting",
                "connection": { "engine": "postgres", "host": "db", "port": 5432, "database": "reports",
                                "user": "me", "sslMode": "prefer", "credentialId": "graft-1" } }],
              "pages": [{ "id": "page-1", "name": "Audit", "nodes": [
                { "id": "block-1", "type": "sqlBlock", "position": { "x": 0, "y": 0 },
                  "data": { "title": "Users", "blockType": "query", "sql": "SELECT * FROM users" } },
                { "id": "block-2", "type": "sqlBlock", "position": { "x": 0, "y": 0 },
                  "data": { "title": "Totals", "blockType": "query", "sql": "SELECT 1", "databaseId": "database-1" } },
                { "id": "block-3", "type": "sqlBlock", "position": { "x": 0, "y": 0 },
                  "data": { "title": "Lost", "blockType": "query", "sql": "SELECT 2", "databaseId": "database-gone" } },
                { "id": "note-1", "type": "note", "position": { "x": 0, "y": 0 }, "data": { "text": "hi" } }
              ] }]
            }"#,
        );
        let names: Vec<&str> = project.databases.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(names, ["Main", "Reporting"]);
        let blocks: Vec<(&str, &str)> = project
            .blocks
            .iter()
            .map(|block| (block.title.as_str(), block.database.as_str()))
            .collect();
        assert_eq!(
            blocks,
            [
                ("Users", "Main"),
                ("Totals", "Reporting"),
                ("Lost", "(removed)")
            ]
        );
        assert_eq!(project.blocks[0].page, "Audit");
        assert!(project.database(Some("reporting")).is_ok());
        assert!(project
            .database(Some("Staging"))
            .unwrap_err()
            .contains("Main, Reporting"));
    }

    #[test]
    fn reads_an_old_flat_file_with_a_sqlite_path() {
        let project = project(
            r#"{ "version": 3, "name": "old", "dbType": "sqlite", "dbPath": "/data/old.db",
                 "nodes": [{ "id": "block-1", "position": { "x": 0, "y": 0 },
                             "data": { "title": "Q", "blockType": "query", "sql": "SELECT 1" } }] }"#,
        );
        assert!(matches!(
            &project.database(None).unwrap().connection,
            ConnectionConfig::Sqlite { path } if path == "/data/old.db"
        ));
        assert_eq!(project.blocks[0].page, "Page 1");
    }
}
