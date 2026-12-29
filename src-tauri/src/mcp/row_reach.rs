//! Whether a statement reaches every row of a table, as far as its text says:
//! no `WHERE`, or one whose condition holds whatever the row. Any other
//! condition that is always true (`id > 0`) is not recognised.

use super::sql_lexer::{Token, TokenKind};
use super::write_guard::{depth_change, keyword, main_statement, parenthesized_groups};

/// Words of a condition that name no column.
const CONDITION_WORDS: [&str; 44] = [
    "WHERE",
    "TRUE",
    "FALSE",
    "NULL",
    "UNKNOWN",
    "NOT",
    "AND",
    "OR",
    "XOR",
    "IS",
    "ISNULL",
    "NOTNULL",
    "IN",
    "LIKE",
    "ILIKE",
    "SIMILAR",
    "TO",
    "GLOB",
    "REGEXP",
    "RLIKE",
    "ESCAPE",
    "BETWEEN",
    "EXISTS",
    "SELECT",
    "DISTINCT",
    "FROM",
    "JOIN",
    "AS",
    "ALL",
    "ANY",
    "SOME",
    "CASE",
    "WHEN",
    "THEN",
    "ELSE",
    "END",
    "COLLATE",
    "INTERVAL",
    "CURRENT_DATE",
    "CURRENT_TIME",
    "CURRENT_TIMESTAMP",
    "CURRENT_USER",
    "LOCALTIME",
    "LOCALTIMESTAMP",
];
/// Words whose next name is a table, a type or a collation.
const WORDS_BEFORE_OTHER_NAMES: [&str; 4] = ["FROM", "JOIN", "AS", "COLLATE"];
/// Between two mentions of one column, always true (unless it is null).
const REFLEXIVE_COMPARISONS: [&[&str]; 11] = [
    &["<", "=", ">"],
    &["=", "="],
    &["<", "="],
    &[">", "="],
    &["="],
    &["IS", "NOT", "DISTINCT", "FROM"],
    &["IS"],
    &["LIKE"],
    &["ILIKE"],
    &["GLOB"],
    &["IN", "("],
];
/// What may follow a `WHERE` clause, at its own level.
const CLAUSES_AFTER_WHERE: [&str; 11] = [
    "RETURNING",
    "ORDER",
    "LIMIT",
    "GROUP",
    "HAVING",
    "WINDOW",
    "UNION",
    "EXCEPT",
    "INTERSECT",
    // `ON CONFLICT`, `ON DUPLICATE KEY UPDATE`.
    "ON",
    "FOR",
];
/// Say what an `INSERT` does with a row that is already there.
const OVERWRITING_CLAUSES: [[&str; 2]; 3] =
    [["DO", "UPDATE"], ["DUPLICATE", "KEY"], ["OR", "REPLACE"]];

/// Look for whole-table changes in the statement and in everything between
/// its parentheses, where PostgreSQL's `WITH` hides changes too.
pub fn add_row_concerns(tokens: &[Token], concerns: &mut Vec<String>) -> Result<(), String> {
    let main = main_statement(tokens)?;
    match keyword(main, 0) {
        Some(verb @ ("UPDATE" | "DELETE")) if !has_condition(main) => concerns.push(format!(
            "{verb} has no WHERE that chooses rows by a column: it reaches every row"
        )),
        Some(verb @ ("INSERT" | "REPLACE")) if overwrites_from_a_query(main) => {
            if !has_condition(main) {
                concerns.push(format!(
                    "{verb} overwrites the rows a whole query returns, which may be every row"
                ));
            }
        }
        Some("MERGE") => concerns.push("MERGE may update or delete many rows".into()),
        _ => {}
    }
    for group in parenthesized_groups(tokens) {
        add_row_concerns(group, concerns)?;
    }
    Ok(())
}

