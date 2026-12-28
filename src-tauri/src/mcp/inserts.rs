//! INSERT statements reproducing a query result, for the `generate_inserts`
//! tool. A Rust port of the app's `generateInserts` (`src/domain/orm.ts`,
//! shape detection from `src/domain/resultShape.ts`), kept to the same rules:
//! - a table matches when it has at least 60 % of the columns (views
//!   excluded, the narrower table on a tie); only its columns are written;
//! - when a JOIN result has a parent → children shape and both sides match a
//!   table, each parent is inserted followed by its children, the foreign key
//!   filled with the parent's selected key, or else with the key of the row
//!   just inserted;
//! - otherwise one INSERT per row, into `«table»` when nothing matches.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::db::{ColumnInfo, ConnectionConfig, ForeignKey, QueryResult, TableInfo};

/// Minimum share of result columns a table must have to be the target.
const MATCH_THRESHOLD: f64 = 0.6;
/// Stands for the table when none matches: the user replaces it.
const UNKNOWN_TABLE: &str = "«table»";
/// Separates the cells of a row key; it cannot appear in a rendered cell.
const KEY_SEPARATOR: char = '\u{1f}';

#[derive(Clone, Copy, PartialEq)]
pub enum Dialect {
    Sqlite,
    Postgres,
    Mysql,
}

impl Dialect {
    pub fn of(connection: &ConnectionConfig) -> Self {
        match connection {
            ConnectionConfig::Sqlite { .. } => Dialect::Sqlite,
            ConnectionConfig::Postgres(_) => Dialect::Postgres,
            ConnectionConfig::Mysql(_) => Dialect::Mysql,
        }
    }
}

pub struct InsertScript {
    pub sql: String,
    pub warnings: Vec<String>,
}

/// INSERTs reproducing `result`: parent → children when the JOIN shape maps
/// to two tables, else one INSERT per row.
pub fn generate_inserts(
    result: &QueryResult,
    tables: &[TableInfo],
    dialect: Dialect,
) -> InsertScript {
    let mut warnings = Vec::new();
    if result.columns.is_empty() || result.rows.is_empty() {
        warnings.push("Result is empty — nothing to generate.".into());
        return InsertScript {
            sql: String::new(),
            warnings,
        };
    }
    if result.truncated {
        warnings.push(format!(
            "Result was truncated: only the {} loaded rows are exported.",
            result.rows.len()
        ));
    }
    if !result.opaque_cells.is_empty() {
        warnings.push(format!(
            "The result only has a label for {} binary or special value(s): written as NULL.",
            result.opaque_cells.len()
        ));
    }
    let result = &without_labels(result);
    if let Some(shape) = detect_nested_shape(result) {
        if let Some(sql) = relational_inserts(result, &shape, tables, dialect, &mut warnings) {
            return InsertScript { sql, warnings };
        }
        warnings.push(
            "Could not map both sides of the relation to tables — falling back to flat INSERTs."
                .into(),
        );
    }
    let sql = flat_inserts(result, tables, dialect, &mut warnings);
    InsertScript { sql, warnings }
}

/// The result with NULL in place of the labels standing for values it doesn't
/// have (see `QueryResult::opaque_cells`).
fn without_labels(result: &QueryResult) -> QueryResult {
    let mut result = result.clone();
    for &(row, column) in &result.opaque_cells {
        result.rows[row][column] = Value::Null;
    }
    result
}

fn flat_inserts(
    result: &QueryResult,
    tables: &[TableInfo],
    dialect: Dialect,
    warnings: &mut Vec<String>,
) -> String {
    let table = match_table(&result.columns, tables);
    let name = table.map_or(UNKNOWN_TABLE, |table| table.name.as_str());
    match table {
        Some(table) => warnings.push(format!("Mapped rows → \"{}\".", table.name)),
        None => warnings.push(format!(
            "No matching table found — replace {UNKNOWN_TABLE} with the target table name."
        )),
    }
    let all: Vec<usize> = (0..result.columns.len()).collect();
    let kept = keep_known(result, &all, table, name, warnings);
    let columns = column_names(result, &kept);
    let statements: Vec<String> = result
        .rows
        .iter()
        .map(|row| {
            let values: Vec<String> = kept
                .iter()
                .map(|&index| literal(dialect, cell(row, index)))
                .collect();
            insert_statement(dialect, name, &columns, &values)
        })
        .collect();
    format!("{}\n", statements.join("\n"))
}

