//! Who may do what on the database's tables: its roles (PostgreSQL) or
//! accounts (MySQL, MariaDB), which ones they inherit from, and the
//! privileges granted to each. The grants are listed where they were made;
//! the frontend (`src/domain/access.ts`) works out what each role ends up
//! with and why.
//!
//! Reading needs no special privilege: an account that may not read the
//! server's own tables gets what concerns itself, and a note saying so.

use serde::{Deserialize, Serialize};

use super::{mysql_access, postgres_access, ConnectionConfig};

/// A role or an account. PostgreSQL has a single kind of them, and calls
/// "user" one that may log in.
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct RoleInfo {
    /// Unique name: the role's on PostgreSQL, `user@host` on MySQL and
    /// MariaDB (whose roles have an empty host).
    pub id: String,
    pub name: String,
    /// Where the account connects from (`%`: anywhere); absent on PostgreSQL.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    pub kind: RoleKind,
    /// May open a connection to this database.
    pub can_login: bool,
    /// Every privilege is theirs (PostgreSQL superuser), or theirs to give (MySQL).
    pub is_admin: bool,
    /// Created by the server for itself, not by a person.
    pub is_system: bool,
    /// Owns something in this database (PostgreSQL): dropping the role must
    /// hand it over first.
    pub owns_objects: bool,
    /// Holds rights on something in this database (PostgreSQL): they must be
    /// taken back before the role is dropped.
    pub holds_grants: bool,
    /// The other databases where it owns or may use something (PostgreSQL):
    /// it can't be dropped before that is undone there.
    pub other_databases: Vec<String>,
}

#[derive(Serialize, Debug, Default, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum AccessServer {
    #[default]
    Postgres,
    Mysql,
    Mariadb,
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum RoleKind {
    User,
    Role,
    /// `PUBLIC`: what it is granted, every role has.
    Everyone,
}

/// `member` was granted `role`, and so may use its privileges.
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct RoleMembership {
    pub role: String,
    pub member: String,
    /// Whether they apply without a `SET ROLE` first.
    pub is_automatic: bool,
}

/// A table or view, with what giving access to it involves.
#[derive(Serialize, Debug, PartialEq)]
pub struct SecuredTable {
    /// As in [`super::TableInfo::name`].
    pub name: String,
    /// "table" or "view".
    pub kind: String,
    /// PostgreSQL only, like `schema` and `sequences`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    /// The sequences its `serial` columns draw from: inserting needs them too.
    pub sequences: Vec<SecuredObject>,
}

/// A PostgreSQL schema or sequence, and the roles granted `USAGE` on it.
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct SecuredObject {
    pub name: String,
    pub owner: String,
    pub users: Vec<String>,
}

/// A privilege granted on one table.
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct TableGrant {
    pub role: String,
    pub table: String,
    /// As SQL spells it: `SELECT`, `CREATE VIEW`…
    pub privilege: String,
    /// The only columns it covers; absent for the whole table.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
    /// Whether the role may grant it to others.
    pub is_grantable: bool,
    /// Who granted it (PostgreSQL): only they, or by acting as them, can take
    /// it back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grantor: Option<String>,
}

/// A MySQL privilege granted on the whole database, or the whole server.
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct WideGrant {
    pub role: String,
    pub level: GrantLevel,
    pub privilege: String,
    pub is_grantable: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum GrantLevel {
    Database,
    Server,
}

#[derive(Serialize, Debug, Default)]
pub struct DatabaseAccess {
    pub server: AccessServer,
    /// The role Graft is connected as.
    pub current_role: String,
    pub roles: Vec<RoleInfo>,
    pub memberships: Vec<RoleMembership>,
    pub tables: Vec<SecuredTable>,
    pub schemas: Vec<SecuredObject>,
    pub table_grants: Vec<TableGrant>,
    pub wide_grants: Vec<WideGrant>,
    /// What this reading leaves out, for the user.
    pub notes: Vec<String>,
}

/// Read who may do what on the database. `None` for SQLite, which has no users.
#[tauri::command]
pub async fn read_access(connection: ConnectionConfig) -> Result<Option<DatabaseAccess>, String> {
    match connection {
        ConnectionConfig::Sqlite { .. } => Ok(None),
        ConnectionConfig::Postgres(server) => {
            let password = server.resolve_password(None)?;
            postgres_access::read(&server, password.as_deref())
                .await
                .map(Some)
        }
        ConnectionConfig::Mysql(server) => {
            let password = server.resolve_password(None)?;
            mysql_access::read(&server, password.as_deref())
                .await
                .map(Some)
        }
    }
}

/// The account whose password changes.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PasswordTarget {
    pub name: String,
    /// MySQL only.
    pub host: Option<String>,
    /// Let a locked MySQL account connect again.
    pub is_unlocked: bool,
}