fn overwrites_from_a_query(statement: &[Token]) -> bool {
    let words = words_at_own_level(statement);
    let reads_a_query = words.iter().any(|word| ["SELECT", "TABLE"].contains(word))
        || parenthesized_groups(statement)
            .iter()
            .any(|group| matches!(keyword(group, 0), Some("SELECT" | "WITH" | "TABLE")));
    let overwrites = words.first() == Some(&"REPLACE")
        || words
            .windows(2)
            .any(|pair| OVERWRITING_CLAUSES.iter().any(|clause| pair == clause));
    reads_a_query && overwrites
}

pub(super) fn words_at_own_level(statement: &[Token]) -> Vec<&str> {
    let mut depth = 0;
    (0..statement.len())
        .filter_map(|index| {
            depth += depth_change(&statement[index]);
            keyword(statement, index).filter(|_| depth == 0)
        })
        .collect()
}

/// A `WHERE` of the statement itself, not of a subquery, that depends on some
/// column: `WHERE 1 = 1` and `WHERE id = id` reach every row as surely as none.
fn has_condition(statement: &[Token]) -> bool {
    where_clause(statement).is_some_and(|clause| {
        let mut columns = (0..clause.len()).filter(|index| is_column(clause, *index));
        columns.clone().next().is_some()
            && !columns.any(|index| is_compared_to_itself(clause, index))
    })
}

fn where_clause(statement: &[Token]) -> Option<&[Token]> {
    let mut depth = 0;
    let mut start = None;
    for (index, token) in statement.iter().enumerate() {
        depth += depth_change(token);
        let Some(word) = keyword(statement, index).filter(|_| depth == 0) else {
            continue;
        };
        match start {
            None if word == "WHERE" => start = Some(index),
            Some(start) if CLAUSES_AFTER_WHERE.contains(&word) => {
                return Some(&statement[start..index])
            }
            _ => {}
        }
    }
    start.map(|start| &statement[start..])
}

fn is_name(token: &Token) -> bool {
    matches!(token.kind, TokenKind::Word | TokenKind::QuotedName)
}

/// Whether the token at `index` ends the name of a column.
fn is_column(clause: &[Token], index: usize) -> bool {
    let word = keyword(clause, index);
    if !is_name(&clause[index]) || word.is_some_and(|word| CONDITION_WORDS.contains(&word)) {
        return false;
    }
    let is_other_name = clause.get(index + 1).is_some_and(|next| {
        // A schema, a function, or the type of a literal (`DATE '2026-01-01'`).
        next.is_symbol('.') || next.is_symbol('(') || next.kind == TokenKind::Text
    });
    let start = start_of_name(clause, index);
    let follows_other = start.checked_sub(1).is_some_and(|before| {
        clause[before].is_symbol('@')
            || clause[before].is_symbol(':')
            || keyword(clause, before).is_some_and(|word| WORDS_BEFORE_OTHER_NAMES.contains(&word))
    });
    !is_other_name && !follows_other
}

/// Where `schema.table.column`, whose last part is at `index`, starts.
fn start_of_name(tokens: &[Token], mut index: usize) -> usize {
    while index >= 2 && tokens[index - 1].is_symbol('.') {
        index -= 2;
    }
    index
}

/// The column that ends at `index` is on both sides of a comparison.
fn is_compared_to_itself(clause: &[Token], index: usize) -> bool {
    let Some(comparison) = REFLEXIVE_COMPARISONS.iter().find(|comparison| {
        comparison.iter().enumerate().all(|(offset, part)| {
            clause
                .get(index + 1 + offset)
                .is_some_and(|token| token.kind != TokenKind::Text && token.value == *part)
        })
    }) else {
        return false;
    };
    let mut other = index + 1 + comparison.len();
    while clause
        .get(other + 1)
        .is_some_and(|next| next.is_symbol('.'))
    {
        other += 2;
    }
    let is_same = clause
        .get(other)
        .is_some_and(|token| is_name(token) && is_same_name(token, &clause[index]));
    let qualifier =
        |index: usize| (index >= 2 && clause[index - 1].is_symbol('.')).then(|| &clause[index - 2]);
    let is_same_table = match (qualifier(index), qualifier(other)) {
        (Some(one), Some(other)) => is_same_name(one, other),
        _ => true,
    };
    // `id = id + 1` compares something else.
    let is_whole = [start_of_name(clause, index).checked_sub(1), Some(other + 1)]
        .into_iter()
        .flatten()
        .filter_map(|index| clause.get(index))
        .all(|neighbour| {
            neighbour.kind != TokenKind::Symbol
                || ['(', ')', ',']
                    .iter()
                    .any(|symbol| neighbour.is_symbol(*symbol))
        });
    is_same && is_same_table && is_whole
}

