//! `graft-mcp <project.graft>…`: the Graft MCP server, for Claude Desktop or
//! Claude Code to start. Only the projects given here can be read.
//! Stdout carries the protocol: messages for people go to stderr.

use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage: graft-mcp <project.graft>…";

#[tokio::main]
async fn main() -> ExitCode {
    let projects: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    if projects.is_empty() {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    }
    match graft_lib::mcp::serve_stdio(projects).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("graft-mcp: {error}");
            ExitCode::FAILURE
        }
    }
}
