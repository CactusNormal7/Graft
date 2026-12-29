//! Whether two connections may reach the same server. The app tells
//! connections apart by user and database (`ServerConnection::is_same_target`);
//! what protects a production server from Claude must not: another user,
//! another database or another way to write `localhost` is still that server.
//!
//! Names are compared, not resolved: another DNS name or another address of
//! the same machine is not recognised.

use std::net::{IpAddr, Ipv4Addr};

use super::{ConnectionConfig, ServerConnection};

const LOOPBACK: &str = "localhost";

impl ConnectionConfig {
    /// Same engine, machine and port, whatever the user and the database.
    pub fn may_share_server(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Postgres(server), Self::Postgres(other))
            | (Self::Mysql(server), Self::Mysql(other)) => {
                server.port == other.port && machine_of(server) == machine_of(other)
            }
            _ => false,
        }
    }
}

/// The machine a connection ends on. Behind a bastion, a loopback address is
/// the bastion itself; any other name is taken for the same machine whatever
/// the bastion, which may only be another way in.
fn machine_of(server: &ServerConnection) -> String {
    let host = normalized_host(&server.host);
    match &server.ssh {
        Some(bastion) if host == LOOPBACK => {
            let address = bastion.host.rsplit('@').next().unwrap_or_default();
            normalized_host(address)
        }
        _ => host,
    }
}

fn normalized_host(host: &str) -> String {
    let host = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_lowercase();
    if is_loopback(&host) {
        return LOOPBACK.into();
    }
    match address_of(&host) {
        Some(address) => address.to_string(),
        None => host,
    }
}

fn is_loopback(host: &str) -> bool {
    // No host, or a socket's path: the drivers look on this machine.
    let is_local_name = host.is_empty()
        || host.starts_with('/')
        || host.ends_with(".localhost")
        || ["localhost", "localhost.localdomain", "ip6-localhost"].contains(&host);
    // The unspecified address (0.0.0.0) reaches this machine too.
    is_local_name
        || address_of(host).is_some_and(|address| address.is_loopback() || address.is_unspecified())
}

fn address_of(host: &str) -> Option<IpAddr> {
    match host.parse::<IpAddr>() {
        Ok(address) => Some(address.to_canonical()),
        Err(_) => short_ipv4(host).map(IpAddr::V4),
    }
}

/// `127.1`, `0x7f000001`, `2130706433`: forms of an IPv4 address that systems
/// still resolve. The last part fills the bytes the others leave.
fn short_ipv4(host: &str) -> Option<Ipv4Addr> {
    let parts = host
        .split('.')
        .map(parse_c_number)
        .collect::<Option<Vec<u32>>>()?;
    let (last, first) = parts.split_last()?;
    if first.len() > 3 || first.iter().any(|part| *part > 255) {
        return None;
    }
    let free_bits = 8 * (4 - first.len());
    if u64::from(*last) >= 1 << free_bits {
        return None;
    }
    let high = first
        .iter()
        .enumerate()
        .fold(0, |bits, (index, part)| bits | (part << (24 - 8 * index)));
    Some(Ipv4Addr::from(high | last))
}

/// Decimal, `0x` hexadecimal or `0` octal, as C reads them.
fn parse_c_number(text: &str) -> Option<u32> {
    if let Some(digits) = text.strip_prefix("0x") {
        return u32::from_str_radix(digits, 16).ok();
    }
    let is_octal = text.len() > 1 && text.starts_with('0');
    u32::from_str_radix(text, if is_octal { 8 } else { 10 }).ok()
}

#[cfg(test)]
mod tests {
    use super::super::SshTunnelConfig;
    use super::*;

    fn server(host: &str, bastion: Option<&str>) -> ServerConnection {
        ServerConnection {
            host: host.into(),
            port: 5432,
            database: "app".into(),
            user: "me".into(),
            ssl_mode: Default::default(),
            credential_id: None,
            ssh: bastion.map(|host| SshTunnelConfig {
                host: host.into(),
                port: 22,
                user: "me".into(),
            }),
        }
    }

    fn share(first: ServerConnection, second: ServerConnection) -> bool {
        ConnectionConfig::Postgres(first).may_share_server(&ConnectionConfig::Postgres(second))
    }

    #[test]
    fn ignores_the_user_and_the_database() {
        let other = ServerConnection {
            database: "postgres".into(),
            user: "root".into(),
            ..server("db", None)
        };
        assert!(share(server("db", None), other.clone()));
        let other_port = ServerConnection {
            port: 5433,
            ..server("db", None)
        };
        assert!(!share(server("db", None), other_port));
        assert!(!ConnectionConfig::Postgres(server("db", None))
            .may_share_server(&ConnectionConfig::Mysql(other)));
    }

    #[test]
    fn knows_the_ways_to_write_a_host() {
        for loopback in [
            " LocalHost. ",
            "127.0.0.1",
            "127.0.0.2",
            "127.1",
            "2130706433",
            "0x7f.1",
            "0177.0.0.1",
            "::1",
            "[::1]",
            "::ffff:127.0.0.1",
            "0.0.0.0",
            "app.localhost",
            "/var/run/postgresql",
            "",
        ] {
            assert!(
                share(server("localhost", None), server(loopback, None)),
                "{loopback:?}"
            );
        }
        assert!(share(
            server("DB.internal.", None),
            server(" db.internal", None)
        ));
        assert!(share(server("10.0.0.5", None), server("10.5", None)));
        for other in [
            "db",
            "10.0.0.5",
            "1270.1",
            "localhost.example.com",
            "127.0.0.1.example.com",
        ] {
            assert!(
                !share(server("localhost", None), server(other, None)),
                "{other}"
            );
        }
    }

    #[test]
    fn takes_a_loopback_behind_a_bastion_for_the_bastion() {
        let behind = |bastion| server("127.0.0.1", Some(bastion));
        assert!(share(behind("gate"), server("localhost", Some("Gate."))));
        assert!(share(behind("gate"), server("localhost", Some("me@gate"))));
        assert!(!share(behind("gate"), behind("other-gate")));
        assert!(!share(behind("gate"), server("localhost", None)));
        assert!(share(behind("gate"), server("gate", None)));
        assert!(share(
            server("db", Some("gate")),
            server("db", Some("other-gate"))
        ));
        assert!(share(server("db", Some("gate")), server("db", None)));
    }
}
