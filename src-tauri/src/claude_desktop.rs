//! "Install in Claude Desktop": add the `graft-mcp` server shipped with the
//! app to Claude Desktop's configuration (`claude_desktop_config.json`).
//!
//! The entry has no arguments, so the server serves the projects opened in
//! Graft (`known_projects`). The config lives in `dirs::config_dir()/Claude`:
//! `~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on
//! Windows.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::notebook::write_atomic;

const CONFIG_FILE: &str = "claude_desktop_config.json";
/// Graft's key under `mcpServers`.
const SERVER_KEY: &str = "graft";
const MCP_EXECUTABLE: &str = if cfg!(windows) {
    "graft-mcp.exe"
} else {
    "graft-mcp"
};

/// Register `graft-mcp` in Claude Desktop; returns the config file written.
#[tauri::command]
pub fn install_in_claude_desktop() -> Result<String, String> {
    let config = config_path()?;
    install(&config, &mcp_executable()?)?;
    Ok(config.to_string_lossy().into_owned())
}

/// Add (or replace) Graft's entry in a Claude Desktop config, keeping every
/// other setting and server. A file that is not a JSON object is refused
/// rather than overwritten.
fn merge_config(existing: Option<&str>, command: &str) -> Result<String, String> {
    let mut root = match existing.map(str::trim).filter(|text| !text.is_empty()) {
        None => Map::new(),
        Some(text) => match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(root)) => root,
            Ok(_) => {
                return Err(format!(
                    "{CONFIG_FILE} is not a JSON object: fix it by hand first."
                ))
            }
            Err(error) => {
                return Err(format!(
                    "{CONFIG_FILE} is not valid JSON ({error}): fix it by hand first."
                ))
            }
        },
    };
    let servers = root
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("\"mcpServers\" in {CONFIG_FILE} is not an object."))?;
    servers.insert(SERVER_KEY.into(), json!({ "command": command, "args": [] }));
    serde_json::to_string_pretty(&Value::Object(root)).map_err(|error| error.to_string())
}

fn config_path() -> Result<PathBuf, String> {
    Ok(dirs::config_dir()
        .ok_or("No configuration directory for this user.")?
        .join("Claude")
        .join(CONFIG_FILE))
}

/// The server sits next to the app executable: Tauri installs `externalBin`
/// sidecars there, and `cargo build` puts both in `target/<profile>/`.
fn mcp_executable() -> Result<PathBuf, String> {
    let app = std::env::current_exe().map_err(|error| error.to_string())?;
    let server = app
        .parent()
        .ok_or("The app executable has no folder.")?
        .join(MCP_EXECUTABLE);
    if server.is_file() {
        return Ok(server);
    }
    Err(format!(
        "{} is not next to Graft. In development, build it first: \
         cargo build --bin graft-mcp (in src-tauri/).",
        server.display()
    ))
}

fn install(config: &Path, command: &Path) -> Result<(), String> {
    let existing = match fs::read_to_string(config) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("{}: {error}", config.display())),
    };
    let merged = merge_config(existing.as_deref(), &command.to_string_lossy())?;
    if let Some(directory) = config.parent() {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    if let Some(previous) = &existing {
        // The user's previous file stays next to it, should anything surprise them.
        fs::write(config.with_extension("json.bak"), previous)
            .map_err(|error| error.to_string())?;
    }
    write_atomic(config, &merged).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_graft_and_keeps_everything_else() {
        let existing = r#"{"mcpServers": {"other": {"command": "x"}}, "theme": "dark"}"#;
        let merged: Value =
            serde_json::from_str(&merge_config(Some(existing), "/apps/graft-mcp").unwrap())
                .unwrap();
        assert_eq!(
            merged["mcpServers"]["graft"],
            json!({ "command": "/apps/graft-mcp", "args": [] })
        );
        assert_eq!(merged["mcpServers"]["other"]["command"], json!("x"));
        assert_eq!(merged["theme"], json!("dark"));

        let fresh: Value =
            serde_json::from_str(&merge_config(None, "C:\\Graft\\graft-mcp.exe").unwrap()).unwrap();
        assert_eq!(
            fresh["mcpServers"]["graft"]["command"],
            json!("C:\\Graft\\graft-mcp.exe")
        );
        assert!(merge_config(Some("  "), "x").is_ok());
    }

    #[test]
    fn refuses_files_it_does_not_understand() {
        assert!(merge_config(Some("[1, 2]"), "x").is_err());
        assert!(merge_config(Some("{ not json"), "x").is_err());
        assert!(merge_config(Some(r#"{"mcpServers": []}"#), "x").is_err());
    }

    #[test]
    fn installs_with_a_backup_of_the_previous_file() {
        let directory = std::env::temp_dir().join(format!("graft-claude-{}", std::process::id()));
        let config = directory.join("Claude").join(CONFIG_FILE);
        install(&config, Path::new("/apps/graft-mcp")).unwrap();
        assert!(
            !config.with_extension("json.bak").exists(),
            "nothing to back up the first time"
        );
        install(&config, Path::new("/apps/v2/graft-mcp")).unwrap();
        let backup = fs::read_to_string(config.with_extension("json.bak")).unwrap();
        assert!(backup.contains("/apps/graft-mcp"));
        assert!(fs::read_to_string(&config)
            .unwrap()
            .contains("/apps/v2/graft-mcp"));
        fs::remove_dir_all(&directory).ok();
    }
}