fn relational_inserts(
    result: &QueryResult,
    shape: &NestedShape,
    tables: &[TableInfo],
    dialect: Dialect,
    warnings: &mut Vec<String>,
) -> Option<String> {
    let parent_table = match_table(&column_names(result, &shape.parent), tables)?;
    let child_table = match_table(&column_names(result, &shape.child), tables)?;
    let foreign_key = find_foreign_key(child_table, parent_table);
    if foreign_key.is_none() {
        warnings.push(format!(
            "No foreign key found from \"{}\" to \"{}\" — child rows are inserted without linking.",
            child_table.name, parent_table.name
        ));
    }
    warnings.push(format!(
        "Mapped parent → \"{}\", children → \"{}\".",
        parent_table.name, child_table.name
    ));
    let parent_kept = keep_known(
        result,
        &shape.parent,
        Some(parent_table),
        &parent_table.name,
        warnings,
    );
    let child_kept = keep_known(
        result,
        &shape.child,
        Some(child_table),
        &child_table.name,
        warnings,
    );
    let parent_columns = column_names(result, &parent_kept);
    let child_columns = column_names(result, &child_kept);
    let key_column = foreign_key.and_then(|key| {
        let explicit = (!key.to_column.is_empty()).then(|| key.to_column.clone());
        explicit.or_else(|| {
            parent_table
                .columns
                .iter()
                .find(|column| column.pk)
                .map(|column| column.name.clone())
        })
    });
    let selected_key = key_column.as_deref().and_then(|key| {
        parent_kept
            .iter()
            .copied()
            .find(|&index| result.columns[index].eq_ignore_ascii_case(key))
    });

    let mut statements = Vec::new();
    for (parent_row, children) in nested_groups(result, shape) {
        let parent_values: Vec<String> = parent_kept
            .iter()
            .map(|&index| literal(dialect, cell(parent_row, index)))
            .collect();
        statements.push(insert_statement(
            dialect,
            &parent_table.name,
            &parent_columns,
            &parent_values,
        ));
        let link = foreign_key.map(|_| match selected_key {
            Some(index) => literal(dialect, cell(parent_row, index)),
            None => last_inserted_key(dialect, &parent_table.name, key_column.as_deref()),
        });
        for child in children {
            let mut columns = child_columns.clone();
            let mut values: Vec<String> = child_kept
                .iter()
                .map(|&index| literal(dialect, cell(child, index)))
                .collect();
            if let (Some(key), Some(link)) = (foreign_key, &link) {
                if !columns
                    .iter()
                    .any(|column| column.eq_ignore_ascii_case(&key.column))
                {
                    columns.push(key.column.clone());
                    values.push(link.clone());
                }
            }
            statements.push(insert_statement(
                dialect,
                &child_table.name,
                &columns,
                &values,
            ));
        }
        statements.push(String::new());
    }
    Some(format!("{}\n", statements.join("\n").trim()))
}

/// Best table for a set of column names (see the module documentation).
pub fn match_table<'a>(columns: &[String], tables: &'a [TableInfo]) -> Option<&'a TableInfo> {
    if columns.is_empty() {
        return None;
    }
    let mut best: Option<(&TableInfo, f64)> = None;
    for table in tables.iter().filter(|table| table.kind == "table") {
        let hits = columns
            .iter()
            .filter(|column| has_column(table, column))
            .count();
        let score = hits as f64 / columns.len() as f64;
        let is_better = match best {
            None => score > 0.0,
            Some((current, best_score)) => {
                score > best_score
                    || (score == best_score && table.columns.len() < current.columns.len())
            }
        };
        if is_better {
            best = Some((table, score));
        }
    }
    best.filter(|(_, score)| *score >= MATCH_THRESHOLD)
        .map(|(table, _)| table)
}

/// The result columns among `indexes` that `table` has and can be given a
/// value for; the others are named in a warning. Without a table, all are kept.
fn keep_known(
    result: &QueryResult,
    indexes: &[usize],
    table: Option<&TableInfo>,
    table_name: &str,
    warnings: &mut Vec<String>,
) -> Vec<usize> {
    let Some(table) = table else {
        return indexes.to_vec();
    };
    let (kept, dropped): (Vec<usize>, Vec<usize>) = indexes.iter().partition(|&&index| {
        find_column(table, &result.columns[index]).is_some_and(|column| !column.computed)
    });
    let (computed, unknown): (Vec<usize>, Vec<usize>) = dropped
        .iter()
        .partition(|&&index| has_column(table, &result.columns[index]));
    if !unknown.is_empty() {
        let names = column_names(result, &unknown).join(", ");
        warnings.push(format!("Ignored columns not in \"{table_name}\": {names}."));
    }
    if !computed.is_empty() {
        let names = column_names(result, &computed).join(", ");
        warnings.push(format!(
            "Ignored columns computed by \"{table_name}\": {names}."
        ));
    }
    kept
}