fn is_same_name(one: &Token, other: &Token) -> bool {
    one.value.eq_ignore_ascii_case(&other.value)
}

#[cfg(test)]
mod tests {
    use super::super::inserts::Dialect;
    use super::super::sql_lexer::tokenize;
    use super::*;

    fn is_held(sql: &str, dialect: Dialect) -> bool {
        let mut concerns = Vec::new();
        add_row_concerns(&tokenize(sql, dialect).unwrap(), &mut concerns).unwrap();
        !concerns.is_empty()
    }

    #[test]
    fn holds_a_condition_that_chooses_no_row() {
        for condition in [
            "1 = 1",
            "1e0",
            "0xff",
            "'a' = 'a'",
            "(TRUE)",
            "id = id",
            "t.id = id",
            "a = 3 OR id >= id",
            "\"id\" = ID",
            "id IS NOT DISTINCT FROM id",
            "(id) IN (id) OR id IN (id)",
            "id LIKE id",
            "now() = now()",
            "EXISTS (SELECT 1 FROM u)",
            "CURRENT_DATE > DATE '2020-01-01'",
            "1 = CAST('1' AS integer)",
            "1::integer = 1",
        ] {
            let sql = format!("DELETE FROM t WHERE {condition}");
            assert!(is_held(&sql, Dialect::Postgres), "{condition}");
        }
        assert!(is_held(r#"DELETE FROM t WHERE "1""#, Dialect::Mysql));
        assert!(is_held(r#"DELETE FROM t WHERE "id" = 0"#, Dialect::Mysql));
        assert!(is_held("DELETE FROM t WHERE @id = 1", Dialect::Mysql));
        assert!(is_held("DELETE FROM t WHERE id <=> id", Dialect::Mysql));
    }

    #[test]
    fn lets_a_condition_on_a_column_through() {
        for condition in [
            "id = 1",
            "t.id = u.id",
            "id = id + 1",
            "a - id = id",
            "lower(name) = 'a'",
            "id IN (SELECT id FROM u)",
            "EXISTS (SELECT 1 FROM u WHERE u.id = t.id)",
            "\"id\" = 0",
            "date < DATE '2020-01-01'",
            "(done)",
        ] {
            let sql = format!("DELETE FROM t WHERE {condition}");
            assert!(!is_held(&sql, Dialect::Postgres), "{condition}");
        }
    }

    #[test]
    fn holds_an_insert_that_may_overwrite_the_whole_table() {
        for sql in [
            "INSERT INTO t SELECT id, 0 FROM t WHERE true ON CONFLICT (id) DO UPDATE SET n = 0",
            "INSERT INTO t (id, n) (SELECT id, 0 FROM t) ON CONFLICT (id) DO UPDATE SET n = 0",
            "INSERT OR REPLACE INTO t SELECT id, 0 FROM t",
            "REPLACE INTO t SELECT id, 0 FROM t",
            "INSERT INTO t SELECT id, 0 FROM t ON DUPLICATE KEY UPDATE n = 0",
        ] {
            assert!(is_held(sql, Dialect::Sqlite), "{sql}");
        }
        for sql in [
            "INSERT INTO t SELECT id, 0 FROM u",
            "INSERT INTO t VALUES (1, 2) ON CONFLICT (id) DO UPDATE SET n = 0",
            "INSERT INTO t SELECT id, 0 FROM t WHERE id = 1 ON CONFLICT (id) DO UPDATE SET n = 0",
            "REPLACE INTO t VALUES (1, 2)",
            "INSERT INTO t SELECT id, 0 FROM u ON CONFLICT DO NOTHING",
        ] {
            assert!(!is_held(sql, Dialect::Sqlite), "{sql}");
        }
    }
}
