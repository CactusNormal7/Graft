//! `graft-mcp [project.graft…]`: the Graft MCP server, for Claude Desktop or
//! Claude Code to start. Given projects, it reads only those; given none (as
//! "Install in Claude Desktop" sets it up), the projects opened in Graft.
//! Stdout carries the protocol: messages for people go to stderr.

use std::path::PathBuf;
use std::process::ExitCode;

use graft_lib::mcp::ProjectScope;

#[tokio::main]
async fn main() -> ExitCode {
    let given: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let scope = if given.is_empty() {
        let Some(known_projects) = graft_lib::known_projects::default_path() else {
            eprintln!("graft-mcp: no user data directory to find the projects opened in Graft.");
            return ExitCode::FAILURE;
        };
        ProjectScope::OpenedInGraft(known_projects)
    } else {
        ProjectScope::Given(given)
    };
    match graft_lib::mcp::serve_stdio(scope).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("graft-mcp: {error}");
            ExitCode::FAILURE
        }
    }
}
