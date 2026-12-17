//! PostgreSQL engine.
//!
//! Block SQL goes through the *simple query protocol* (a bare `&str` with no
//! bound arguments): it accepts whole scripts with several statements, which
//! migrations need, and returns every value as text, so any type — including
//! enums, ranges or extension types — can be displayed without a dedicated
//! decoder.
//!
//! Introspection is limited to the schemas on the `search_path`, so table
//! names stay unqualified and the generated SQL works as written.

use futures_util::TryStreamExt;
use serde_json::Value;
use sqlx::postgres::{
    PgConnectOptions, PgConnection, PgDatabaseError, PgErrorPosition, PgRow, PgSslMode,
};
use sqlx::{Column, ConnectOptions, Connection, Either, Executor, Row, TypeInfo, ValueRef};

use super::results::{text_cell_to_json, ResultCollector};
use super::{
    connect_with_timeout, ColumnInfo, ForeignKey, IndexInfo, QueryResult, ServerConnection,
    SslMode, TableInfo,
};

pub(super) async fn connect(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<PgConnection, String> {
    let mut options = PgConnectOptions::new()
        .host(&server.host)
        .port(server.port)
        .database(&server.database)
        .username(&server.user)
        .ssl_mode(match server.ssl_mode {
            SslMode::Disable => PgSslMode::Disable,
            SslMode::Prefer => PgSslMode::Prefer,
            SslMode::Require => PgSslMode::Require,
        });
    if let Some(password) = password {
        options = options.password(password);
    }
    connect_with_timeout(server, options.connect()).await
}

fn cell_to_json(row: &PgRow, index: usize) -> Value {
    let Ok(raw) = row.try_get_raw(index) else {
        return Value::Null;
    };
    if raw.is_null() {
        return Value::Null;
    }
    let type_name = raw.type_info().name().to_string();
    match raw.as_str() {
        Ok(text) => text_cell_to_json(text, &type_name),
        Err(_) => Value::from(format!("<{type_name}>")),
    }
}

fn column_names(row: &PgRow) -> Vec<String> {
    row.columns()
        .iter()
        .map(|column| column.name().to_string())
        .collect()
}

/// Run a block's SQL on an open connection (a session kept between blocks).
pub(super) async fn run_on(
    connection: &mut PgConnection,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, sqlx::Error> {
    let mut collector = ResultCollector::new(max_rows);
    let mut outcomes = connection.fetch_many(sql);
    while let Some(outcome) = outcomes.try_next().await? {
        match outcome {
            Either::Left(statement) => collector.end_statement(statement.rows_affected()),
            Either::Right(row) => collector.add_row(
                || column_names(&row),
                || {
                    (0..row.len())
                        .map(|index| cell_to_json(&row, index))
                        .collect()
                },
            ),
        }
    }
    Ok(collector.finish())
}

/// Where PostgreSQL located an error in the submitted SQL, as a 0-based
/// character offset. None for other engines' errors and for errors raised
/// inside a function body (their position refers to the function's code).
pub(super) fn error_position(error: &sqlx::Error) -> Option<usize> {
    let database_error = error
        .as_database_error()?
        .try_downcast_ref::<PgDatabaseError>()?;
    match database_error.position()? {
        PgErrorPosition::Original(position) => position.checked_sub(1),
        PgErrorPosition::Internal { .. } => None,
    }
}

#[cfg(test)]
async fn run(
    server: &ServerConnection,
    password: Option<&str>,
    sql: &str,
    max_rows: usize,
) -> Result<QueryResult, String> {
    let mut connection = connect(server, password).await?;
    let result = run_on(&mut connection, sql, max_rows)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(result)
}

pub async fn server_version(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<String, String> {
    let mut connection = connect(server, password).await?;
    let version: String = sqlx::query_scalar("SELECT current_setting('server_version')")
        .fetch_one(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(format!("PostgreSQL {version}"))
}

/// Relations of every user schema: system schemas and the temporary schemas
/// of other sessions are left out.
const USER_RELATIONS: &str = "n.nspname NOT IN ('pg_catalog', 'information_schema') \
     AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp\\_%' \
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f')";

/// How SQL refers to relation `c` of schema `n`: bare when the `search_path`
/// finds it, `schema.table` otherwise.
const RELATION_NAME: &str = "CASE WHEN pg_table_is_visible(c.oid) THEN c.relname::text \
     ELSE n.nspname || '.' || c.relname END";

pub async fn introspect(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<Vec<TableInfo>, String> {
    let mut connection = connect(server, password).await?;
    let schema = read_schema(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    Ok(schema)
}

async fn read_schema(connection: &mut PgConnection) -> Result<Vec<TableInfo>, sqlx::Error> {
    let relations: Vec<(String, String, String)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, n.nspname::text, \
                CASE WHEN c.relkind IN ('v', 'm') THEN 'view' ELSE 'table' END \
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE {USER_RELATIONS} \
         ORDER BY n.nspname, c.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    let columns: Vec<(String, String, String, bool, bool, bool)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, a.attname::text, format_type(a.atttypid, a.atttypmod), \
                a.attnotnull, \
                COALESCE(a.attnum = ANY (pk.indkey), false), \
                a.attidentity <> '' OR COALESCE(pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%', false) \
         FROM pg_attribute a \
         JOIN pg_class c ON c.oid = a.attrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         LEFT JOIN pg_index pk ON pk.indrelid = c.oid AND pk.indisprimary \
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
         WHERE {USER_RELATIONS} AND a.attnum > 0 AND NOT a.attisdropped \
         ORDER BY c.oid, a.attnum"
    ))
    .fetch_all(&mut *connection)
    .await?;

    // The target is named like any relation: bare if the search_path finds it.
    let foreign_keys: Vec<(String, String, String, String)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, a.attname::text, \
                CASE WHEN pg_table_is_visible(target.oid) THEN target.relname::text \
                     ELSE target_namespace.nspname || '.' || target.relname END, \
                target_column.attname::text \
         FROM pg_constraint fk \
         JOIN pg_class c ON c.oid = fk.conrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         JOIN pg_class target ON target.oid = fk.confrelid \
         JOIN pg_namespace target_namespace ON target_namespace.oid = target.relnamespace \
         CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) AS pair(column_number, target_number) \
         JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = pair.column_number \
         JOIN pg_attribute target_column \
              ON target_column.attrelid = fk.confrelid AND target_column.attnum = pair.target_number \
         WHERE fk.contype = 'f' AND {USER_RELATIONS} \
         ORDER BY c.oid, fk.conname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    // pg_get_indexdef(index, n, true) prints the n-th key column, or its
    // expression for an expression index; INCLUDE columns are left out.
    let indexes: Vec<(String, String, Vec<String>, bool, bool)> = sqlx::query_as(&format!(
        "SELECT {RELATION_NAME}, index_class.relname::text, \
                ARRAY(SELECT pg_get_indexdef(ix.indexrelid, key_number, true) \
                      FROM generate_series(1, ix.indnkeyatts) AS key_number ORDER BY key_number), \
                ix.indisunique, ix.indisprimary \
         FROM pg_index ix \
         JOIN pg_class index_class ON index_class.oid = ix.indexrelid \
         JOIN pg_class c ON c.oid = ix.indrelid \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE {USER_RELATIONS} \
         ORDER BY c.oid, index_class.relname"
    ))
    .fetch_all(&mut *connection)
    .await?;

    Ok(relations
        .into_iter()
        .map(|(name, schema, kind)| TableInfo {
            columns: columns
                .iter()
                .filter(|column| column.0 == name)
                .map(
                    |(_, column, data_type, notnull, pk, generated)| ColumnInfo {
                        name: column.clone(),
                        data_type: data_type.clone(),
                        notnull: *notnull,
                        pk: *pk,
                        generated: *generated,
                    },
                )
                .collect(),
            foreign_keys: foreign_keys
                .iter()
                .filter(|foreign_key| foreign_key.0 == name)
                .map(|(_, column, to_table, to_column)| ForeignKey {
                    column: column.clone(),
                    to_table: to_table.clone(),
                    to_column: to_column.clone(),
                })
                .collect(),
            indexes: indexes
                .iter()
                .filter(|index| index.0 == name)
                .map(|(_, index, columns, unique, primary)| IndexInfo {
                    name: index.clone(),
                    columns: columns.clone(),
                    unique: *unique,
                    primary: *primary,
                })
                .collect(),
            schema: Some(schema),
            name,
            kind,
        })
        .collect())
}

/// Integration tests against a real server, enabled by setting
/// `GRAFT_TEST_POSTGRES` to `host:port:database:user:password`.
#[cfg(test)]
mod tests {
    use super::super::test_support::server_from_env;
    use super::*;

    #[tokio::test]
    async fn locates_a_syntax_error_in_the_submitted_sql() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let mut connection = connect(&server, Some(password.as_str())).await.unwrap();
        let sql = "SELECT 1;\nSELECT * FORM graft_nowhere";
        let error = run_on(&mut connection, sql, 10).await.unwrap_err();
        let position = error_position(&error).expect("PostgreSQL reports a position");
        assert!(sql[position..].starts_with("FORM"));
        connection.close().await.unwrap();
    }

    #[tokio::test]
    async fn runs_scripts_and_reads_the_schema() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_POSTGRES") else {
            return;
        };
        let password = Some(password.as_str());
        run(
            &server,
            password,
            "DROP TABLE IF EXISTS graft_orders, graft_customers; DROP SCHEMA IF EXISTS graft_archive CASCADE",
            10,
        )
        .await
        .unwrap();
        let created = run(
            &server,
            password,
            "CREATE TABLE graft_customers (id serial PRIMARY KEY, name text NOT NULL, vip boolean);\n\
             CREATE TABLE graft_orders (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, \
               customer_id int REFERENCES graft_customers(id), total numeric(10,2), placed_on date);\n\
             INSERT INTO graft_customers (name, vip) VALUES ('Ada', true), ('Linus', false);\n\
             CREATE INDEX graft_orders_double_total ON graft_orders ((total * 2));\n\
             CREATE SCHEMA graft_archive;\n\
             CREATE TABLE graft_archive.graft_orders (id int PRIMARY KEY, \
               customer_id int REFERENCES graft_customers(id));",
            10,
        )
        .await
        .unwrap();
        assert_eq!(created.rows_affected, 2);

        let selected = run(
            &server,
            password,
            "INSERT INTO graft_orders (customer_id, total, placed_on) VALUES (1, 12.50, '2026-12-16');\n\
             SELECT c.id, c.name, c.vip, o.total, o.placed_on FROM graft_customers c \
             LEFT JOIN graft_orders o ON o.customer_id = c.id ORDER BY c.id",
            1,
        )
        .await
        .unwrap();
        assert_eq!(
            selected.columns,
            vec!["id", "name", "vip", "total", "placed_on"]
        );
        assert_eq!(selected.total_rows, 2);
        assert!(selected.truncated);
        assert_eq!(
            selected.rows[0],
            vec![
                Value::from(1),
                Value::from("Ada"),
                Value::Bool(true),
                Value::from(12.5),
                Value::from("2026-12-16")
            ]
        );

        let error = run(&server, password, "SELECT * FROM graft_missing_table", 10).await;
        assert!(error.unwrap_err().contains("graft_missing_table"));

        let schema = introspect(&server, password).await.unwrap();
        let orders = schema
            .iter()
            .find(|table| table.name == "graft_orders")
            .unwrap();
        assert_eq!(orders.kind, "table");
        assert!(orders.columns[0].pk && orders.columns[0].generated);
        assert_eq!(orders.foreign_keys[0].to_table, "graft_customers");
        assert_eq!(orders.foreign_keys[0].to_column, "id");
        let customers = schema
            .iter()
            .find(|table| table.name == "graft_customers")
            .unwrap();
        assert!(customers.columns[0].generated, "serial is generated");
        let primary = orders.indexes.iter().find(|index| index.primary).unwrap();
        assert_eq!(primary.columns, vec!["id"]);
        assert!(orders
            .indexes
            .iter()
            .any(|index| index.columns == vec!["(total * 2::numeric)"]));

        let archived = schema
            .iter()
            .find(|table| table.name == "graft_archive.graft_orders")
            .expect("a schema outside the search_path is listed, qualified");
        assert_eq!(archived.schema.as_deref(), Some("graft_archive"));
        assert_eq!(archived.foreign_keys[0].to_table, "graft_customers");
        assert!(customers.columns[1].notnull);

        assert!(server_version(&server, password)
            .await
            .unwrap()
            .starts_with("PostgreSQL"));
        run(
            &server,
            password,
            "DROP SCHEMA graft_archive CASCADE; DROP TABLE graft_orders, graft_customers",
            10,
        )
        .await
        .unwrap();
    }
}
