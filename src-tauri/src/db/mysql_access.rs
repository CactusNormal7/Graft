//! Accounts, roles and privileges of a MySQL or MariaDB server, as they bear
//! on the connection's database.
//!
//! They are read from the `mysql` system tables rather than from
//! `information_schema`, where MariaDB mixes what a role was granted with what
//! it inherits. An account that may not read them gets its own grants, from
//! `SHOW GRANTS`.

use std::collections::{BTreeSet, HashMap, HashSet};

use sqlx::mysql::{MySqlConnection, MySqlRow};
use sqlx::{Column, Connection, Executor, Row};

use super::access::{
    AccessServer, DatabaseAccess, GrantLevel, PasswordTarget, RoleInfo, RoleKind, RoleMembership,
    SecuredTable, TableGrant, WideGrant,
};
use super::mysql::connect;
use super::mysql_grants::{parse_grant, GrantScope, ParsedGrant};
use super::ServerConnection;

/// The privileges that bear on a table, as SQL spells them.
pub(super) const TABLE_PRIVILEGES: [&str; 12] = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "TRIGGER",
    "CREATE VIEW",
    "SHOW VIEW",
];

/// The accounts the servers create for their own use.
const SYSTEM_ACCOUNTS: [&str; 4] = [
    "mysql.sys",
    "mysql.session",
    "mysql.infoschema",
    "mariadb.sys",
];

/// The name and empty host of MariaDB's `PUBLIC` (10.11+).
const EVERYONE: &str = "PUBLIC";

