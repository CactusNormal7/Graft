//! Local notebook persistence for Graft v0.1.
//!
//! Notebooks are saved as plain JSON `.graft` files — Git-diff-friendly, per the
//! persistence direction in the project's open questions. The frontend owns the
//! schema; these commands just read and write the serialized string at a path,
//! plus a couple of helpers to resolve a default project directory and to derive
//! the `.graft` / `.db` paths for a new project (cross-platform path joining).
//!
//! Access rules (the webview is not trusted with the whole disk):
//! - notebook commands only touch files with the `.graft` extension;
//! - `read_text_file` / `write_text_file` only touch paths the user picked in a
//!   native dialog this session (see `scope.rs` and `dialogs.rs`).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::claude_access;
use crate::known_projects;
use crate::scope::{Access, FileScope};

/// Extension of a Graft project file.
const PROJECT_EXTENSION: &str = "graft";

/// Characters rejected in a project name: path separators and the characters
/// Windows forbids in file names (the strictest of the shipping targets).
const FORBIDDEN_NAME_CHARS: &[char] = &['/', '\\', ':', '*', '?', '"', '<', '>', '|'];

/// Write `contents` to `path` atomically: write a sibling temp file, then
/// rename it over the target. A crash or a full disk mid-write leaves the
/// previous file intact instead of a truncated project.
pub(crate) fn write_atomic(path: &Path, contents: &str) -> io::Result<()> {
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    let mut tmp_name = file_name.to_os_string();
    tmp_name.push(".tmp");
    let tmp = path.with_file_name(tmp_name);

    fs::write(&tmp, contents)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

/// `Ok` when `path` names a `.graft` project file.
fn require_project_file(path: &Path) -> Result<(), String> {
    let is_project = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(PROJECT_EXTENSION));
    if is_project {
        Ok(())
    } else {
        Err(format!(
            "not a .{PROJECT_EXTENSION} project file: {}",
            path.display()
        ))
    }
}

fn write_granted(scope: &FileScope, path: &Path, contents: &str) -> Result<(), String> {
    scope.check(Access::Write, path)?;
    write_atomic(path, contents).map_err(|e| e.to_string())
}

fn read_granted(scope: &FileScope, path: &Path) -> Result<String, String> {
    scope.check(Access::Read, path)?;
    fs::read_to_string(path).map_err(|e| e.to_string())
}

/// One `.sql` file of an export or import folder.
#[derive(serde::Deserialize, Serialize)]
pub struct NamedFile {
    name: String,
    contents: String,
}

/// Extension of the files an export folder may receive or an import folder offers.
const SQL_EXTENSION: &str = "sql";

/// Most `.sql` files read from one import folder: a migrations folder holds
/// dozens or hundreds; past this, the folder was most likely picked by mistake.
const MAX_IMPORTED_SQL_FILES: usize = 1000;

/// `Ok` for a plain `.sql` file name: no folder part, no hidden or parent
/// entry, nothing Windows forbids.
fn require_sql_file_name(name: &str) -> Result<(), String> {
    let is_plain = !name.starts_with('.')
        && !name.contains(FORBIDDEN_NAME_CHARS)
        && Path::new(name)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(SQL_EXTENSION));
    if is_plain {
        Ok(())
    } else {
        Err(format!("not a plain .{SQL_EXTENSION} file name: {name}"))
    }
}

/// Write `.sql` files (atomically) directly inside a folder chosen in the
/// export dialog; an existing file of the same name is replaced. Answers how
/// many files were written.
#[tauri::command]
pub fn write_sql_files(
    scope: State<'_, FileScope>,
    directory: String,
    files: Vec<NamedFile>,
) -> Result<usize, String> {
    let directory = Path::new(&directory);
    scope.check(Access::WriteInto, directory)?;
    for file in &files {
        require_sql_file_name(&file.name)?;
    }
    for file in &files {
        write_atomic(&directory.join(&file.name), &file.contents).map_err(|e| e.to_string())?;
    }
    Ok(files.len())
}

