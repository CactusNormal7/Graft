//! Reading the statements `SHOW GRANTS` answers with. MySQL and MariaDB write
//! them the same way: identifiers in backticks, privileges in capitals.

use super::mysql_access::TABLE_PRIVILEGES;

#[derive(Debug, PartialEq, Clone)]
pub(super) enum GrantScope {
    Server,
    /// A database name, or a pattern of names.
    Database(String),
    Table(String, String),
}

/// One `GRANT … ON …` line, kept to the privileges that bear on tables.
#[derive(Debug, PartialEq, Clone)]
pub(super) struct ParsedGrant {
    pub scope: GrantScope,
    /// Each privilege with the columns it is limited to (none: all of them).
    pub privileges: Vec<(String, Vec<String>)>,
    pub is_grantable: bool,
}

impl ParsedGrant {
    /// What this grant holds that `others` do not.
    pub fn without(self, others: &[Self]) -> Self {
        let is_known = |privilege: &(String, Vec<String>)| {
            others
                .iter()
                .any(|other| other.scope == self.scope && other.privileges.contains(privilege))
        };
        let privileges = self
            .privileges
            .iter()
            .filter(|privilege| !is_known(privilege))
            .cloned()
            .collect();
        Self { privileges, ..self }
    }
}

/// The grant a line of `SHOW GRANTS` describes; `None` for the lines about
/// something else: a role, a routine, the default role.
pub(super) fn parse_grant(line: &str) -> Option<ParsedGrant> {
    let after_verb = line.strip_prefix("GRANT ")?;
    let object_start = find_unquoted(after_verb, " ON ")?;
    let after_on = &after_verb[object_start + " ON ".len()..];
    let object_end = find_unquoted(after_on, " TO ")?;
    let scope = parse_scope(&after_on[..object_end])?;
    let privileges = parse_privileges(&after_verb[..object_start]);
    let is_grantable = after_on[object_end..].contains(" WITH GRANT OPTION");
    Some(ParsedGrant {
        scope,
        privileges,
        is_grantable,
    })
}

/// Where `needle` first appears outside a quoted identifier.
fn find_unquoted(text: &str, needle: &str) -> Option<usize> {
    let mut is_quoted = false;
    for (position, character) in text.char_indices() {
        if !is_quoted && text[position..].starts_with(needle) {
            return Some(position);
        }
        if character == '`' {
            is_quoted = !is_quoted;
        }
    }
    None
}

/// `*.*`, `` `app`.* `` or `` `app`.`orders` ``; `None` for a routine or a proxy.
fn parse_scope(object: &str) -> Option<GrantScope> {
    if object == "*.*" {
        return Some(GrantScope::Server);
    }
    if !object.starts_with('`') {
        return None;
    }
    let separator = find_unquoted(object, ".")?;
    let database = unquote(&object[..separator]);
    match &object[separator + 1..] {
        "*" => Some(GrantScope::Database(database)),
        table => Some(GrantScope::Table(database, unquote(table))),
    }
}

fn unquote(identifier: &str) -> String {
    identifier
        .trim()
        .trim_start_matches('`')
        .strip_suffix('`')
        .unwrap_or(identifier)
        .replace("``", "`")
}

/// `` SELECT (`a`, `b`), INSERT `` → each privilege with its columns.
fn parse_privileges(list: &str) -> Vec<(String, Vec<String>)> {
    let mut privileges = Vec::new();
    let mut rest = list;
    while !rest.is_empty() {
        let end = next_separator(rest);
        let item = rest[..end].trim();
        rest = rest.get(end + 1..).unwrap_or_default();

        let columns_start = find_unquoted(item, "(");
        let name = item[..columns_start.unwrap_or(item.len())].trim();
        let columns = columns_start.map_or(Vec::new(), |start| {
            split_list(item[start + 1..].trim_end_matches(')'))
        });
        if name == "ALL PRIVILEGES" {
            privileges.extend(TABLE_PRIVILEGES.map(|privilege| (privilege.to_owned(), Vec::new())));
        } else if TABLE_PRIVILEGES.contains(&name) {
            privileges.push((name.to_owned(), columns));
        }
    }
    privileges
}

/// The end of the first item of a list: a comma outside quotes and parentheses.
fn next_separator(list: &str) -> usize {
    let mut is_quoted = false;
    let mut depth = 0;
    for (position, character) in list.char_indices() {
        match character {
            '`' => is_quoted = !is_quoted,
            '(' if !is_quoted => depth += 1,
            ')' if !is_quoted => depth -= 1,
            ',' if !is_quoted && depth == 0 => return position,
            _ => {}
        }
    }
    list.len()
}

fn split_list(columns: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut rest = columns;
    while !rest.is_empty() {
        let end = next_separator(rest);
        names.push(unquote(&rest[..end]));
        rest = rest.get(end + 1..).unwrap_or_default().trim_start();
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    fn privilege(name: &str, columns: &[&str]) -> (String, Vec<String>) {
        (
            name.into(),
            columns.iter().map(|&column| column.into()).collect(),
        )
    }

    #[test]
    fn reads_a_table_grant_with_its_columns() {
        let grant = parse_grant(
            "GRANT SELECT (`a, b`, `c`), INSERT, CREATE VIEW ON `my.app`.`odd``name` TO `bob`@`%` WITH GRANT OPTION",
        );
        assert_eq!(
            grant,
            Some(ParsedGrant {
                scope: GrantScope::Table("my.app".into(), "odd`name".into()),
                privileges: vec![
                    privilege("SELECT", &["a, b", "c"]),
                    privilege("INSERT", &[]),
                    privilege("CREATE VIEW", &[]),
                ],
                is_grantable: true,
            })
        );
    }

    #[test]
    fn reads_the_scope_of_wide_grants() {
        let on_server = parse_grant("GRANT SELECT, SUPER ON *.* TO `bob`@`%`").unwrap();
        assert_eq!(on_server.scope, GrantScope::Server);
        assert_eq!(on_server.privileges, vec![privilege("SELECT", &[])]);

        let on_database = parse_grant("GRANT ALL PRIVILEGES ON `app\\_%`.* TO `bob`@`%`").unwrap();
        assert_eq!(on_database.scope, GrantScope::Database("app\\_%".into()));
        assert_eq!(on_database.privileges.len(), TABLE_PRIVILEGES.len());
    }

    #[test]
    fn ignores_the_lines_that_grant_nothing_on_tables() {
        for line in [
            "GRANT `r2`@`%` TO `bob`@`%`",
            "GRANT EXECUTE ON PROCEDURE `app`.`p` TO `bob`@`%`",
            "GRANT PROXY ON ''@'' TO 'root'@'localhost' WITH GRANT OPTION",
            "SET DEFAULT ROLE `r2` FOR `bob`@`%`",
        ] {
            assert_eq!(parse_grant(line), None, "{line}");
        }
    }
}