pub(super) async fn read(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<DatabaseAccess, String> {
    let mut connection = connect(server, password).await?;
    let access = read_on(&mut connection).await;
    // The answer is already read.
    let _ = connection.close().await;
    access.map_err(|error| error.to_string())
}

async fn read_on(connection: &mut MySqlConnection) -> Result<DatabaseAccess, sqlx::Error> {
    let session = connection
        .fetch_one("SELECT CURRENT_USER() AS account, DATABASE() AS db, VERSION() AS version")
        .await?;
    let current_role = text(&session, "account");
    let database = text(&session, "db");
    let is_mariadb = text(&session, "version")
        .to_ascii_lowercase()
        .contains("mariadb");
    let tables = read_tables(connection).await?;

    let server = if is_mariadb {
        AccessServer::Mariadb
    } else {
        AccessServer::Mysql
    };
    let accounts = if is_mariadb {
        read_mariadb_accounts(connection).await
    } else {
        read_mysql_accounts(connection).await
    };
    let (Ok(accounts), Ok((table_grants, database_grants))) =
        (accounts, read_grants(connection, &database).await)
    else {
        let own_access = read_own_access(connection, current_role, &database, tables, server);
        return own_access.await;
    };
    let mut access = DatabaseAccess {
        server,
        current_role,
        tables,
        table_grants,
        ..accounts
    };
    access.wide_grants.extend(database_grants);
    if !is_mariadb {
        access.notes.extend(mandatory_roles_note(connection).await);
    }
    Ok(access)
}

/// A column's text, whatever type the server gives it; empty for NULL.
fn text(row: &MySqlRow, column: &str) -> String {
    row.try_get_unchecked::<Option<Vec<u8>>, _>(column)
        .ok()
        .flatten()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

fn is_yes(row: &MySqlRow, column: &str) -> bool {
    matches!(text(row, column).as_str(), "Y" | "1")
}

/// How `CURRENT_USER()` writes an account; a role has no host on MariaDB.
fn account_id(name: &str, host: &str) -> String {
    format!("{name}@{host}")
}

/// `user@host` → its parts. A user name may hold an `@`, a host may not.
fn split_account(id: &str) -> (&str, &str) {
    id.rsplit_once('@').unwrap_or((id, ""))
}

async fn read_tables(connection: &mut MySqlConnection) -> Result<Vec<SecuredTable>, sqlx::Error> {
    let rows = connection
        .fetch_all(
            "SELECT TABLE_NAME AS name, TABLE_TYPE LIKE '%VIEW' AS is_view \
             FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME",
        )
        .await?;
    Ok(rows
        .iter()
        .map(|row| SecuredTable {
            name: text(row, "name"),
            kind: if is_yes(row, "is_view") {
                "view"
            } else {
                "table"
            }
            .into(),
            owner: None,
            schema: None,
            sequences: Vec::new(),
        })
        .collect())
}

/// The privileges a `mysql.user` or `mysql.db` row says yes to, from its
/// `Select_priv`, `Create_view_priv`… columns.
fn privileges_in(row: &MySqlRow) -> Vec<&'static str> {
    TABLE_PRIVILEGES
        .into_iter()
        .filter(|privilege| {
            let column = format!("{}_priv", privilege.replace(' ', "_"));
            row.columns()
                .iter()
                .find(|candidate| candidate.name().eq_ignore_ascii_case(&column))
                .is_some_and(|found| is_yes(row, found.name()))
        })
        .collect()
}

fn wide_grants_of(
    role: &str,
    level: GrantLevel,
    privileges: Vec<&'static str>,
    is_grantable: bool,
) -> impl Iterator<Item = WideGrant> {
    let role = role.to_owned();
    privileges.into_iter().map(move |privilege| WideGrant {
        role: role.clone(),
        level,
        privilege: privilege.into(),
        is_grantable,
    })
}

/// May hand out rights: the old all-powerful privilege, or creating accounts
/// and passing on its own (managed servers give no more to their master account).
fn is_admin(row: &MySqlRow) -> bool {
    is_yes(row, "Super_priv") || (is_yes(row, "Create_user_priv") && is_yes(row, "Grant_priv"))
}

/// Accounts, memberships and server-wide grants of a MariaDB server.
async fn read_mariadb_accounts(
    connection: &mut MySqlConnection,
) -> Result<DatabaseAccess, sqlx::Error> {
    let users = connection.fetch_all("SELECT * FROM mysql.user").await?;
    let locked: BTreeSet<String> = match connection
        .fetch_all(
            "SELECT User AS name, Host AS host FROM mysql.global_priv \
             WHERE JSON_VALUE(Priv, '$.account_locked') = 1",
        )
        .await
    {
        Ok(rows) => rows
            .iter()
            .map(|row| account_id(&text(row, "name"), &text(row, "host")))
            .collect(),
        // MariaDB before 10.4 has neither the table nor locked accounts.
        Err(_) => BTreeSet::new(),
    };

    let mut access = DatabaseAccess::default();
    let mut default_roles: HashMap<String, String> = HashMap::new();
    for row in &users {
        let (name, host) = (text(row, "User"), text(row, "Host"));
        let id = account_id(&name, &host);
        let is_everyone = host.is_empty() && name == EVERYONE;
        let kind = if is_everyone {
            RoleKind::Everyone
        } else if is_yes(row, "is_role") {
            RoleKind::Role
        } else {
            RoleKind::User
        };
        access.wide_grants.extend(wide_grants_of(
            &id,
            GrantLevel::Server,
            privileges_in(row),
            is_yes(row, "Grant_priv"),
        ));
        default_roles.insert(id.clone(), text(row, "default_role"));
        access.roles.push(RoleInfo {
            can_login: kind == RoleKind::User && !locked.contains(&id),
            is_admin: is_admin(row),
            is_system: SYSTEM_ACCOUNTS.contains(&name.as_str()),
            owns_objects: false,
            holds_grants: false,
            other_databases: Vec::new(),
            id,
            name,
            host: Some(host),
            kind,
        });
    }
    let mappings = connection
        .fetch_all("SELECT User AS name, Host AS host, Role AS role FROM mysql.roles_mapping")
        .await?;
    for row in &mappings {
        let member = account_id(&text(row, "name"), &text(row, "host"));
        let role = text(row, "role");
        // Every role's creator is recorded as its administrator, in the same
        // table: a real membership as well, only never active by default.
        let is_member_role = text(row, "host").is_empty();
        access.memberships.push(RoleMembership {
            is_automatic: is_member_role || default_roles.get(&member) == Some(&role),
            role: account_id(&role, ""),
            member,
        });
    }
    sort_roles(&mut access.roles);
    Ok(access)
}

/// Accounts, memberships and server-wide grants of a MySQL server.
async fn read_mysql_accounts(
    connection: &mut MySqlConnection,
) -> Result<DatabaseAccess, sqlx::Error> {
    let users = connection
        .fetch_all(
            "SELECT u.*, authentication_string = '' AS has_no_password, DATABASE() AS db \
             FROM mysql.user u",
        )
        .await?;
    // Roles came with MySQL 8.0: none of this exists before.
    let edges = connection
        .fetch_all(
            "SELECT FROM_USER AS role_name, FROM_HOST AS role_host, TO_USER AS name, TO_HOST AS host \
             FROM mysql.role_edges",
        )
        .await
        .unwrap_or_default();
    let default_edges: BTreeSet<(String, String)> = connection
        .fetch_all(
            "SELECT DEFAULT_ROLE_USER AS role_name, DEFAULT_ROLE_HOST AS role_host, USER AS name, HOST AS host \
             FROM mysql.default_roles",
        )
        .await
        .unwrap_or_default()
        .iter()
        .map(membership_ids)
        .collect();
    let are_all_active = match connection
        .fetch_one("SELECT @@activate_all_roles_on_login AS is_on")
        .await
    {
        Ok(row) => is_yes(&row, "is_on"),
        Err(_) => false,
    };
    let memberships: Vec<(String, String)> = edges.iter().map(membership_ids).collect();
    let granted_roles: BTreeSet<&String> = memberships.iter().map(|(role, _)| role).collect();

    let mut access = DatabaseAccess::default();
    for row in &users {
        let (name, host) = (text(row, "User"), text(row, "Host"));
        let id = account_id(&name, &host);
        let is_locked = is_yes(row, "account_locked");
        // MySQL keeps roles among the accounts: locked, expired, without a password.
        let is_role = is_locked
            && (granted_roles.contains(&id)
                || (is_yes(row, "password_expired") && is_yes(row, "has_no_password")));
        let withdrawn = withdrawn_privileges(&text(row, "User_attributes"), &text(row, "db"));
        let privileges = privileges_in(row)
            .into_iter()
            .filter(|privilege| !withdrawn.iter().any(|gone| gone == privilege))
            .collect();
        access.wide_grants.extend(wide_grants_of(
            &id,
            GrantLevel::Server,
            privileges,
            is_yes(row, "Grant_priv"),
        ));
        access.roles.push(RoleInfo {
            can_login: !is_locked,
            is_admin: is_admin(row),
            is_system: SYSTEM_ACCOUNTS.contains(&name.as_str()),
            owns_objects: false,
            holds_grants: false,
            other_databases: Vec::new(),
            id,
            name,
            host: Some(host),
            kind: if is_role {
                RoleKind::Role
            } else {
                RoleKind::User
            },
        });
    }
    let member_roles: BTreeSet<&String> = access
        .roles
        .iter()
        .filter(|role| role.kind == RoleKind::Role)
        .map(|role| &role.id)
        .collect();
    access.memberships = memberships
        .iter()
        .map(|edge| RoleMembership {
            role: edge.0.clone(),
            member: edge.1.clone(),
            is_automatic: are_all_active
                || member_roles.contains(&edge.1)
                || default_edges.contains(edge),
        })
        .collect();
    sort_roles(&mut access.roles);
    Ok(access)
}

/// The (role, member) ids of a `role_edges` or `default_roles` row.
fn membership_ids(row: &MySqlRow) -> (String, String) {
    (
        account_id(&text(row, "role_name"), &text(row, "role_host")),
        account_id(&text(row, "name"), &text(row, "host")),
    )
}

fn sort_roles(roles: &mut [RoleInfo]) {
    roles.sort_by(|first, second| first.id.cmp(&second.id));
}

/// Server-wide privileges taken back on `database` (`partial_revokes`), kept
/// as JSON: `{"Restrictions": [{"Database": "app", "Privileges": ["SELECT"]}]}`.
fn withdrawn_privileges(user_attributes: &str, database: &str) -> Vec<String> {
    let attributes: serde_json::Value = serde_json::from_str(user_attributes).unwrap_or_default();
    let restrictions = attributes["Restrictions"].as_array();
    restrictions
        .into_iter()
        .flatten()
        .filter(|restriction| restriction["Database"] == database)
        .filter_map(|restriction| restriction["Privileges"].as_array())
        .flatten()
        .filter_map(|privilege| privilege.as_str().map(str::to_uppercase))
        .collect()
}

/// Where a database pattern of `mysql.db` first uses a wildcard: of the
/// patterns matching an account's database, the server applies only the one
/// where it comes last.
fn pattern_precision(pattern: &str) -> usize {
    let mut is_escaped = false;
    for (position, character) in pattern.char_indices() {
        match character {
            _ if is_escaped => is_escaped = false,
            '\\' => is_escaped = true,
            '%' | '_' => return position,
            _ => {}
        }
    }
    usize::MAX
}

async fn read_grants(
    connection: &mut MySqlConnection,
    database: &str,
) -> Result<(Vec<TableGrant>, Vec<WideGrant>), sqlx::Error> {
    let database_rows = connection
        .fetch_all("SELECT * FROM mysql.db WHERE DATABASE() LIKE Db OR DATABASE() = Db")
        .await?;
    let mut applied: HashMap<String, (usize, &MySqlRow)> = HashMap::new();
    for row in &database_rows {
        let pattern = text(row, "Db");
        let precision = if pattern == database {
            usize::MAX
        } else {
            pattern_precision(&pattern)
        };
        let account = account_id(&text(row, "User"), &text(row, "Host"));
        let is_better = applied
            .get(&account)
            .is_none_or(|(best, _)| precision > *best);
        if is_better {
            applied.insert(account, (precision, row));
        }
    }
    let wide_grants = applied
        .iter()
        .flat_map(|(account, (_, row))| {
            wide_grants_of(
                account,
                GrantLevel::Database,
                privileges_in(row),
                is_yes(row, "Grant_priv"),
            )
        })
        .collect();

    let table_rows = connection
        .fetch_all("SELECT * FROM mysql.tables_priv WHERE Db = DATABASE()")
        .await?;
    let column_rows = connection
        .fetch_all("SELECT * FROM mysql.columns_priv WHERE Db = DATABASE()")
        .await?;
    let mut table_grants: Vec<TableGrant> = Vec::new();
    // Recorded once per account and table, for its column grants too.
    let mut grantable_tables: HashSet<(String, String)> = HashSet::new();
    for row in &table_rows {
        let granted = text(row, "Table_priv").to_uppercase();
        let is_grantable = granted.split(',').any(|name| name == "GRANT");
        if is_grantable {
            grantable_tables.insert((
                account_id(&text(row, "User"), &text(row, "Host")),
                text(row, "Table_name"),
            ));
        }
        for privilege in granted
            .split(',')
            .filter(|name| TABLE_PRIVILEGES.contains(name))
        {
            table_grants.push(TableGrant {
                role: account_id(&text(row, "User"), &text(row, "Host")),
                table: text(row, "Table_name"),
                privilege: privilege.into(),
                columns: None,
                is_grantable,
                grantor: None,
            });
        }
    }
    for row in &column_rows {
        let column = text(row, "Column_name");
        let is_grantable = grantable_tables.contains(&(
            account_id(&text(row, "User"), &text(row, "Host")),
            text(row, "Table_name"),
        ));
        for privilege in text(row, "Column_priv")
            .to_uppercase()
            .split(',')
            .filter(|name| !name.is_empty())
        {
            add_column_grant(
                &mut table_grants,
                account_id(&text(row, "User"), &text(row, "Host")),
                text(row, "Table_name"),
                privilege,
                vec![column.clone()],
                is_grantable,
            );
        }
    }
    Ok((table_grants, wide_grants))
}

/// Add columns to the grant that already covers some of the same table.
fn add_column_grant(
    grants: &mut Vec<TableGrant>,
    role: String,
    table: String,
    privilege: &str,
    columns: Vec<String>,
    is_grantable: bool,
) {
    let existing = grants.iter_mut().find(|grant| {
        grant.columns.is_some()
            && grant.role == role
            && grant.table == table
            && grant.privilege == privilege
    });
    match existing.and_then(|grant| grant.columns.as_mut()) {
        Some(known) => known.extend(columns),
        None => grants.push(TableGrant {
            role,
            table,
            privilege: privilege.into(),
            columns: Some(columns),
            is_grantable,
            grantor: None,
        }),
    }
}

/// MySQL can give roles to every account at once, which no table records.
async fn mandatory_roles_note(connection: &mut MySqlConnection) -> Option<String> {
    let row = connection
        .fetch_one("SELECT @@mandatory_roles AS roles")
        .await
        .ok()?;
    let roles = text(&row, "roles");
    (!roles.is_empty()).then(|| {
        format!("The server also gives every account these roles (mandatory_roles), not counted here: {roles}.")
    })
}

const LIMITED_NOTE: &str =
    "This account may not read the server's accounts: only its own rights are shown, \
     with those of its roles.";

/// What an account without access to the system tables can tell: its own
/// grants, and those each of its roles adds.
async fn read_own_access(
    connection: &mut MySqlConnection,
    current_role: String,
    database: &str,
    tables: Vec<SecuredTable>,
    server: AccessServer,
) -> Result<DatabaseAccess, sqlx::Error> {
    let roles = read_own_roles(connection, &current_role, server).await;
    // Fails where roles do not exist: nothing to leave out then.
    let _ = connection.execute("SET ROLE NONE").await;
    let own_grants = shown_grants(connection).await?;

    let mut access = DatabaseAccess {
        server,
        roles: vec![own_role_info(&current_role, RoleKind::User)],
        notes: vec![LIMITED_NOTE.into()],
        tables,
        ..DatabaseAccess::default()
    };
    add_parsed_grants(&mut access, &current_role, database, &own_grants);
    for (role, is_automatic) in roles {
        // A role that can't be activated has nothing to show.
        let _ = connection.execute(set_role(&role).as_str()).await;
        let with_role = shown_grants(connection).await?;
        let added: Vec<ParsedGrant> = with_role
            .into_iter()
            .map(|grant| grant.without(&own_grants))
            .filter(|grant| !grant.privileges.is_empty())
            .collect();
        access.roles.push(own_role_info(&role, RoleKind::Role));
        add_parsed_grants(&mut access, &role, database, &added);
        access.memberships.push(RoleMembership {
            role,
            member: current_role.clone(),
            is_automatic,
        });
    }
    access.current_role = current_role;
    Ok(access)
}

/// The roles granted to the account itself, and whether each is active when
/// it connects.
async fn read_own_roles(
    connection: &mut MySqlConnection,
    current_role: &str,
    server: AccessServer,
) -> Vec<(String, bool)> {
    let (name, host) = split_account(current_role);
    let rows = if server == AccessServer::Mariadb {
        connection
            .fetch_all(
                "SELECT ROLE_NAME AS role_name, '' AS role_host, IS_DEFAULT = 'YES' AS is_default, GRANTEE AS grantee \
                 FROM information_schema.APPLICABLE_ROLES",
            )
            .await
    } else {
        connection
            .fetch_all(
                "SELECT ROLE_NAME AS role_name, ROLE_HOST AS role_host, IS_DEFAULT = 'YES' AS is_default, \
                        CONCAT(GRANTEE, '@', GRANTEE_HOST) AS grantee \
                 FROM information_schema.APPLICABLE_ROLES",
            )
            .await
    };
    rows.unwrap_or_default()
        .iter()
        .filter(|row| text(row, "grantee") == account_id(name, host))
        .map(|row| {
            (
                account_id(&text(row, "role_name"), &text(row, "role_host")),
                is_yes(row, "is_default"),
            )
        })
        .collect()
}

fn own_role_info(id: &str, kind: RoleKind) -> RoleInfo {
    let (name, host) = split_account(id);
    RoleInfo {
        id: id.into(),
        name: name.into(),
        host: Some(host.into()),
        kind,
        can_login: kind == RoleKind::User,
        is_admin: false,
        is_system: false,
        owns_objects: false,
        holds_grants: false,
        other_databases: Vec::new(),
    }
}

fn set_role(id: &str) -> String {
    let quoted = |text: &str| format!("`{}`", text.replace('`', "``"));
    match split_account(id) {
        (name, "") => format!("SET ROLE {}", quoted(name)),
        (name, host) => format!("SET ROLE {}@{}", quoted(name), quoted(host)),
    }
}

/// The session's grants, those of its active roles included.
async fn shown_grants(connection: &mut MySqlConnection) -> Result<Vec<ParsedGrant>, sqlx::Error> {
    let rows = connection.fetch_all("SHOW GRANTS").await?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            let bytes = row.try_get_unchecked::<Vec<u8>, _>(0).ok()?;
            parse_grant(&String::from_utf8_lossy(&bytes))
        })
        .collect())
}

