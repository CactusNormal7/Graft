//! MySQL / MariaDB engine.
//!
//! Block SQL is sent as a plain text query (no bound arguments), which accepts
//! scripts with several statements and returns every value as text; numbers
//! and booleans are restored from the column type.
//!
//! Introspection covers the connection's database (`DATABASE()`).
//! `information_schema` columns are cast to `CHAR` because some servers report
//! them as binary strings.

use futures_util::TryStreamExt;
use serde_json::Value;
use sqlx::mysql::{MySqlConnectOptions, MySqlConnection, MySqlRow, MySqlSslMode};
use sqlx::{Column, ConnectOptions, Connection, Either, Executor, Row, TypeInfo, ValueRef};

use super::results::{text_cell_to_json, ResultCollector};
use super::{
    connect_with_timeout, group_index_columns, ColumnInfo, ForeignKey, IndexColumnRow, QueryResult,
    ServerConnection, SslMode, TableInfo, EXPRESSION_PLACEHOLDER,
};

pub(super) async fn connect(
    server: &ServerConnection,
    password: Option<&str>,
) -> Result<MySqlConnection, String> {
    let mut options = MySqlConnectOptions::new()
        .host(&server.host)
        .port(server.port)
        .database(&server.database)
        .username(&server.user)
        .ssl_mode(match server.ssl_mode {
            SslMode::Disable => MySqlSslMode::Disabled,
            SslMode::Prefer => MySqlSslMode::Preferred,
            SslMode::Require => MySqlSslMode::Required,
        });
    if let Some(password) = password {
        options = options.password(password);
    }
    connect_with_timeout(server, options.connect()).await
}

fn cell_to_json(row: &MySqlRow, index: usize) -> Value {
    let Ok(raw) = row.try_get_raw(index) else {
        return Value::Null;
    };
    if raw.is_null() {
        return Value::Null;
    }
    let type_name = raw.type_info().name().to_string();
    // Text-protocol values are raw bytes; binary columns may not be UTF-8.
    match row.try_get_unchecked::<Vec<u8>, _>(index) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => text_cell_to_json(&text, &type_name),
            Err(error) => Value::from(format!("<{} bytes>", error.into_bytes().len())),
        },
        Err(_) => Value::from(format!("<{type_name}>")),
    }
}

fn column_names(row: &MySqlRow) -> Vec<String> {
    row.columns()
        .iter()
        .map(|column| column.name().to_string())
        .collect()
}

/// Run a block's SQL on an open connection (a session kept between blocks).
pub(super) async fn run_on(
    connection: &mut MySqlConnection,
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
    let version: String = sqlx::query_scalar("SELECT CAST(VERSION() AS CHAR)")
        .fetch_one(&mut connection)
        .await
        .map_err(|error| error.to_string())?;
    connection
        .close()
        .await
        .map_err(|error| error.to_string())?;
    let engine = if version.to_ascii_lowercase().contains("mariadb") {
        "MariaDB"
    } else {
        "MySQL"
    };
    Ok(format!("{engine} {version}"))
}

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

/// MySQL always names the primary key's index `PRIMARY`.
const MYSQL_PRIMARY_INDEX: &str = "PRIMARY";