fn find_foreign_key<'a>(child: &'a TableInfo, parent: &TableInfo) -> Option<&'a ForeignKey> {
    child
        .foreign_keys
        .iter()
        .find(|key| key.to_table.eq_ignore_ascii_case(&parent.name))
}

fn find_column<'a>(table: &'a TableInfo, name: &str) -> Option<&'a ColumnInfo> {
    table
        .columns
        .iter()
        .find(|column| column.name.eq_ignore_ascii_case(name))
}

fn has_column(table: &TableInfo, name: &str) -> bool {
    find_column(table, name).is_some()
}

fn column_names(result: &QueryResult, indexes: &[usize]) -> Vec<String> {
    indexes
        .iter()
        .map(|&index| result.columns[index].clone())
        .collect()
}

fn cell(row: &[Value], index: usize) -> &Value {
    row.get(index).unwrap_or(&Value::Null)
}

/// Parent / child column split of a JOIN result.
#[derive(Debug, PartialEq)]
pub struct NestedShape {
    pub parent: Vec<usize>,
    pub child: Vec<usize>,
}

/// Left to right, a column stays "parent" while it is constant inside every
/// group of the parent columns already chosen; the first column that varies
/// starts the child columns. None when nothing would collapse.
pub fn detect_nested_shape(result: &QueryResult) -> Option<NestedShape> {
    let column_count = result.columns.len();
    if column_count < 2 || result.rows.len() < 2 {
        return None;
    }
    let mut keys: Vec<String> = result
        .rows
        .iter()
        .map(|row| cell_key(cell(row, 0)))
        .collect();
    let mut parent = vec![0];
    for column in 1..column_count {
        if !is_constant_within_keys(result, &keys, column) {
            break;
        }
        parent.push(column);
        for (key, row) in keys.iter_mut().zip(&result.rows) {
            key.push(KEY_SEPARATOR);
            key.push_str(&cell_key(cell(row, column)));
        }
    }
    let child: Vec<usize> = (parent.len()..column_count).collect();
    let distinct_keys: HashSet<&String> = keys.iter().collect();
    (!child.is_empty() && distinct_keys.len() < keys.len()).then_some(NestedShape { parent, child })
}

fn is_constant_within_keys(result: &QueryResult, keys: &[String], column: usize) -> bool {
    let mut first_value: HashMap<&str, &Value> = HashMap::new();
    result.rows.iter().zip(keys).all(|(row, key)| {
        let value = cell(row, column);
        *first_value.entry(key.as_str()).or_insert(value) == value
    })
}

/// Type-tagged, so 1 and "1" stay apart as in the app.
fn cell_key(value: &Value) -> String {
    value.to_string()
}

/// Rows grouped by parent tuple, in order: a representative row and its
/// distinct children. LEFT JOIN rows whose child cells are all NULL are not
/// children.
fn nested_groups<'a>(
    result: &'a QueryResult,
    shape: &NestedShape,
) -> Vec<(&'a [Value], Vec<&'a [Value]>)> {
    let key_of = |row: &[Value], indexes: &[usize]| {
        indexes
            .iter()
            .map(|&index| cell_key(cell(row, index)))
            .collect::<Vec<_>>()
            .join(&KEY_SEPARATOR.to_string())
    };
    let mut groups: Vec<(&[Value], Vec<&[Value]>)> = Vec::new();
    let mut group_of_key: HashMap<String, usize> = HashMap::new();
    let mut seen_children: Vec<HashSet<String>> = Vec::new();
    for row in &result.rows {
        let position = *group_of_key
            .entry(key_of(row, &shape.parent))
            .or_insert_with(|| {
                groups.push((row, Vec::new()));
                seen_children.push(HashSet::new());
                groups.len() - 1
            });
        if shape.child.iter().all(|&index| cell(row, index).is_null()) {
            continue;
        }
        if seen_children[position].insert(key_of(row, &shape.child)) {
            groups[position].1.push(row);
        }
    }
    groups
}

