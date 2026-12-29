//! SSH tunnels to database servers reachable only through a bastion host.
//!
//! Graft runs the system OpenSSH client (`ssh -N -L …`) instead of embedding
//! an SSH library: it reuses the user's keys, agent, `~/.ssh/config` and
//! `known_hosts` exactly as their terminal does, adds no dependency, and ships
//! with macOS and Windows 10+. The client runs in batch mode, so only key or
//! agent authentication works: there is no prompt to answer.
//!
//! One tunnel is opened per (bastion, database host, port) and reused by every
//! connection to that server until the app exits or the `ssh` process dies.

use std::collections::HashMap;
use std::net::TcpListener;
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// The loopback address the local end of every tunnel listens on.
const LOCAL_HOST: &str = "127.0.0.1";
const DEFAULT_SSH_PORT: u16 = 22;
/// How long the tunnel may take to accept connections before Graft gives up.
const TUNNEL_OPEN_TIMEOUT: Duration = Duration::from_secs(15);
const TUNNEL_POLL_INTERVAL: Duration = Duration::from_millis(100);
/// Keeps an idle tunnel alive through NAT and firewalls, and lets `ssh` notice
/// a dead link instead of hanging.
const SERVER_ALIVE_INTERVAL_SECONDS: u32 = 30;

/// The bastion host a server is reached through.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelConfig {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub user: String,
}

fn default_ssh_port() -> u16 {
    DEFAULT_SSH_PORT
}

#[derive(PartialEq, Eq, Hash)]
struct TunnelKey {
    ssh: SshTunnelConfig,
    target_host: String,
    target_port: u16,
}

struct OpenTunnel {
    process: Child,
    local_port: u16,
}

static OPEN_TUNNELS: LazyLock<Mutex<HashMap<TunnelKey, OpenTunnel>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The local address that reaches `target_host:target_port` through `ssh`,
/// opening the tunnel if none is running.
pub async fn local_endpoint(
    ssh: &SshTunnelConfig,
    target_host: &str,
    target_port: u16,
) -> Result<(String, u16), String> {
    let key = TunnelKey {
        ssh: ssh.clone(),
        target_host: target_host.to_owned(),
        target_port,
    };
    let mut tunnels = OPEN_TUNNELS.lock().await;
    if let Some(tunnel) = tunnels.get_mut(&key) {
        if is_running(&mut tunnel.process) {
            return Ok((LOCAL_HOST.to_owned(), tunnel.local_port));
        }
        tunnels.remove(&key);
    }
    let tunnel = open_tunnel(ssh, target_host, target_port).await?;
    let local_port = tunnel.local_port;
    tunnels.insert(key, tunnel);
    Ok((LOCAL_HOST.to_owned(), local_port))
}

/// Stop every tunnel; called when the app exits, so no `ssh` outlives it.
pub fn close_all() {
    if let Ok(mut tunnels) = OPEN_TUNNELS.try_lock() {
        for tunnel in tunnels.values_mut() {
            // A process that already exited has nothing left to stop.
            let _ = tunnel.process.start_kill();
        }
        tunnels.clear();
    }
}

fn is_running(process: &mut Child) -> bool {
    matches!(process.try_wait(), Ok(None))
}

async fn open_tunnel(
    ssh: &SshTunnelConfig,
    target_host: &str,
    target_port: u16,
) -> Result<OpenTunnel, String> {
    let local_port = free_local_port()?;
    let mut process = ssh_command(ssh, local_port, target_host, target_port)
        .spawn()
        .map_err(|error| format!("could not start ssh ({error}): is OpenSSH installed?"))?;

    let deadline = Instant::now() + TUNNEL_OPEN_TIMEOUT;
    loop {
        if let Ok(Some(_)) = process.try_wait() {
            return Err(ssh_failure(&mut process, ssh).await);
        }
        if TcpStream::connect((LOCAL_HOST, local_port)).await.is_ok() {
            return Ok(OpenTunnel {
                process,
                local_port,
            });
        }
        if Instant::now() >= deadline {
            // The tunnel never came up: stop the attempt before reporting it.
            let _ = process.start_kill();
            return Err(format!(
                "the SSH tunnel through {} did not open within {} seconds",
                ssh.host,
                TUNNEL_OPEN_TIMEOUT.as_secs()
            ));
        }
        tokio::time::sleep(TUNNEL_POLL_INTERVAL).await;
    }
}