/// Record parsed grants as `role`'s, those on other databases left out.
fn add_parsed_grants(
    access: &mut DatabaseAccess,
    role: &str,
    database: &str,
    grants: &[ParsedGrant],
) {
    for grant in grants {
        for (privilege, columns) in &grant.privileges {
            let level = match &grant.scope {
                GrantScope::Server => GrantLevel::Server,
                GrantScope::Database(pattern) if matches_pattern(database, pattern) => {
                    GrantLevel::Database
                }
                GrantScope::Table(on, table) if on == database => {
                    if columns.is_empty() {
                        access.table_grants.push(TableGrant {
                            role: role.into(),
                            table: table.clone(),
                            privilege: privilege.clone(),
                            columns: None,
                            is_grantable: grant.is_grantable,
                            grantor: None,
                        });
                    } else {
                        add_column_grant(
                            &mut access.table_grants,
                            role.into(),
                            table.clone(),
                            privilege,
                            columns.clone(),
                            grant.is_grantable,
                        );
                    }
                    continue;
                }
                GrantScope::Database(_) | GrantScope::Table(..) => continue,
            };
            access.wide_grants.push(WideGrant {
                role: role.into(),
                level,
                privilege: privilege.clone(),
                is_grantable: grant.is_grantable,
            });
        }
    }
}