async fn read_schema(connection: &mut MySqlConnection) -> Result<Vec<TableInfo>, sqlx::Error> {
    let tables: Vec<(String, String)> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), IF(TABLE_TYPE = 'VIEW', 'view', 'table') \
         FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() \
         ORDER BY TABLE_NAME",
    )
    .fetch_all(&mut *connection)
    .await?;

    let columns: Vec<(String, String, String, i64, i64, i64)> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), CAST(COLUMN_NAME AS CHAR), CAST(COLUMN_TYPE AS CHAR), \
                CAST(IS_NULLABLE = 'NO' AS SIGNED), CAST(COLUMN_KEY = 'PRI' AS SIGNED), \
                CAST(EXTRA LIKE '%auto_increment%' AS SIGNED) \
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() \
         ORDER BY TABLE_NAME, ORDINAL_POSITION",
    )
    .fetch_all(&mut *connection)
    .await?;

    let foreign_keys: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), CAST(COLUMN_NAME AS CHAR), \
                CAST(REFERENCED_TABLE_NAME AS CHAR), CAST(REFERENCED_COLUMN_NAME AS CHAR) \
         FROM information_schema.KEY_COLUMN_USAGE \
         WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL \
         ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION",
    )
    .fetch_all(&mut *connection)
    .await?;

    // COLUMN_NAME is NULL for a functional index; MariaDB has no EXPRESSION
    // column to print it, so both engines show a placeholder.
    let index_rows: Vec<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT CAST(TABLE_NAME AS CHAR), CAST(INDEX_NAME AS CHAR), CAST(NON_UNIQUE AS SIGNED), \
                CAST(COLUMN_NAME AS CHAR) \
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() \
         ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
    )
    .fetch_all(&mut *connection)
    .await?;
    let mut indexes_by_table = group_index_columns(
        index_rows
            .into_iter()
            .map(|(table, index, non_unique, column)| IndexColumnRow {
                table,
                primary: index == MYSQL_PRIMARY_INDEX,
                index,
                unique: non_unique == 0,
                column: column.unwrap_or_else(|| EXPRESSION_PLACEHOLDER.to_owned()),
            })
            .collect(),
    );

    Ok(tables
        .into_iter()
        .map(|(name, kind)| TableInfo {
            indexes: indexes_by_table.remove(&name).unwrap_or_default(),
            schema: None,
            columns: columns
                .iter()
                .filter(|column| column.0 == name)
                .map(
                    |(_, column, data_type, notnull, pk, generated)| ColumnInfo {
                        name: column.clone(),
                        data_type: data_type.clone(),
                        notnull: *notnull != 0,
                        pk: *pk != 0,
                        generated: *generated != 0,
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
            name,
            kind,
        })
        .collect())
}

/// Integration tests against a real server, enabled by setting
/// `GRAFT_TEST_MYSQL` to `host:port:database:user:password`.
#[cfg(test)]
mod tests {
    use super::super::test_support::server_from_env;
    use super::*;

    #[tokio::test]
    async fn runs_scripts_and_reads_the_schema() {
        let Some((server, password)) = server_from_env("GRAFT_TEST_MYSQL") else {
            return;
        };
        let password = Some(password.as_str());
        run(
            &server,
            password,
            "DROP TABLE IF EXISTS graft_orders, graft_customers",
            10,
        )
        .await
        .unwrap();
        let created = run(
            &server,
            password,
            "CREATE TABLE graft_customers (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, vip BOOLEAN);\n\
             CREATE TABLE graft_orders (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, customer_id INT, \
               total DECIMAL(10,2), placed_on DATE, \
               FOREIGN KEY (customer_id) REFERENCES graft_customers(id));\n\
             INSERT INTO graft_customers (name, vip) VALUES ('Ada', TRUE), ('Linus', FALSE);",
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
        assert!(orders.columns[0].pk && orders.columns[0].generated);
        assert_eq!(orders.foreign_keys[0].to_table, "graft_customers");
        assert_eq!(orders.foreign_keys[0].to_column, "id");
        let primary = orders.indexes.iter().find(|index| index.primary).unwrap();
        assert_eq!(primary.columns, vec!["id"]);
        assert!(
            orders
                .indexes
                .iter()
                .any(|index| !index.unique && index.columns == vec!["customer_id"]),
            "the foreign key gets its own index"
        );
        let customers = schema
            .iter()
            .find(|table| table.name == "graft_customers")
            .unwrap();
        assert!(customers.columns[1].notnull);

        let version = server_version(&server, password).await.unwrap();
        assert!(version.starts_with("MySQL") || version.starts_with("MariaDB"));
        run(
            &server,
            password,
            "DROP TABLE graft_orders, graft_customers",
            10,
        )
        .await
        .unwrap();
    }
}