/// A port nothing listens on right now. Another program could take it before
/// `ssh` binds it; `ExitOnForwardFailure` then makes the attempt fail cleanly.
fn free_local_port() -> Result<u16, String> {
    let listener = TcpListener::bind((LOCAL_HOST, 0)).map_err(|error| error.to_string())?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|error| error.to_string())
}

fn ssh_command(
    ssh: &SshTunnelConfig,
    local_port: u16,
    target_host: &str,
    target_port: u16,
) -> Command {
    let mut command = Command::new("ssh");
    command
        .arg("-N")
        .arg("-L")
        .arg(format!(
            "{LOCAL_HOST}:{local_port}:{target_host}:{target_port}"
        ))
        .arg("-p")
        .arg(ssh.port.to_string())
        .args(["-o", "BatchMode=yes"])
        .args(["-o", "ExitOnForwardFailure=yes"])
        // Trust a bastion on first use, like answering "yes" in a terminal; a
        // host key that later changes is still refused.
        .args(["-o", "StrictHostKeyChecking=accept-new"])
        .arg("-o")
        .arg(format!(
            "ServerAliveInterval={SERVER_ALIVE_INTERVAL_SECONDS}"
        ))
        .arg(format!("{}@{}", ssh.user, ssh.host))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_console_window(&mut command);
    command
}

#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    /// `CREATE_NO_WINDOW`: no console flashes up when the GUI app starts ssh.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console_window(_command: &mut Command) {}

/// What `ssh` printed before exiting, as the error to show.
async fn ssh_failure(process: &mut Child, ssh: &SshTunnelConfig) -> String {
    let mut message = String::new();
    if let Some(stderr) = process.stderr.as_mut() {
        // Unreadable output still leaves the generic message below.
        let _ = stderr.read_to_string(&mut message).await;
    }
    let message = message.trim();
    if message.is_empty() {
        format!("the SSH tunnel through {} closed at once", ssh.host)
    } else {
        format!("SSH tunnel through {}: {message}", ssh.host)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_free_local_port() {
        let port = free_local_port().unwrap();
        assert!(TcpListener::bind((LOCAL_HOST, port)).is_ok());
    }

    #[test]
    fn builds_a_batch_mode_forward() {
        let ssh = SshTunnelConfig {
            host: "bastion.example".into(),
            port: 2222,
            user: "deploy".into(),
        };
        let command = ssh_command(&ssh, 40000, "db.internal", 5432);
        let arguments: Vec<String> = command
            .as_std()
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert!(arguments.contains(&"127.0.0.1:40000:db.internal:5432".to_owned()));
        assert!(arguments.contains(&"BatchMode=yes".to_owned()));
        assert_eq!(arguments.last().unwrap(), "deploy@bastion.example");
    }

    /// Runs only with `GRAFT_TEST_SSH=user@host[:port]` and key access to that
    /// host, which forwards to its own port 22.
    #[tokio::test]
    async fn opens_and_reuses_a_tunnel() {
        let Ok(target) = std::env::var("GRAFT_TEST_SSH") else {
            return;
        };
        let (user, address) = target.split_once('@').unwrap();
        let (host, port) = address.split_once(':').unwrap_or((address, "22"));
        let ssh = SshTunnelConfig {
            host: host.into(),
            port: port.parse().unwrap(),
            user: user.into(),
        };
        let first = local_endpoint(&ssh, "127.0.0.1", 22).await.unwrap();
        let second = local_endpoint(&ssh, "127.0.0.1", 22).await.unwrap();
        assert_eq!(first, second, "the open tunnel is reused");
        assert!(TcpStream::connect((first.0.as_str(), first.1))
            .await
            .is_ok());

        let unknown_user = SshTunnelConfig {
            user: "graft-nobody".into(),
            ..ssh
        };
        let error = local_endpoint(&unknown_user, "127.0.0.1", 22)
            .await
            .unwrap_err();
        assert!(error.contains("SSH tunnel"), "{error}");
        close_all();
    }
}
