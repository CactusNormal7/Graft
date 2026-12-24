//! Reading a block's SQL the way the app does before running it: `{{name}}`
//! favorites expanded (`src/domain/snippets.ts`), `:name` parameters found
//! (`src/domain/queryParameters.ts`), and the statement that shows a plan.

use crate::db::ConnectionConfig;

/// A saved favorite: SQL a block can reference as `{{name}}`.
#[derive(serde::Deserialize, Clone)]
pub struct Favorite {
    pub name: String,
    pub sql: String,
}

/// Nested favorites deeper than this are left as written, as in the app.
const MAX_FAVORITE_DEPTH: usize = 10;

/// Replace each `{{name}}` with `(its SQL)`, recursively. An unknown name or
/// a cycle is left as written, so the database reports it.
pub fn expand_favorites(sql: &str, favorites: &[Favorite]) -> String {
    expand_with(sql, favorites, &mut Vec::new(), 0)
}

fn expand_with(
    sql: &str,
    favorites: &[Favorite],
    expanding: &mut Vec<String>,
    depth: usize,
) -> String {
    if depth > MAX_FAVORITE_DEPTH {
        return sql.to_string();
    }
    let mut expanded = String::with_capacity(sql.len());
    let mut rest = sql;
    while let Some(start) = rest.find("{{") {
        expanded.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let reference = after_open
            .find("}}")
            .map(|end| (after_open[..end].trim(), end))
            .filter(|(name, _)| is_favorite_name(name));
        let Some((name, end)) = reference else {
            expanded.push_str("{{");
            rest = after_open;
            continue;
        };
        let whole = &rest[start..start + 2 + end + 2];
        match favorites.iter().find(|favorite| favorite.name == name) {
            Some(favorite) if !expanding.iter().any(|seen| seen == name) => {
                let body = favorite.sql.trim().trim_end_matches(';').trim_end();
                expanding.push(name.to_string());
                let inner = expand_with(body, favorites, expanding, depth + 1);
                expanding.pop();
                expanded.push('(');
                expanded.push_str(&inner);
                expanded.push(')');
            }
            _ => expanded.push_str(whole),
        }
        rest = &after_open[end + 2..];
    }
    expanded.push_str(rest);
    expanded
}

fn is_favorite_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "_.-".contains(character))
}

/// The `:name` parameters of `sql`, each once, outside strings, quoted
/// names, comments, dollar-quoted bodies and `::type` casts.
pub fn parameter_names(sql: &str) -> Vec<String> {
    let length = sql.len();
    let mut names: Vec<String> = Vec::new();
    let mut index = 0;
    while index < length {
        if let Some(skip_to) = end_of_skipped_text(sql, index) {
            index = skip_to;
            continue;
        }
        match parameter_name_at(sql, index) {
            Some(name) => {
                index += 1 + name.len();
                if !names.iter().any(|known| known == name) {
                    names.push(name.to_string());
                }
            }
            None => index += 1,
        }
    }
    names
}

/// Where quoted text, a comment or a dollar-quoted body starting at
/// `index` ends; None when none starts there. Works on bytes: every opening
/// it looks for is ASCII, so the offsets it returns are char boundaries.
fn end_of_skipped_text(sql: &str, index: usize) -> Option<usize> {
    let rest = &sql.as_bytes()[index..];
    match rest[0] {
        quote @ (b'\'' | b'"' | b'`') => {
            Some(end_after(sql, &(quote as char).to_string(), index + 1))
        }
        b'-' if rest.starts_with(b"--") => Some(end_after(sql, "\n", index + 2)),
        b'/' if rest.starts_with(b"/*") => Some(end_after(sql, "*/", index + 2)),
        b'$' => {
            let tag_length = dollar_quote_tag_length(rest)?;
            let tag = &sql[index..index + tag_length];
            Some(end_after(sql, tag, index + tag_length))
        }
        _ => None,
    }
}

