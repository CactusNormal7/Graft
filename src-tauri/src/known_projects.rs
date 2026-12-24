//! Projects opened in Graft on this machine, kept in
//! `<user data dir>/Graft/projects.json`.
//!
//! The app records every `.graft` it opens or saves; `graft-mcp` started
//! without arguments (as "Install in Claude Desktop" sets it up) serves these
//! projects and nothing else, so Claude never reaches a path it made up.
//! A project deleted since is skipped, not reported as an error.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::notebook::write_atomic;

#[derive(Serialize, Deserialize, Default, Debug, PartialEq)]
pub struct KnownProjects {
    #[serde(default)]
    projects: Vec<PathBuf>,
}

pub fn default_path() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("Graft").join("projects.json"))
}

impl KnownProjects {
    /// The list saved in `file`; empty when there is none yet.
    pub fn load(file: &Path) -> Result<Self, String> {
        match fs::read_to_string(file) {
            Ok(json) => {
                serde_json::from_str(&json).map_err(|error| format!("{}: {error}", file.display()))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(format!("{}: {error}", file.display())),
        }
    }

    pub fn save(&self, file: &Path) -> Result<(), String> {
        if let Some(directory) = file.parent() {
            fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        }
        let json = serde_json::to_string_pretty(self).map_err(|error| error.to_string())?;
        write_atomic(file, &json).map_err(|error| error.to_string())
    }

    /// Add `project`; false when it was already known.
    pub fn remember(&mut self, project: &Path) -> bool {
        if self.projects.iter().any(|known| known == project) {
            return false;
        }
        self.projects.push(project.to_path_buf());
        true
    }

    /// The known projects whose file still exists.
    pub fn existing(&self) -> Vec<PathBuf> {
        self.projects
            .iter()
            .filter(|path| path.is_file())
            .cloned()
            .collect()
    }
}

/// Record a project the app opened or saved. Only Claude's access depends on
/// it, so a failure is logged rather than failing the open or the save.
pub fn remember_project(project: &Path) {
    let Some(file) = default_path() else {
        return;
    };
    let project = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    let result = KnownProjects::load(&file).and_then(|mut known| {
        if known.remember(&project) {
            known.save(&file)
        } else {
            Ok(())
        }
    });
    if let Err(error) = result {
        eprintln!("Could not record {} for Claude: {error}", project.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_each_project_once_and_skips_deleted_ones() {
        let directory = std::env::temp_dir().join(format!("graft-known-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let file = directory.join("projects.json");
        let shop = directory.join("shop.graft");
        fs::write(&shop, "{}").unwrap();

        let mut known = KnownProjects::load(&file).unwrap();
        assert!(known.remember(&shop));
        assert!(!known.remember(&shop), "already known");
        assert!(known.remember(&directory.join("deleted.graft")));
        known.save(&file).unwrap();

        let reloaded = KnownProjects::load(&file).unwrap();
        assert_eq!(reloaded, known);
        assert_eq!(reloaded.existing(), [shop]);
        fs::remove_dir_all(&directory).ok();
    }
}