/// Value of `column` on the row last inserted into `table`, as a subquery.
/// Unlike "last insert id" functions it stays right after the first child is
/// inserted. PostgreSQL and MySQL have no rowid: the key gives the order.
fn last_inserted_key(dialect: Dialect, table: &str, column: Option<&str>) -> String {
    let table = quote_table_name(dialect, table);
    if dialect == Dialect::Sqlite {
        let column = column.map_or_else(
            || "rowid".to_string(),
            |column| quote_identifier(dialect, column),
        );
        return format!("(SELECT {column} FROM {table} ORDER BY rowid DESC LIMIT 1)");
    }
    let column = quote_identifier(dialect, column.unwrap_or("id"));
    format!("(SELECT {column} FROM {table} ORDER BY {column} DESC LIMIT 1)")
}

fn insert_statement(
    dialect: Dialect,
    table: &str,
    columns: &[String],
    values: &[String],
) -> String {
    let target = quote_table_name(dialect, table);
    if columns.is_empty() {
        return match dialect {
            Dialect::Mysql => format!("INSERT INTO {target} () VALUES ();"),
            _ => format!("INSERT INTO {target} DEFAULT VALUES;"),
        };
    }
    let columns: Vec<String> = columns
        .iter()
        .map(|column| quote_identifier(dialect, column))
        .collect();
    format!(
        "INSERT INTO {target} ({}) VALUES ({});",
        columns.join(", "),
        values.join(", ")
    )
}

fn quote_identifier(dialect: Dialect, name: &str) -> String {
    match dialect {
        Dialect::Mysql => format!("`{}`", name.replace('`', "``")),
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    }
}

/// On PostgreSQL a relation outside the search_path is named `schema.table`:
/// each part is quoted on its own.
fn quote_table_name(dialect: Dialect, name: &str) -> String {
    match name.split_once('.') {
        Some((schema, table)) if dialect == Dialect::Postgres => format!(
            "{}.{}",
            quote_identifier(dialect, schema),
            quote_identifier(dialect, table)
        ),
        _ => quote_identifier(dialect, name),
    }
}