/// Set an account's password, on a connection of its own: typed in a dialog,
/// it never enters a block, the project file or the run history.
#[tauri::command]
pub async fn set_role_password(
    connection: ConnectionConfig,
    target: PasswordTarget,
    new_password: String,
) -> Result<(), String> {
    if new_password.is_empty() {
        return Err("Enter a password.".into());
    }
    match connection {
        ConnectionConfig::Sqlite { .. } => Err("SQLite has no users.".into()),
        ConnectionConfig::Postgres(server) => {
            let password = server.resolve_password(None)?;
            postgres_access::set_password(&server, password.as_deref(), &target, &new_password)
                .await
        }
        ConnectionConfig::Mysql(server) => {
            let password = server.resolve_password(None)?;
            mysql_access::set_password(&server, password.as_deref(), &target, &new_password).await
        }
    }
}

/// Against real servers: each builds roles that reach one table in different
/// ways, reads them back, then drops them.
#[cfg(test)]
mod tests {
    use super::super::test_support::server_from_env;
    use super::super::{mysql, postgres, ServerConnection};
    use super::*;

    const MAX_ROWS: usize = 10;

    fn has_grant(access: &DatabaseAccess, role: &str, table: &str, privilege: &str) -> bool {
        access
            .table_grants
            .iter()
            .any(|grant| grant.role == role && grant.table == table && grant.privilege == privilege)
    }

    fn is_automatic_member(access: &DatabaseAccess, member: &str, role: &str) -> Option<bool> {
        let mut memberships = access.memberships.iter();
        memberships
            .find(|membership| membership.member == member && membership.role == role)
            .map(|membership| membership.is_automatic)
    }

    #[tokio::test]
    async fn reads_postgres_access_and_sets_a_password() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let mut setup = postgres::connect(&server, Some(&password)).await.unwrap();
        let cleanup = "DROP SCHEMA IF EXISTS graft_access CASCADE; \
             DROP ROLE IF EXISTS \"graft Reader's\", graft_access_user;";
        let script = format!(
            "{cleanup} \
             CREATE SCHEMA graft_access; CREATE TABLE graft_access.t (id serial, a int, b int); \
             CREATE TABLE graft_access.\"dotted.name\" (id int); \
             CREATE ROLE \"graft Reader's\"; CREATE ROLE graft_access_user LOGIN; \
             GRANT USAGE ON SCHEMA graft_access TO \"graft Reader's\"; \
             GRANT SELECT ON graft_access.t TO \"graft Reader's\"; \
             GRANT UPDATE (a, b) ON graft_access.t TO graft_access_user; \
             GRANT DELETE ON graft_access.t TO PUBLIC; \
             GRANT \"graft Reader's\" TO graft_access_user;"
        );
        postgres::run_on(&mut setup, &script, MAX_ROWS)
            .await
            .unwrap();

        let access = postgres_access::read(&server, Some(&password))
            .await
            .unwrap();
        let role = |id: &str| access.roles.iter().find(|role| role.id == id).unwrap();
        assert_eq!(access.current_role, server.user);
        assert!(role("graft_access_user").can_login && !role("graft Reader's").can_login);
        assert!(role("graft_access_user").holds_grants && !role("graft_access_user").owns_objects);
        assert!(role("graft_access_user").other_databases.is_empty());
        assert!(role("pg_read_all_data").is_system);
        assert_eq!(
            is_automatic_member(&access, "graft_access_user", "graft Reader's"),
            Some(true)
        );
        assert!(has_grant(
            &access,
            "graft Reader's",
            "graft_access.t",
            "SELECT"
        ));
        assert!(has_grant(&access, "", "graft_access.t", "DELETE"));
        assert!(!has_grant(
            &access,
            "graft_access_user",
            "graft_access.t",
            "SELECT"
        ));
        let on_columns = access
            .table_grants
            .iter()
            .find(|grant| grant.role == "graft_access_user" && grant.privilege == "UPDATE")
            .unwrap();
        assert_eq!(
            on_columns.columns,
            Some(vec!["a".to_owned(), "b".to_owned()])
        );
        let table = access
            .tables
            .iter()
            .find(|table| table.name == "graft_access.t")
            .unwrap();
        assert_eq!(table.sequences[0].name, "graft_access.t_id_seq");
        let schema = access
            .schemas
            .iter()
            .find(|schema| schema.name == "graft_access")
            .unwrap();
        assert!(schema.users.contains(&"graft Reader's".to_owned()));

