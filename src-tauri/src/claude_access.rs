//! Which projects let Claude change their databases, and which servers it must
//! never write to: `<user data dir>/Graft/claude-access.json`.
//!
//! The file belongs to this machine and this user. A `.graft` file that is
//! shared, copied or moved therefore opens nothing: a grant names the
//! project's canonical path. It also names the databases the project had when
//! the user allowed it, so a project file edited to point elsewhere (a pull, a
//! script) does not take Claude to a database nobody agreed to.
//!
//! The app writes it, `graft-mcp` only reads it, again at every call. Any
//! doubt (no file, a file that can't be read, production marks never sent by
//! the app) is a refusal.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use crate::db::ConnectionConfig;
use crate::notebook::write_atomic;

/// Where the user turns the option on, for the messages Claude relays.
const SWITCH_LOCATION: &str =
    "Project settings ▸ Claude ▸ \"Let Claude change this project's databases\" in Graft";

#[derive(Serialize, Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
struct ClaudeAccess {
    /// Servers marked as production in the app; None until it sent its marks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    production_servers: Option<Vec<ConnectionConfig>>,
    /// Projects Claude may write in, by canonical path.
    #[serde(default)]
    projects: BTreeMap<String, ProjectGrant>,
}

#[derive(Serialize, Deserialize, Default, Debug)]
struct ProjectGrant {
    databases: Vec<ConnectionConfig>,
}

/// What the app shows of a project's grant.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteAccess {
    is_allowed: bool,
    /// For each database asked about, whether the grant names it.
    covered: Vec<bool>,
    /// For each of them, the mark that makes its server production, if one does.
    production_servers: Vec<Option<ConnectionConfig>>,
}

pub fn default_path() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("Graft").join("claude-access.json"))
}

/// Whether the switch of `project` is on.
pub fn is_project_allowed(file: &Path, project: &Path) -> bool {
    read(file).is_ok_and(|access| access.grant_of(project).is_some())
}

/// `Ok` when Claude may write to this database of `project`; otherwise why
/// not, and what the user can do about it.
pub fn check_write(
    file: &Path,
    project: &Path,
    database_name: &str,
    connection: &ConnectionConfig,
) -> Result<(), String> {
    let access = read(file).map_err(|error| {
        format!(
            "Refused: Graft's settings about Claude can't be read ({error}). Nothing was run. \
             The user can turn the option on again in {SWITCH_LOCATION}."
        )
    })?;
    let Some(grant) = access.grant_of(project) else {
        return Err(format!(
            "Refused: Claude may not change the databases of this project. Nothing was run. The \
             user can allow it in {SWITCH_LOCATION}; there is no other way."
        ));
    };
    let Some(production_servers) = &access.production_servers else {
        return Err(
            "Refused: Graft has not told which servers are marked as production yet. Nothing was \
             run. The user has to open Graft once."
                .into(),
        );
    };
    if production_mark(production_servers, connection).is_some() {
        return Err(format!(
            "Refused: {database_name} is on a server marked as production in Graft, which Claude \
             never changes, whatever the user or the database. Nothing was run. Write the SQL into a block with create_block for the \
             user to run."
        ));
    }
    if !contains(&grant.databases, connection) {
        return Err(format!(
            "Refused: {database_name} was added to this project, or moved, after the user allowed \
             Claude to change its databases. Nothing was run. The user can allow it in \
             {SWITCH_LOCATION}."
        ));
    }
    Ok(())
}

impl ClaudeAccess {
    fn grant_of(&self, project: &Path) -> Option<&ProjectGrant> {
        self.projects.get(&project_key(project).ok()?)
    }
}

fn contains(connections: &[ConnectionConfig], wanted: &ConnectionConfig) -> bool {
    let wanted = resolved(wanted);
    connections
        .iter()
        .any(|connection| connection.is_same_target(&wanted))
}

/// The mark that covers the server of `connection`, whatever its user and database.
fn production_mark<'a>(
    marks: &'a [ConnectionConfig],
    connection: &ConnectionConfig,
) -> Option<&'a ConnectionConfig> {
    marks.iter().find(|mark| mark.may_share_server(connection))
}

