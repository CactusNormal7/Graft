//! Roles and privileges of a PostgreSQL database. The catalogs that hold
//! them are readable by every role.

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgConnection;
use sqlx::{Connection, Executor};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};

use super::access::{
    AccessServer, DatabaseAccess, PasswordTarget, RoleInfo, RoleKind, RoleMembership,
    SecuredObject, SecuredTable, TableGrant,
};
use super::postgres::{connect, RELATION_KINDS, RELATION_NAME, USER_SCHEMAS};
use super::ServerConnection;

/// The id of the `PUBLIC` pseudo-role: no real role has an empty name.
const EVERYONE: &str = "";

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

async fn read_on(connection: &mut PgConnection) -> Result<DatabaseAccess, sqlx::Error> {
    let current_role = sqlx::query_scalar("SELECT current_user::text")
        .fetch_one(&mut *connection)
        .await?;
    Ok(DatabaseAccess {
        server: AccessServer::Postgres,
        current_role,
        roles: read_roles(connection).await?,
        memberships: read_memberships(connection).await?,
        tables: read_tables(connection).await?,
        schemas: read_schemas(connection).await?,
        table_grants: read_table_grants(connection).await?,
        wide_grants: Vec::new(),
        notes: Vec::new(),
    })
}

/// Name, may log in, may log in here, superuser, predefined, owner, grantee,
/// other databases it is used in.
type RoleRow = (String, bool, bool, bool, bool, bool, bool, Vec<String>);

/// Whether something in this database depends on role `r`: as its owner
/// (`o`), or because it is in its access list (`a`).
fn has_dependency(kind: char) -> String {
    format!(
        "EXISTS (SELECT 1 FROM pg_shdepend d \
                 WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = '{kind}' \
                   AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database())))"
    )
}

async fn read_roles(connection: &mut PgConnection) -> Result<Vec<RoleInfo>, sqlx::Error> {
    let rows: Vec<RoleRow> = sqlx::query_as(&format!(
        "SELECT r.rolname::text, r.rolcanlogin, \
                r.rolcanlogin AND has_database_privilege(r.oid, current_database(), 'CONNECT'), \
                r.rolsuper, r.rolname LIKE 'pg\\_%', \
                {owns}, {holds}, \
                ARRAY(SELECT DISTINCT other.datname::text \
                      FROM pg_shdepend d JOIN pg_database other ON other.oid = d.dbid \
                      WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid \
                        AND other.datname <> current_database() ORDER BY 1) \
         FROM pg_roles r ORDER BY r.rolname",
        owns = has_dependency('o'),
        holds = has_dependency('a'),
    ))
    .fetch_all(&mut *connection)
    .await?;
    let everyone = RoleInfo {
        id: EVERYONE.into(),
        name: "PUBLIC".into(),
        host: None,
        kind: RoleKind::Everyone,
        can_login: false,
        is_admin: false,
        is_system: false,
        owns_objects: false,
        holds_grants: false,
        other_databases: Vec::new(),
    };
    let roles = rows.into_iter().map(
        |(
            name,
            is_user,
            can_login,
            is_admin,
            is_system,
            owns_objects,
            holds_grants,
            other_databases,
        )| RoleInfo {
            id: name.clone(),
            name,
            host: None,
            kind: if is_user {
                RoleKind::User
            } else {
                RoleKind::Role
            },
            can_login,
            is_admin,
            is_system,
            owns_objects,
            holds_grants,
            other_databases,
        },
    );
    Ok(std::iter::once(everyone).chain(roles).collect())
}

/// PostgreSQL 16 decides inheritance for each membership; before, the
/// member's `INHERIT` attribute decided for all of its own.
const INHERIT_PER_MEMBERSHIP_VERSION: i32 = 160_000;