/// The `.sql` files directly inside `directory` (not its subfolders, not
/// hidden files), sorted by name.
fn sql_files_in(directory: &Path) -> Result<Vec<NamedFile>, String> {
    let mut files = Vec::new();
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_file = entry.file_type().map_err(|e| e.to_string())?.is_file();
        if !is_file || require_sql_file_name(&name).is_err() {
            continue;
        }
        if files.len() == MAX_IMPORTED_SQL_FILES {
            return Err(format!(
                "more than {MAX_IMPORTED_SQL_FILES} .{SQL_EXTENSION} files in {}",
                directory.display()
            ));
        }
        let contents = fs::read_to_string(entry.path()).map_err(|e| format!("{name}: {e}"))?;
        files.push(NamedFile { name, contents });
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(files)
}

/// Read the `.sql` files directly inside a folder chosen in the import dialog.
#[tauri::command]
pub fn read_sql_files(
    scope: State<'_, FileScope>,
    directory: String,
) -> Result<Vec<NamedFile>, String> {
    let directory = Path::new(&directory);
    scope.check(Access::ReadInto, directory)?;
    sql_files_in(directory)
}

/// Write UTF-8 text (atomically) to a path chosen in the export dialog.
#[tauri::command]
pub fn write_text_file(
    scope: State<'_, FileScope>,
    path: String,
    contents: String,
) -> Result<(), String> {
    write_granted(&scope, Path::new(&path), &contents)
}

/// Read UTF-8 text from a path chosen in the import dialog.
#[tauri::command]
pub fn read_text_file(scope: State<'_, FileScope>, path: String) -> Result<String, String> {
    read_granted(&scope, Path::new(&path))
}

/// Write notebook JSON (atomically) to a `.graft` file.
#[tauri::command]
pub fn save_notebook(path: String, contents: String) -> Result<(), String> {
    let path = Path::new(&path);
    require_project_file(path)?;
    write_atomic(path, &contents).map_err(|e| e.to_string())?;
    known_projects::remember_project(path);
    Ok(())
}

/// Read notebook JSON from a `.graft` file.
#[tauri::command]
pub fn load_notebook(path: String) -> Result<String, String> {
    let path = Path::new(&path);
    require_project_file(path)?;
    let contents = fs::read_to_string(path).map_err(|e| e.to_string())?;
    known_projects::remember_project(path);
    Ok(contents)
}

/// Default directory for new projects: `<Documents|Home>/Graft`, created if missing.
#[tauri::command]
pub fn default_project_dir() -> Result<String, String> {
    let base = dirs::document_dir()
        .or_else(dirs::home_dir)
        .ok_or("could not resolve a home directory")?;
    let dir = base.join("Graft");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPaths {
    pub project_path: String,
    pub db_path: String,
}

/// A project name must be usable as a file name on every target platform.
fn validate_project_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("project name is empty".into());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("project name cannot be \".\" or \"..\"".into());
    }
    if let Some(c) = trimmed
        .chars()
        .find(|c| FORBIDDEN_NAME_CHARS.contains(c) || c.is_control())
    {
        return Err(format!("project name cannot contain {c:?}"));
    }
    Ok(())
}

fn project_paths(dir: &Path, name: &str) -> (PathBuf, PathBuf) {
    let name = name.trim();
    (
        dir.join(format!("{name}.graft")),
        dir.join(format!("{name}.db")),
    )
}