/// Whether a `GRANT … ON pattern.*` covers `name` (`%`, `_`, `\` escapes).
fn matches_pattern(name: &str, pattern: &str) -> bool {
    let mut characters = pattern.chars();
    match characters.next() {
        None => name.is_empty(),
        Some('%') => {
            let rest = characters.as_str();
            name.char_indices()
                .map(|(position, _)| &name[position..])
                .chain(std::iter::once(""))
                .any(|tail| matches_pattern(tail, rest))
        }
        Some(expected) => {
            let is_wildcard = expected == '_';
            let expected = match expected {
                '\\' => characters.next().unwrap_or('\\'),
                other => other,
            };
            let mut name_characters = name.chars();
            name_characters
                .next()
                .is_some_and(|character| is_wildcard || character == expected)
                && matches_pattern(name_characters.as_str(), characters.as_str())
        }
    }
}

pub(super) async fn set_password(
    server: &ServerConnection,
    password: Option<&str>,
    target: &PasswordTarget,
    new_password: &str,
) -> Result<(), String> {
    let mut connection = connect(server, password).await?;
    let outcome = async {
        // ALTER USER takes no bound parameter: the server quotes the values
        // itself. QUOTE escapes with backslashes, which this mode understands.
        connection.execute("SET SESSION sql_mode = ''").await?;
        let quoted = sqlx::query("SELECT QUOTE(?) AS name, QUOTE(?) AS host, QUOTE(?) AS secret")
            .bind(&target.name)
            .bind(target.host.as_deref().unwrap_or("%"))
            .bind(new_password)
            .fetch_one(&mut connection)
            .await?;
        let unlock = if target.is_unlocked {
            " ACCOUNT UNLOCK"
        } else {
            ""
        };
        let statement = format!(
            "ALTER USER {}@{} IDENTIFIED BY {}{unlock}",
            text(&quoted, "name"),
            text(&quoted, "host"),
            text(&quoted, "secret"),
        );
        connection.execute(statement.as_str()).await
    }
    .await;
    let _ = connection.close().await;
    outcome.map(|_| ()).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_the_most_precise_database_pattern() {
        assert!(pattern_precision("app\\_prod") > pattern_precision("app_prod"));
        assert!(pattern_precision("app_prod") > pattern_precision("ap%"));
    }

    #[test]
    fn matches_database_patterns_like_the_server() {
        assert!(matches_pattern("app_prod", "app%"));
        assert!(matches_pattern("appXprod", "app_prod"));
        assert!(matches_pattern("app_prod", "app\\_prod"));
        assert!(!matches_pattern("appXprod", "app\\_prod"));
        assert!(!matches_pattern("app", "app_"));
        assert!(matches_pattern("app", "%"));
    }

    #[test]
    fn reads_the_privileges_taken_back_on_a_database() {
        let attributes =
            r#"{"Restrictions": [{"Database": "app", "Privileges": ["SELECT", "INSERT"]}]}"#;
        assert_eq!(
            withdrawn_privileges(attributes, "app"),
            vec!["SELECT", "INSERT"]
        );
        assert!(withdrawn_privileges(attributes, "other").is_empty());
        assert!(withdrawn_privileges("", "app").is_empty());
    }
}