async fn read_memberships(
    connection: &mut PgConnection,
) -> Result<Vec<RoleMembership>, sqlx::Error> {
    let version: i32 = sqlx::query_scalar("SELECT current_setting('server_version_num')::integer")
        .fetch_one(&mut *connection)
        .await?;
    let is_automatic = if version >= INHERIT_PER_MEMBERSHIP_VERSION {
        // The same membership may be granted by several roles.
        "bool_or(m.inherit_option)"
    } else {
        "bool_or(member.rolinherit)"
    };
    let mut rows: Vec<(String, String, bool)> = sqlx::query_as(&format!(
        "SELECT granted.rolname::text, member.rolname::text, {is_automatic} \
         FROM pg_auth_members m \
         JOIN pg_roles granted ON granted.oid = m.roleid \
         JOIN pg_roles member ON member.oid = m.member \
         GROUP BY 1, 2 ORDER BY 1, 2"
    ))
    .fetch_all(&mut *connection)
    .await?;
    // Never written in pg_auth_members: the database's owner is the one
    // member of pg_database_owner (PostgreSQL 14+), which owns `public`.
    let implicit: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT r.rolname::text, pg_get_userbyid(d.datdba)::text, true \
         FROM pg_roles r, pg_database d \
         WHERE r.rolname = 'pg_database_owner' AND d.datname = current_database()",
    )
    .fetch_all(&mut *connection)
    .await?;
    rows.extend(implicit);
    Ok(rows
        .into_iter()
        .map(|(role, member, is_automatic)| RoleMembership {
            role,
            member,
            is_automatic,
        })
        .collect())
}

/// The roles granted `USAGE` by an ACL column, as an SQL array. An ACL never
/// changed is NULL, and stands for the owner's default privileges.
fn usage_grantees(acl: &str, default_kind: char, owner: &str) -> String {
    format!(
        "ARRAY(SELECT CASE WHEN g.grantee = 0 THEN '' ELSE pg_get_userbyid(g.grantee)::text END \
               FROM aclexplode(COALESCE({acl}, acldefault('{default_kind}', {owner}))) g \
               WHERE g.privilege_type = 'USAGE' ORDER BY 1)"
    )
}

async fn read_schemas(connection: &mut PgConnection) -> Result<Vec<SecuredObject>, sqlx::Error> {
    let users = usage_grantees("n.nspacl", 'n', "n.nspowner");
    let rows: Vec<(String, String, Vec<String>)> = sqlx::query_as(&format!(
        "SELECT n.nspname::text, pg_get_userbyid(n.nspowner)::text, {users} \
         FROM pg_namespace n WHERE {USER_SCHEMAS} ORDER BY n.nspname"
    ))
    .fetch_all(&mut *connection)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(name, owner, users)| SecuredObject { name, owner, users })
        .collect())
}

