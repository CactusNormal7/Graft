//! Shared helpers for the integration tests that need a real server.

use super::{ServerConnection, SslMode};

/// Server described by `variable` as `host:port:database:user:password`, or
/// `None` when the variable is unset (the test is then skipped).
pub fn server_from_env(variable: &str) -> Option<(ServerConnection, String)> {
    let spec = std::env::var(variable).ok()?;
    let parts: Vec<&str> = spec.splitn(5, ':').collect();
    let [host, port, database, user, password] = parts[..] else {
        panic!("{variable} must be host:port:database:user:password");
    };
    let server = ServerConnection {
        host: host.into(),
        port: port.parse().expect("port"),
        database: database.into(),
        user: user.into(),
        ssl_mode: SslMode::Prefer,
        credential_id: None,
        ssh: None,
    };
    Some((server, password.into()))
}