/// A JSON cell as a SQL literal. MySQL also reads backslashes as escapes.
fn literal(dialect: Dialect, value: &Value) -> String {
    let text = match value {
        Value::Null => return "NULL".into(),
        Value::Bool(true) if dialect == Dialect::Postgres => return "TRUE".into(),
        Value::Bool(false) if dialect == Dialect::Postgres => return "FALSE".into(),
        Value::Bool(flag) => return if *flag { "1" } else { "0" }.into(),
        Value::Number(number) => return number.to_string(),
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    let escaped = if dialect == Dialect::Mysql {
        text.replace('\\', "\\\\")
    } else {
        text
    };
    format!("'{}'", escaped.replace('\'', "''"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn table(name: &str, kind: &str, columns: &[&str]) -> TableInfo {
        TableInfo {
            name: name.into(),
            schema: None,
            kind: kind.into(),
            materialized: false,
            columns: columns
                .iter()
                .map(|column| ColumnInfo {
                    name: (*column).into(),
                    data_type: String::new(),
                    notnull: false,
                    pk: false,
                    generated: false,
                    computed: false,
                    default: None,
                })
                .collect(),
            foreign_keys: vec![],
            indexes: vec![],
            triggers: vec![],
            estimated_rows: None,
            checks: vec![],
            definition: None,
        }
    }

    fn result(columns: &[&str], rows: Vec<Vec<Value>>) -> QueryResult {
        QueryResult {
            opaque_cells: Vec::new(),
            columns: columns.iter().map(|column| column.to_string()).collect(),
            total_rows: rows.len(),
            rows,
            rows_affected: 0,
            elapsed_ms: 0,
            truncated: false,
            earlier_result_sets: vec![],
        }
    }

    fn users_and_reviews() -> Vec<TableInfo> {
        let mut users = table("users", "table", &["id", "name"]);
        users.columns[0].pk = true;
        let mut reviews = table("reviews", "table", &["id", "body", "user_id"]);
        reviews.foreign_keys.push(ForeignKey {
            column: "user_id".into(),
            to_table: "users".into(),
            to_column: "id".into(),
        });
        vec![users, reviews]
    }

    fn joined() -> QueryResult {
        result(
            &["name", "body"],
            vec![
                vec![json!("ann"), json!("r1")],
                vec![json!("ann"), json!("r2")],
                vec![json!("bob"), Value::Null],
            ],
        )
    }

    #[test]
    fn links_children_to_the_key_of_the_parent_just_inserted() {
        let sqlite = generate_inserts(&joined(), &users_and_reviews(), Dialect::Sqlite).sql;
        let key = "(SELECT \"id\" FROM \"users\" ORDER BY rowid DESC LIMIT 1)";
        assert_eq!(
            sqlite.lines().collect::<Vec<_>>(),
            [
                "INSERT INTO \"users\" (\"name\") VALUES ('ann');".to_string(),
                format!("INSERT INTO \"reviews\" (\"body\", \"user_id\") VALUES ('r1', {key});"),
                format!("INSERT INTO \"reviews\" (\"body\", \"user_id\") VALUES ('r2', {key});"),
                String::new(),
                "INSERT INTO \"users\" (\"name\") VALUES ('bob');".to_string(),
            ],
            "the all-NULL LEFT JOIN row adds no child"
        );
        let mysql = generate_inserts(&joined(), &users_and_reviews(), Dialect::Mysql).sql;
        assert!(
            mysql.contains("VALUES ('r1', (SELECT `id` FROM `users` ORDER BY `id` DESC LIMIT 1));"),
            "{mysql}"
        );
    }

    #[test]
    fn uses_the_selected_parent_key() {
        let data = result(
            &["id", "name", "body"],
            vec![
                vec![json!(7), json!("ann"), json!("r1")],
                vec![json!(7), json!("ann"), json!("r2")],
            ],
        );
        let sql = generate_inserts(&data, &users_and_reviews(), Dialect::Postgres).sql;
        assert!(sql.contains("VALUES ('r2', 7);"), "{sql}");
    }

    #[test]
    fn matches_the_best_table_excluding_views() {
        let tables = [
            table("users_view", "view", &["id", "name"]),
            table("users", "table", &["id", "name", "email", "created_at"]),
            table("people", "table", &["id", "name", "email"]),
        ];
        let columns = ["id", "NAME", "email"].map(String::from);
        assert_eq!(
            match_table(&columns, &tables).unwrap().name,
            "people",
            "the narrower wins a tie"
        );
        assert!(match_table(&["x".into(), "y".into()], &tables).is_none());
    }

    #[test]
    fn writes_one_insert_per_row_with_each_dialect() {
        let tables = [table("audit.users", "table", &["id", "name", "active"])];
        let rows = vec![
            vec![json!(1), json!("O'Hara \\o/"), json!(true), json!(9)],
            vec![json!(2), Value::Null, json!(false), json!(9)],
        ];
        let data = result(&["id", "name", "active", "total"], rows);
        let postgres = generate_inserts(&data, &tables, Dialect::Postgres);
        assert_eq!(
            postgres.sql,
            "INSERT INTO \"audit\".\"users\" (\"id\", \"name\", \"active\") VALUES (1, 'O''Hara \\o/', TRUE);\n\
             INSERT INTO \"audit\".\"users\" (\"id\", \"name\", \"active\") VALUES (2, NULL, FALSE);\n"
        );
        assert!(postgres
            .warnings
            .contains(&"Ignored columns not in \"audit.users\": total.".to_string()));
        let mysql = generate_inserts(&data, &tables, Dialect::Mysql).sql;
        assert!(mysql.starts_with(
            "INSERT INTO `audit.users` (`id`, `name`, `active`) VALUES (1, 'O''Hara \\\\o/', 1);"
        ));
    }

    #[test]
    fn writes_neither_labels_nor_computed_columns() {
        let mut files = table("files", "table", &["name", "content", "size"]);
        files.columns[2].computed = true;
        let row = vec![json!("<3 bytes>"), json!("<3 bytes>"), json!(3)];
        let mut data = result(&["name", "content", "size"], vec![row]);
        data.opaque_cells = vec![(0, 1)];
        let script = generate_inserts(&data, &[files], Dialect::Sqlite);
        assert_eq!(
            script.sql,
            "INSERT INTO \"files\" (\"name\", \"content\") VALUES ('<3 bytes>', NULL);\n"
        );
        assert!(script
            .warnings
            .contains(&"Ignored columns computed by \"files\": size.".to_string()));
    }

    #[test]
    fn writes_a_placeholder_when_no_table_matches() {
        let data = result(&["x"], vec![vec![json!(1)]]);
        let script = generate_inserts(&data, &[], Dialect::Sqlite);
        assert_eq!(script.sql, "INSERT INTO \"«table»\" (\"x\") VALUES (1);\n");
    }
}