async fn read_tables(connection: &mut PgConnection) -> Result<Vec<SecuredTable>, sqlx::Error> {
    let rows: Vec<(i64, String, String, String, String)> = sqlx::query_as(&format!(
        "SELECT c.oid::bigint, {RELATION_NAME}, n.nspname::text, \
                CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END, \
                pg_get_userbyid(c.relowner)::text \
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE {USER_SCHEMAS} AND {RELATION_KINDS} \
         ORDER BY n.nspname, c.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    // An identity column's own sequence (deptype 'i') needs no privilege.
    let users = usage_grantees("c.relacl", 's', "c.relowner");
    let sequences: Vec<(i64, String, String, Vec<String>)> = sqlx::query_as(&format!(
        "SELECT d.refobjid::bigint, {RELATION_NAME}, pg_get_userbyid(c.relowner)::text, {users} \
         FROM pg_class c \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = c.oid \
              AND d.refclassid = 'pg_class'::regclass AND d.refobjsubid > 0 AND d.deptype = 'a' \
         WHERE c.relkind = 'S' AND {USER_SCHEMAS} \
         ORDER BY n.nspname, c.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    Ok(rows
        .into_iter()
        .map(|(oid, name, schema, kind, owner)| SecuredTable {
            name,
            kind,
            owner: Some(owner),
            schema: Some(schema),
            sequences: sequences
                .iter()
                .filter(|(table_oid, ..)| *table_oid == oid)
                .map(|(_, name, owner, users)| SecuredObject {
                    name: name.clone(),
                    owner: owner.clone(),
                    users: users.clone(),
                })
                .collect(),
        })
        .collect())
}

/// Role, table, privilege, columns, grantable, grantor.
type GrantRow = (String, String, String, Option<Vec<String>>, bool, String);

async fn read_table_grants(connection: &mut PgConnection) -> Result<Vec<TableGrant>, sqlx::Error> {
    let grantee = "CASE WHEN g.grantee = 0 THEN '' ELSE pg_get_userbyid(g.grantee)::text END";
    let rows: Vec<GrantRow> = sqlx::query_as(&format!(
        "SELECT {grantee}, {RELATION_NAME}, g.privilege_type::text, NULL::text[], \
                g.is_grantable, pg_get_userbyid(g.grantor)::text \
         FROM pg_class c \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) g \
         WHERE {USER_SCHEMAS} AND {RELATION_KINDS} \
         UNION ALL \
         SELECT {grantee}, {RELATION_NAME}, g.privilege_type::text, \
                array_agg(a.attname::text ORDER BY a.attnum), \
                bool_and(g.is_grantable), pg_get_userbyid(g.grantor)::text \
         FROM pg_attribute a \
         JOIN pg_class c ON c.oid = a.attrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         CROSS JOIN LATERAL aclexplode(a.attacl) g \
         WHERE a.attacl IS NOT NULL AND NOT a.attisdropped AND {USER_SCHEMAS} AND {RELATION_KINDS} \
         GROUP BY c.oid, c.relname, n.nspname, g.grantee, g.grantor, g.privilege_type"
    ))
    .fetch_all(&mut *connection)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(role, table, privilege, columns, is_grantable, grantor)| TableGrant {
                role,
                table,
                privilege,
                columns,
                is_grantable,
                grantor: Some(grantor),
            },
        )
        .collect())
}

/// Send the password already hashed, like psql's `\password`: the server's
/// logs may keep the statement.
pub(super) async fn set_password(
    server: &ServerConnection,
    password: Option<&str>,
    target: &PasswordTarget,
    new_password: &str,
) -> Result<(), String> {
    let mut salt = [0u8; SCRAM_SALT_LENGTH];
    getrandom::getrandom(&mut salt).map_err(|error| error.to_string())?;
    let verifier = scram_verifier(new_password, &salt);

    let mut connection = connect(server, password).await?;
    let outcome = async {
        // ALTER ROLE takes no bound parameter: the server quotes the values itself.
        let statement: String =
            sqlx::query_scalar("SELECT format('ALTER ROLE %I PASSWORD %L', $1::text, $2::text)")
                .bind(&target.name)
                .bind(&verifier)
                .fetch_one(&mut connection)
                .await?;
        connection.execute(statement.as_str()).await
    }
    .await;
    let _ = connection.close().await;
    outcome.map(|_| ()).map_err(|error| error.to_string())
}

/// PostgreSQL's own defaults for `scram-sha-256`.
const SCRAM_SALT_LENGTH: usize = 16;
const SCRAM_ITERATIONS: u32 = 4096;

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes a key of any length");
    mac.update(message);
    mac.finalize().into_bytes().into()
}

/// What PostgreSQL stores for a password (RFC 5803):
/// `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`.
fn scram_verifier(password: &str, salt: &[u8]) -> String {
    // Like the server, keep as is a password SASLprep refuses.
    let prepared = stringprep::saslprep(password).unwrap_or(password.into());

    // PBKDF2 with a single block.
    let mut block = hmac_sha256(prepared.as_bytes(), &[salt, &1u32.to_be_bytes()].concat());
    let mut salted_password = block;
    for _ in 1..SCRAM_ITERATIONS {
        block = hmac_sha256(prepared.as_bytes(), &block);
        for (salted, byte) in salted_password.iter_mut().zip(block) {
            *salted ^= byte;
        }
    }
    let stored_key = Sha256::digest(hmac_sha256(&salted_password, b"Client Key"));
    let server_key = hmac_sha256(&salted_password, b"Server Key");
    format!(
        "SCRAM-SHA-256${SCRAM_ITERATIONS}:{}${}:{}",
        BASE64.encode(salt),
        BASE64.encode(stored_key),
        BASE64.encode(server_key)
    )
}