        let target = PasswordTarget {
            name: "graft_access_user".into(),
            host: None,
            is_unlocked: false,
        };
        let new_password = "it's a \\ sécret";
        postgres_access::set_password(&server, Some(&password), &target, new_password)
            .await
            .unwrap();
        let as_user = ServerConnection {
            user: target.name,
            ..server
        };
        postgres::connect(&as_user, Some(new_password))
            .await
            .unwrap();
        postgres::run_on(&mut setup, cleanup, MAX_ROWS)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn reads_mysql_access_and_sets_a_password() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_MYSQL") else {
            return;
        };
        let mut setup = mysql::connect(&server, Some(&password)).await.unwrap();
        // CI's test account may not create others.
        let can_create = mysql::run_on(&mut setup, "CREATE ROLE IF NOT EXISTS graft_reader", 1);
        if can_create.await.is_err() {
            return;
        }
        let cleanup = [
            "DROP TABLE IF EXISTS graft_access",
            "DROP USER IF EXISTS 'graft it''s'@'%', 'graft it''s'@'10.0.0.%'",
            "DROP ROLE IF EXISTS graft_reader, graft_nested",
        ];
        let script = [
            "CREATE TABLE graft_access (id INT, a INT)",
            "CREATE ROLE graft_reader",
            "CREATE ROLE graft_nested",
            "CREATE USER 'graft it''s'@'%' ACCOUNT LOCK",
            "CREATE USER 'graft it''s'@'10.0.0.%' ACCOUNT LOCK",
            "GRANT SELECT ON graft_access TO graft_reader",
            "GRANT graft_reader TO graft_nested",
            "GRANT graft_nested TO 'graft it''s'@'%'",
            "GRANT UPDATE (a) ON graft_access TO 'graft it''s'@'%' WITH GRANT OPTION",
        ];
        for statement in cleanup.iter().chain(&script) {
            mysql::run_on(&mut setup, statement, MAX_ROWS)
                .await
                .unwrap();
        }

        let access = mysql_access::read(&server, Some(&password)).await.unwrap();
        let user = "graft it's@%";
        let role_id = |name: &str| match access.server {
            AccessServer::Mariadb => format!("{name}@"),
            _ => format!("{name}@%"),
        };
        let role = |id: &str| access.roles.iter().find(|role| role.id == id).unwrap();
        assert!(role(&access.current_role).is_admin);
        assert_eq!(role(&role_id("graft_reader")).kind, RoleKind::Role);
        assert_eq!(role(user).kind, RoleKind::User);
        assert!(!role(user).can_login);
        assert!(access
            .roles
            .iter()
            .any(|role| role.id == "graft it's@10.0.0.%"));
        assert!(has_grant(
            &access,
            &role_id("graft_reader"),
            "graft_access",
            "SELECT"
        ));
        let on_column = access
            .table_grants
            .iter()
            .find(|grant| grant.role == user && grant.privilege == "UPDATE")
            .unwrap();
        assert!(on_column.columns.is_some() && on_column.is_grantable);
        // What a role inherits is not its own grant.
        assert!(!has_grant(
            &access,
            &role_id("graft_nested"),
            "graft_access",
            "SELECT"
        ));
        assert_eq!(
            is_automatic_member(&access, user, &role_id("graft_nested")),
            Some(false)
        );
        assert_eq!(
            is_automatic_member(&access, &role_id("graft_nested"), &role_id("graft_reader")),
            Some(true)
        );

        let target = PasswordTarget {
            name: "graft it's".into(),
            host: Some("%".into()),
            is_unlocked: true,
        };
        let new_password = "it's a \\ sécret";
        mysql_access::set_password(&server, Some(&password), &target, new_password)
            .await
            .unwrap();

        // Without access to the system tables: its own rights, its role's apart.
        let as_user = ServerConnection {
            user: target.name,
            ..server
        };
        let own = mysql_access::read(&as_user, Some(new_password))
            .await
            .unwrap();
        assert_eq!(own.notes.len(), 1);
        assert_eq!(own.current_role, user);
        assert!(has_grant(&own, user, "graft_access", "UPDATE"));
        assert!(!has_grant(&own, user, "graft_access", "SELECT"));
        assert!(has_grant(
            &own,
            &role_id("graft_nested"),
            "graft_access",
            "SELECT"
        ));
        for statement in cleanup {
            mysql::run_on(&mut setup, statement, MAX_ROWS)
                .await
                .unwrap();
        }
    }
}