/// Length of the `$$` or `$tag$` opening `text`, if it opens one.
fn dollar_quote_tag_length(text: &[u8]) -> Option<usize> {
    let name_length = text[1..]
        .iter()
        .take_while(|byte| byte.is_ascii_alphanumeric() || **byte == b'_')
        .count();
    let starts_well = name_length == 0 || !text[1].is_ascii_digit();
    (starts_well && text.get(1 + name_length) == Some(&b'$')).then_some(name_length + 2)
}

/// Just past the next `closing` from `from`, or the end of the text.
fn end_after(sql: &str, closing: &str, from: usize) -> usize {
    sql.get(from..)
        .and_then(|rest| rest.find(closing))
        .map_or(sql.len(), |offset| from + offset + closing.len())
}

fn parameter_name_at(sql: &str, index: usize) -> Option<&str> {
    let bytes = sql.as_bytes();
    if bytes[index] != b':' {
        return None;
    }
    let follows_name_or_colon = index > 0
        && (bytes[index - 1].is_ascii_alphanumeric() || b"_:".contains(&bytes[index - 1]));
    if follows_name_or_colon {
        return None;
    }
    let rest = &sql[index + 1..];
    let starts_well = rest
        .chars()
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_');
    if !starts_well {
        return None;
    }
    let length = rest
        .find(|character: char| !(character.is_ascii_alphanumeric() || character == '_'))
        .unwrap_or(rest.len());
    Some(&rest[..length])
}

/// The statement that shows `sql`'s plan without running it: never ANALYZE.
pub fn explain_statement(connection: &ConnectionConfig, sql: &str) -> String {
    let statement = sql.trim().trim_end_matches(';').trim_end();
    match connection {
        ConnectionConfig::Sqlite { .. } => format!("EXPLAIN QUERY PLAN {statement}"),
        ConnectionConfig::Postgres(_) | ConnectionConfig::Mysql(_) => {
            format!("EXPLAIN {statement}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn favorite(name: &str, sql: &str) -> Favorite {
        Favorite {
            name: name.into(),
            sql: sql.into(),
        }
    }

    #[test]
    fn expands_favorites_recursively_and_leaves_the_rest() {
        let favorites = [
            favorite(
                "recent",
                "SELECT * FROM {{ active }} WHERE seen > now() - interval '1 day';",
            ),
            favorite("active", "SELECT * FROM users WHERE active"),
            favorite("loop", "SELECT * FROM {{loop}}"),
        ];
        assert_eq!(
            expand_favorites("SELECT count(*) FROM {{recent}} r, {{unknown}} u", &favorites),
            "SELECT count(*) FROM (SELECT * FROM (SELECT * FROM users WHERE active) WHERE seen > now() - interval '1 day') r, {{unknown}} u"
        );
        assert_eq!(
            expand_favorites("{{loop}}", &favorites),
            "(SELECT * FROM {{loop}})"
        );
        assert_eq!(
            expand_favorites("SELECT '{{' || x", &favorites),
            "SELECT '{{' || x"
        );
    }

    #[test]
    fn finds_parameters_but_not_casts_strings_or_bodies() {
        let sql =
            "SELECT :id, :name, x::int, ':skip', \"a:b\", $$ :body $$ -- :comment\nWHERE y = :id";
        assert_eq!(parameter_names(sql), ["id", "name"]);
        assert!(parameter_names("SET @x := 1").is_empty());
        assert_eq!(
            parameter_names("SELECT 'été', \"crème\" FROM t WHERE c = :città"),
            ["citt"]
        );
    }

    #[test]
    fn explains_without_running() {
        let sqlite = ConnectionConfig::Sqlite {
            path: "/a.db".into(),
        };
        assert_eq!(
            explain_statement(&sqlite, " SELECT 1; "),
            "EXPLAIN QUERY PLAN SELECT 1"
        );
    }
}