/// Derive the `.graft` and `.db` paths for a project named `name` in `dir`
/// (creating `dir`). Path joining is done natively so it works on macOS/Windows.
/// Refuses to reuse the path of an existing project, which would otherwise be
/// silently overwritten by the first save.
#[tauri::command]
pub fn create_project_paths(dir: String, name: String) -> Result<ProjectPaths, String> {
    validate_project_name(&name)?;
    let dir = Path::new(&dir);
    let (project_path, db_path) = project_paths(dir, &name);
    if project_path.exists() {
        return Err(format!(
            "a project already exists at {} — open it or choose another name",
            project_path.display()
        ));
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    claude_access::forget_project(&project_path)?;
    Ok(ProjectPaths {
        project_path: project_path.to_string_lossy().into_owned(),
        db_path: db_path.to_string_lossy().into_owned(),
    })
}

/// Whether a file exists at `path`. Only reveals existence (never contents),
/// so the frontend can warn about a moved or deleted database file instead of
/// letting SQLite silently create an empty one in its place.
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("graft-nb-{tag}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_unsafe_project_names() {
        assert!(validate_project_name("analytics").is_ok());
        assert!(validate_project_name("my project 2").is_ok());
        assert!(validate_project_name("  ").is_err());
        assert!(validate_project_name("..").is_err());
        assert!(validate_project_name("../escape").is_err());
        assert!(validate_project_name("a\\b").is_err());
        assert!(validate_project_name("what?").is_err());
    }

    #[test]
    fn refuses_to_overwrite_an_existing_project() {
        let dir = scratch_dir("exists");
        let dir_str = dir.to_string_lossy().into_owned();
        let paths = create_project_paths(dir_str.clone(), "p".into()).unwrap();
        save_notebook(paths.project_path, "{}".into()).unwrap();
        assert!(create_project_paths(dir_str, "p".into()).is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn notebook_commands_only_touch_project_files() {
        let dir = scratch_dir("ext");
        let graft = dir.join("a.GRAFT").to_string_lossy().into_owned();
        let other = dir.join("a.txt").to_string_lossy().into_owned();
        assert!(save_notebook(graft.clone(), "{}".into()).is_ok());
        assert_eq!(load_notebook(graft).unwrap(), "{}");
        assert!(save_notebook(other.clone(), "x".into()).is_err());
        assert!(load_notebook(other).is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn text_files_require_a_dialog_grant() {
        let dir = scratch_dir("grant");
        let file = dir.join("out.sql");
        let scope = FileScope::default();
        assert!(write_granted(&scope, &file, "SELECT 1;").is_err());
        assert!(!file.exists());

        scope.grant(Access::Write, &file);
        write_granted(&scope, &file, "SELECT 1;").unwrap();
        assert!(
            read_granted(&scope, &file).is_err(),
            "write grant is not a read grant"
        );

        scope.grant(Access::Read, &file);
        assert_eq!(read_granted(&scope, &file).unwrap(), "SELECT 1;");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn path_exists_only_reports_files() {
        let dir = scratch_dir("exists-check");
        let file = dir.join("data.db");
        assert!(!path_exists(file.to_string_lossy().into_owned()));
        fs::write(&file, "").unwrap();
        assert!(path_exists(file.to_string_lossy().into_owned()));
        assert!(!path_exists(dir.to_string_lossy().into_owned()));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn atomic_write_replaces_contents_and_leaves_no_temp_file() {
        let dir = scratch_dir("atomic");
        let file = dir.join("n.graft");
        write_atomic(&file, "one").unwrap();
        write_atomic(&file, "two").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "two");
        assert!(!dir.join("n.graft.tmp").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reads_only_the_sql_files_of_a_folder_sorted_by_name() {
        let dir = scratch_dir("sql-folder");
        fs::write(dir.join("002_orders.sql"), "CREATE TABLE orders ();").unwrap();
        fs::write(dir.join("001_users.SQL"), "CREATE TABLE users ();").unwrap();
        fs::write(dir.join("README.md"), "notes").unwrap();
        fs::write(dir.join(".hidden.sql"), "DROP TABLE users;").unwrap();
        fs::create_dir(dir.join("nested.sql")).unwrap();

        let files = sql_files_in(&dir).unwrap();
        let names: Vec<&str> = files.iter().map(|file| file.name.as_str()).collect();
        assert_eq!(names, ["001_users.SQL", "002_orders.sql"]);
        assert_eq!(files[1].contents, "CREATE TABLE orders ();");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn accepts_only_plain_sql_file_names() {
        assert!(require_sql_file_name("001_create_users.sql").is_ok());
        assert!(require_sql_file_name("002_SEED.SQL").is_ok());
        for name in [
            "../escape.sql",
            "sub/file.sql",
            "sub\\file.sql",
            ".hidden.sql",
            "notes.txt",
            "a:b.sql",
        ] {
            assert!(require_sql_file_name(name).is_err(), "{name}");
        }
    }
}