/// A SQLite file by its canonical path, so a link that is pointed at another
/// file is another database.
fn resolved(connection: &ConnectionConfig) -> ConnectionConfig {
    match connection {
        ConnectionConfig::Sqlite { path } => ConnectionConfig::Sqlite {
            path: fs::canonicalize(path).map_or_else(
                |_| path.clone(),
                |canonical| canonical.to_string_lossy().into_owned(),
            ),
        },
        server => server.clone(),
    }
}

/// The project's canonical path; for a file that is gone, the one it had.
fn project_key(project: &Path) -> Result<String, String> {
    let canonical = fs::canonicalize(project)
        .or_else(|error| match (project.parent(), project.file_name()) {
            (Some(directory), Some(name)) => {
                fs::canonicalize(directory).map(|canonical| canonical.join(name))
            }
            _ => Err(error),
        })
        .map_err(|error| format!("{}: {error}", project.display()))?;
    canonical
        .to_str()
        .map(str::to_string)
        .ok_or_else(|| format!("{} is not a readable path.", canonical.display()))
}

/// The settings saved in `file`; the default (nothing allowed) when there are none.
fn read(file: &Path) -> Result<ClaudeAccess, String> {
    match fs::read_to_string(file) {
        Ok(json) => {
            serde_json::from_str(&json).map_err(|error| format!("{}: {error}", file.display()))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(ClaudeAccess::default()),
        Err(error) => Err(format!("{}: {error}", file.display())),
    }
}

/// Read, change and save the settings, one change at a time.
fn change(file: &Path, apply: impl FnOnce(&mut ClaudeAccess)) -> Result<ClaudeAccess, String> {
    let _turn = lock_changes();
    let mut access = read(file).unwrap_or_else(|error| {
        // Starting over allows nothing, and the app sends its production marks again.
        eprintln!("Claude's access settings are reset: {error}");
        ClaudeAccess::default()
    });
    apply(&mut access);
    if let Some(directory) = file.parent() {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    let json = serde_json::to_string_pretty(&access).map_err(|error| error.to_string())?;
    write_atomic(file, &json).map_err(|error| format!("{}: {error}", file.display()))?;
    Ok(access)
}

fn lock_changes() -> MutexGuard<'static, ()> {
    static CHANGES: Mutex<()> = Mutex::new(());
    // It guards no value: a panic elsewhere leaves nothing half-written.
    CHANGES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn allow(file: &Path, project: &Path, databases: &[ConnectionConfig]) -> Result<(), String> {
    let key = project_key(project)?;
    let databases = databases.iter().map(resolved).collect();
    change(file, |access| {
        access.projects.insert(key, ProjectGrant { databases });
    })
    .map(|_| ())
}

/// Add a database to the grant of `project`; false when it has none.
fn cover(file: &Path, project: &Path, database: &ConnectionConfig) -> Result<bool, String> {
    if !is_project_allowed(file, project) {
        return Ok(false);
    }
    let key = project_key(project)?;
    let access = change(file, |access| {
        if let Some(grant) = access.projects.get_mut(&key) {
            if !contains(&grant.databases, database) {
                grant.databases.push(resolved(database));
            }
        }
    })?;
    Ok(access.projects.contains_key(&key))
}

/// Turn the switch of `project` off.
fn forbid(file: &Path, project: &Path) -> Result<(), String> {
    let key = project_key(project)?;
    if read(file).is_ok_and(|access| !access.projects.contains_key(&key)) {
        return Ok(());
    }
    change(file, |access| {
        access.projects.remove(&key);
    })
    .map(|_| ())
}

fn add_production_servers(
    file: &Path,
    marked: Vec<ConnectionConfig>,
) -> Result<Vec<ConnectionConfig>, String> {
    let access = change(file, |access| {
        let known = access.production_servers.get_or_insert_with(Vec::new);
        for server in marked {
            if !contains(known, &server) {
                known.push(server);
            }
        }
    })?;
    Ok(access.production_servers.unwrap_or_default())
}

fn mark_production(
    file: &Path,
    server: ConnectionConfig,
    is_production: bool,
) -> Result<(), String> {
    change(file, |access| {
        let known = access.production_servers.get_or_insert_with(Vec::new);
        known.retain(|marked| !marked.is_same_target(&server));
        if is_production {
            known.push(server);
        }
    })
    .map(|_| ())
}

fn access_file() -> Result<PathBuf, String> {
    default_path().ok_or_else(|| "No user data directory.".into())
}

/// The state of a project's switch, for its settings and the status bar.
#[tauri::command]
pub fn claude_write_access(
    project_path: String,
    databases: Vec<ConnectionConfig>,
) -> Result<WriteAccess, String> {
    let access = read(&access_file()?)?;
    let grant = access.grant_of(Path::new(&project_path));
    let marks = access.production_servers.as_deref().unwrap_or_default();
    Ok(WriteAccess {
        is_allowed: grant.is_some(),
        covered: databases
            .iter()
            .map(|database| grant.is_some_and(|grant| contains(&grant.databases, database)))
            .collect(),
        production_servers: databases
            .iter()
            .map(|database| production_mark(marks, database).cloned())
            .collect(),
    })
}

/// Let Claude change these databases of the project, and only these.
#[tauri::command]
pub fn allow_claude_writes(
    project_path: String,
    databases: Vec<ConnectionConfig>,
) -> Result<(), String> {
    allow(&access_file()?, Path::new(&project_path), &databases)
}

#[tauri::command]
pub fn forbid_claude_writes(project_path: String) -> Result<(), String> {
    forbid(&access_file()?, Path::new(&project_path))
}

/// The user added or moved this database in the app: the grant, if there is
/// one, includes it. Answers whether there is one.
#[tauri::command]
pub fn cover_database_for_claude(
    project_path: String,
    database: ConnectionConfig,
) -> Result<bool, String> {
    cover(&access_file()?, Path::new(&project_path), &database)
}

/// Add the app's production marks to those kept here; answers all of them,
/// so a mark the webview lost shows again.
#[tauri::command]
pub fn sync_production_servers(
    servers: Vec<ConnectionConfig>,
) -> Result<Vec<ConnectionConfig>, String> {
    add_production_servers(&access_file()?, servers)
}

#[tauri::command]
pub fn set_production_server(server: ConnectionConfig, is_production: bool) -> Result<(), String> {
    mark_production(&access_file()?, server, is_production)
}

/// A project created where another one was (deleted since) starts with the
/// switch off.
pub fn forget_project(project: &Path) -> Result<(), String> {
    forbid(&access_file()?, project)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch {
        directory: PathBuf,
        file: PathBuf,
        project: PathBuf,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let directory =
                std::env::temp_dir().join(format!("graft-access-{}-{name}", std::process::id()));
            fs::create_dir_all(&directory).unwrap();
            let project = directory.join("shop.graft");
            fs::write(&project, "{}").unwrap();
            Self {
                file: directory.join("claude-access.json"),
                directory,
                project,
            }
        }

        fn check(&self, connection: &ConnectionConfig) -> Result<(), String> {
            check_write(&self.file, &self.project, "Main", connection)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.directory).ok();
        }
    }

    fn server(host: &str, database: &str) -> ConnectionConfig {
        serde_json::from_value(serde_json::json!({
            "engine": "postgres", "host": host, "port": 5432, "database": database, "user": "me"
        }))
        .unwrap()
    }

    #[test]
    fn refuses_until_allowed_and_again_once_forbidden() {
        let scratch = Scratch::new("switch");
        let database = server("db", "shop");
        assert!(scratch
            .check(&database)
            .unwrap_err()
            .contains("Project settings"));
        allow(
            &scratch.file,
            &scratch.project,
            std::slice::from_ref(&database),
        )
        .unwrap();
        assert!(
            scratch.check(&database).unwrap_err().contains("production"),
            "the app has not sent its production marks"
        );
        add_production_servers(&scratch.file, vec![]).unwrap();
        assert_eq!(scratch.check(&database), Ok(()));
        assert!(is_project_allowed(&scratch.file, &scratch.project));
        forbid(&scratch.file, &scratch.project).unwrap();
        assert!(scratch.check(&database).is_err());

        allow(&scratch.file, &scratch.project, &[database]).unwrap();
        fs::remove_file(&scratch.project).unwrap();
        forbid(&scratch.file, &scratch.project).unwrap();
        fs::write(&scratch.project, "{}").unwrap();
        assert!(
            !is_project_allowed(&scratch.file, &scratch.project),
            "a new project at the same place starts with the switch off"
        );
    }

    #[test]
    fn refuses_when_the_settings_cannot_be_read() {
        let scratch = Scratch::new("unreadable");
        fs::write(&scratch.file, "{ not json").unwrap();
        assert!(scratch.check(&server("db", "shop")).is_err());
        assert!(!is_project_allowed(&scratch.file, &scratch.project));
        fs::remove_file(&scratch.file).unwrap();
        fs::create_dir(&scratch.file).unwrap();
        assert!(scratch.check(&server("db", "shop")).is_err());
    }

    #[test]
    fn a_grant_follows_neither_a_copy_nor_another_database() {
        let scratch = Scratch::new("copy");
        let database = server("db", "shop");
        add_production_servers(&scratch.file, vec![]).unwrap();
        allow(
            &scratch.file,
            &scratch.project,
            std::slice::from_ref(&database),
        )
        .unwrap();
        assert_eq!(
            cover(&scratch.file, &scratch.project, &server("db", "logs")),
            Ok(true)
        );
        assert_eq!(scratch.check(&server("db", "logs")), Ok(()));
        let copy = scratch.directory.join("copy.graft");
        fs::copy(&scratch.project, &copy).unwrap();
        assert!(check_write(&scratch.file, &copy, "Main", &database).is_err());
        assert_eq!(cover(&scratch.file, &copy, &database), Ok(false));
        assert!(scratch
            .check(&server("db", "billing"))
            .unwrap_err()
            .contains("moved"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_pointed_at_another_file_is_another_database() {
        let scratch = Scratch::new("link");
        let [link, first, second] =
            ["link.db", "first.db", "second.db"].map(|name| scratch.directory.join(name));
        fs::write(&first, "").unwrap();
        fs::write(&second, "").unwrap();
        std::os::unix::fs::symlink(&first, &link).unwrap();
        let database = ConnectionConfig::Sqlite {
            path: link.to_string_lossy().into_owned(),
        };
        add_production_servers(&scratch.file, vec![]).unwrap();
        allow(
            &scratch.file,
            &scratch.project,
            std::slice::from_ref(&database),
        )
        .unwrap();
        assert_eq!(scratch.check(&database), Ok(()));
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&second, &link).unwrap();
        assert!(scratch.check(&database).is_err());
    }

    #[test]
    fn a_production_server_stays_refused_until_unmarked() {
        let scratch = Scratch::new("production");
        let database = server("db", "shop");
        allow(
            &scratch.file,
            &scratch.project,
            std::slice::from_ref(&database),
        )
        .unwrap();
        // Marked by an earlier version, then the webview's own list was lost.
        add_production_servers(&scratch.file, vec![server(" DB ", "shop")]).unwrap();
        assert_eq!(
            add_production_servers(&scratch.file, vec![]).unwrap().len(),
            1
        );
        assert!(scratch
            .check(&database)
            .unwrap_err()
            .contains("marked as production"));
        mark_production(&scratch.file, database.clone(), false).unwrap();
        assert_eq!(scratch.check(&database), Ok(()));
        mark_production(&scratch.file, database.clone(), true).unwrap();
        assert!(scratch.check(&database).is_err());
    }

    #[test]
    fn a_production_mark_covers_the_whole_server() {
        let scratch = Scratch::new("whole-server");
        let other_database = server("LOCALHOST", "postgres");
        allow(
            &scratch.file,
            &scratch.project,
            std::slice::from_ref(&other_database),
        )
        .unwrap();
        mark_production(&scratch.file, server("127.0.0.1", "shop"), true).unwrap();
        assert!(scratch
            .check(&other_database)
            .unwrap_err()
            .contains("marked as production"));
    }
}
