//! What a batch is allowed to do before it reaches a database on Claude's
//! behalf: each statement is sorted from its tokens (see `sql_lexer`), by a
//! list of what is accepted. A statement is
//! - refused when it would break what `execute_write` promises: everything or
//!   nothing, on this database only, with SQL that can be read beforehand;
//! - held for a confirmation when it destroys a lot at once, or when its
//!   effect cannot be told from its text;
//! - let through otherwise.

use super::inserts::Dialect;
use super::row_reach::{add_row_concerns, words_at_own_level};
use super::sql_lexer::{tokenize, Token, TokenKind};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StatementKind {
    /// Changes rows.
    Rows,
    /// Changes the structure; MySQL commits it on its own.
    Structure,
    Read,
}

#[derive(Debug)]
pub struct WriteStatement {
    pub sql: String,
    /// `UPDATE`, or `CREATE TABLE` with its object, to name it to people.
    pub label: String,
    pub kind: StatementKind,
    /// Why it needs a confirmation; empty when it does not.
    pub concerns: Vec<String>,
    names: Vec<NameUse>,
    changed_tables: Vec<String>,
}

/// A name the statement uses, lowercase.
#[derive(Debug)]
struct NameUse {
    name: String,
    is_qualifier: bool,
    is_called: bool,
    is_after_dot: bool,
}

impl WriteStatement {
    /// The first of `candidates` written before a dot (`other.users`).
    pub fn find_qualifier<'a, N: AsRef<str>>(&self, candidates: &'a [N]) -> Option<&'a str> {
        self.find_name(candidates, |used| used.is_qualifier)
    }

    /// The first of `candidates` written before a parenthesis (`purge(…)`).
    pub fn find_called<'a, N: AsRef<str>>(&self, candidates: &'a [N]) -> Option<&'a str> {
        self.find_name(candidates, |used| used.is_called)
    }

    /// The first of `candidates` written after a dot, as a column is: how
    /// PostgreSQL may call a function of a row (`users.purge`).
    pub fn find_attribute<'a, N: AsRef<str>>(&self, candidates: &'a [N]) -> Option<&'a str> {
        self.find_name(candidates, |used| used.is_after_dot)
    }

    pub fn find_changed_table<'a, N: AsRef<str>>(&self, candidates: &'a [N]) -> Option<&'a str> {
        let is_changed = |candidate: &&str| self.changed_tables.contains(&candidate.to_lowercase());
        candidates.iter().map(AsRef::as_ref).find(is_changed)
    }

    fn find_used<'a, N: AsRef<str>>(&self, candidates: &'a [N]) -> Option<&'a str> {
        self.find_name(candidates, |_| true)
    }

    fn find_name<'a, N: AsRef<str>>(
        &self,
        candidates: &'a [N],
        is_wanted: impl Fn(&NameUse) -> bool,
    ) -> Option<&'a str> {
        candidates.iter().map(AsRef::as_ref).find(|candidate| {
            let candidate = candidate.to_lowercase();
            self.names
                .iter()
                .any(|used| is_wanted(used) && used.name == candidate)
        })
    }
}

const TRANSACTION_VERBS: [&str; 9] = [
    "BEGIN",
    "START",
    "COMMIT",
    "END",
    "ROLLBACK",
    "ABORT",
    "SAVEPOINT",
    "RELEASE",
    "XA",
];
const HIDDEN_SQL_VERBS: [&str; 6] = ["DO", "CALL", "EXECUTE", "PREPARE", "DEALLOCATE", "EXEC"];
const ROW_VERBS: [&str; 5] = ["INSERT", "UPDATE", "DELETE", "REPLACE", "MERGE"];
const READ_VERBS: [&str; 3] = ["SELECT", "VALUES", "TABLE"];

/// Objects of one database. Anything else (databases, accounts, servers,
/// events…) reaches further, or carries a password.
const PLAIN_OBJECTS: [&str; 6] = ["TABLE", "INDEX", "VIEW", "SEQUENCE", "TYPE", "DOMAIN"];
/// Objects whose code, or effect on other statements, comes later.
const CODE_OBJECTS: [&str; 6] = [
    "FUNCTION",
    "PROCEDURE",
    "TRIGGER",
    "RULE",
    "POLICY",
    "EXTENSION",
];
/// Words between `CREATE` / `ALTER` / `DROP` and the kind of object.
const OBJECT_MODIFIERS: [&str; 22] = [
    "OR",
    "REPLACE",
    "TEMP",
    "TEMPORARY",
    "GLOBAL",
    "LOCAL",
    "UNLOGGED",
    "UNIQUE",
    "FULLTEXT",
    "SPATIAL",
    "VIRTUAL",
    "MATERIALIZED",
    "RECURSIVE",
    "CONSTRAINT",
    "ONLINE",
    "IGNORE",
    "ALGORITHM",
    "UNDEFINED",
    "MERGE",
    "SQL",
    "SECURITY",
    "INVOKER",
];
/// Parts of an `ALTER` that lose data, or protections of it.
const LOSSY_ALTER_WORDS: [&str; 15] = [
    "DROP",
    "TRUNCATE",
    "DISCARD",
    "EXCHANGE",
    "COALESCE",
    "REORGANIZE",
    "REMOVE",
    "IMPORT",
    "MODIFY",
    "CHANGE",
    "CONVERT",
    "TYPE",
    "IGNORE",
    "DISABLE",
    "DETACH",
];
/// Settings the lexer relies on, or that open a role: PostgreSQL changes them
/// by a function or through a view too.
const SETTING_NAMES: [&str; 2] = ["set_config", "pg_settings"];
/// Native functions that do more than compute. PostgreSQL's come from its own
/// catalog (`write_batch`); these engines don't say.
const MYSQL_ACTING_FUNCTIONS: [&str; 12] = [
    "get_lock",
    "release_lock",
    "release_all_locks",
    "load_file",
    "sleep",
    "benchmark",
    "setval",
    "master_pos_wait",
    "master_gtid_wait",
    "source_pos_wait",
    "wait_for_executed_gtid_set",
    "wait_until_sql_thread_after_gtids",
];
const SQLITE_ACTING_FUNCTIONS: [&str; 6] = [
    "load_extension",
    "readfile",
    "writefile",
    "edit",
    "fts3_tokenizer",
    "sqlite_log",
];

/// The SQL ends up in the project file: past this, it is a file to import.
const MAX_SQL_BYTES: usize = 1024 * 1024;
/// Each level is a call of `add_row_concerns`, and of the server's own parser.
const MAX_NESTED_PARENTHESES: i32 = 500;

/// The statements of `sql`, sorted; an error says why the batch is refused.
pub fn review(sql: &str, dialect: Dialect) -> Result<Vec<WriteStatement>, String> {
    if sql.len() > MAX_SQL_BYTES {
        return Err(format!(
            "The SQL is over {} KB: send it in several calls.",
            MAX_SQL_BYTES / 1024
        ));
    }
    let tokens = tokenize(sql, dialect)?;
    let statements: Vec<WriteStatement> = split_statements(&tokens)?
        .into_iter()
        .map(|tokens| review_statement(sql, tokens, dialect))
        .collect::<Result<_, _>>()?;
    if statements.is_empty() {
        return Err("The SQL holds no statement.".into());
    }
    let only_reads = statements
        .iter()
        .all(|statement| statement.kind == StatementKind::Read);
    if only_reads && dialect == Dialect::Sqlite {
        return Err("This only reads: use run_query.".into());
    }
    let structure = statements
        .iter()
        .find(|statement| statement.kind == StatementKind::Structure);
    match structure {
        Some(structure) if dialect == Dialect::Mysql && statements.len() > 1 => Err(format!(
            "MySQL and MariaDB commit {} on their own, so this batch could not be undone if a \
             statement failed. Send each change of structure alone, in its own call.",
            structure.label
        )),
        _ => Ok(statements),
    }
}

fn review_statement(
    sql: &str,
    tokens: &[Token],
    dialect: Dialect,
) -> Result<WriteStatement, String> {
    check_parentheses(tokens)?;
    let verb = keyword(tokens, 0).ok_or("A statement does not start with a keyword.")?;
    let main = main_statement(tokens)?;
    let main_verb = keyword(main, 0).unwrap_or(verb);
    let mut concerns = Vec::new();
    let mut label = main_verb.to_string();
    let kind = if ROW_VERBS.contains(&main_verb) {
        StatementKind::Rows
    } else if READ_VERBS.contains(&main_verb) {
        review_read(tokens, dialect)?;
        concerns.push(
            "a SELECT may change data through the functions it calls (use run_query if it only reads)"
                .to_string(),
        );
        // PostgreSQL's other spelling of `CREATE TABLE … AS`.
        if words_at_own_level(main).contains(&"INTO") {
            label = "SELECT INTO".into();
        }
        StatementKind::Read
    } else {
        label = review_structure(verb, tokens, dialect, &mut concerns)?;
        StatementKind::Structure
    };
    add_row_concerns(tokens, &mut concerns)?;
    concerns.dedup();
    let (first, last) = (&tokens[0], &tokens[tokens.len() - 1]);
    let mut statement = WriteStatement {
        sql: sql[first.start..last.end].to_string(),
        label,
        kind,
        concerns,
        names: names_used(tokens),
        changed_tables: changed_tables(main, kind),
    };
    review_names(&mut statement, dialect)?;
    Ok(statement)
}

/// What the native names a statement uses tell about it.
fn review_names(statement: &mut WriteStatement, dialect: Dialect) -> Result<(), String> {
    let acting_functions: &[&str] = match dialect {
        Dialect::Postgres => {
            if let Some(name) = statement.find_used(&SETTING_NAMES) {
                return Err(format!(
                    "{name} changes the settings this SQL was checked with, or the role it runs as."
                ));
            }
            &[]
        }
        Dialect::Mysql => &MYSQL_ACTING_FUNCTIONS,
        Dialect::Sqlite => &SQLITE_ACTING_FUNCTIONS,
    };
    if let Some(function) = statement.find_called(acting_functions) {
        let concern = format!(
            "{} calls {function}, which acts outside the rows",
            statement.label
        );
        statement.concerns.push(concern);
    }
    Ok(())
}

/// The tables whose rows a statement changes, in lowercase, with those it
/// joins to choose them.
fn changed_tables(main: &[Token], kind: StatementKind) -> Vec<String> {
    const WORDS_AFTER_TABLES: [&str; 9] = [
        "SET", "WHERE", "SELECT", "VALUES", "VALUE", "TABLE", "WITH", "ORDER", "LIMIT",
    ];
    if kind != StatementKind::Rows {
        return Vec::new();
    }
    let mut depth = 0;
    let mut tables = Vec::new();
    for (index, token) in main.iter().enumerate().skip(1) {
        depth += depth_change(token);
        if keyword(main, index).is_some_and(|word| depth == 0 && WORDS_AFTER_TABLES.contains(&word))
        {
            break;
        }
        if matches!(token.kind, TokenKind::Word | TokenKind::QuotedName) {
            tables.push(token.value.to_lowercase());
        }
    }
    tables
}

fn review_read(tokens: &[Token], dialect: Dialect) -> Result<(), String> {
    if dialect == Dialect::Mysql && has_keyword(tokens, "INTO") {
        return Err("SELECT … INTO is not supported by execute_write.".into());
    }
    Ok(())
}

/// Check a statement that changes the structure; answers its label.
fn review_structure(
    verb: &str,
    tokens: &[Token],
    dialect: Dialect,
    concerns: &mut Vec<String>,
) -> Result<String, String> {
    if has_keyword(tokens, "CONCURRENTLY") {
        return Err(
            "CONCURRENTLY runs outside any transaction, so it could not be undone: leave it out, \
             or write it into a block for the user."
                .into(),
        );
    }
    if dialect == Dialect::Mysql && has_connection_clause(tokens) {
        return Err("A CONNECTION clause reaches another server, and may hold a password.".into());
    }
    if dialect == Dialect::Postgres && changes_rights(tokens) {
        return Err("Owners and rights are for the user to change, in a block.".into());
    }
    match (verb, dialect) {
        ("CREATE" | "ALTER" | "DROP", _) => {
            let object = object_kind(tokens, dialect).ok_or_else(|| refusal_of(verb, tokens))?;
            add_structure_concerns(verb, object, tokens, concerns);
            if dialect == Dialect::Mysql && verb == "ALTER" && has_keyword(tokens, "ENGINE") {
                concerns
                    .push("a change of ENGINE may lose data, transactions or foreign keys".into());
            }
            if verb == "DROP" && dialect == Dialect::Mysql && lists_several_objects(tokens) {
                return Err("MySQL and MariaDB may drop some of these and then fail: drop one object per call.".into());
            }
            Ok(format!("{verb} {object}"))
        }
        ("TRUNCATE", _) => {
            concerns.push("TRUNCATE empties the whole table".into());
            Ok(verb.into())
        }
        ("RENAME", Dialect::Mysql) if keyword(tokens, 1) == Some("TABLE") => {
            Ok("RENAME TABLE".into())
        }
        ("COMMENT" | "REFRESH", Dialect::Postgres) => Ok(verb.into()),
        _ => Err(refusal_of(verb, tokens)),
    }
}

/// `CONNECTION='mysql://…'`, and not a column of that name.
fn has_connection_clause(tokens: &[Token]) -> bool {
    (0..tokens.len()).any(|index| {
        let value = match tokens.get(index + 1) {
            Some(next) if next.is_symbol('=') => tokens.get(index + 2),
            next => next,
        };
        keyword(tokens, index) == Some("CONNECTION")
            && value.is_some_and(|value| value.kind == TokenKind::Text)
    })
}

/// `OWNER TO`, `CREATE SCHEMA … AUTHORIZATION` or a `GRANT` inside it.
fn changes_rights(tokens: &[Token]) -> bool {
    (1..tokens.len()).any(|index| match keyword(tokens, index) {
        // `RENAME [COLUMN] owner TO …` is about a column.
        Some("OWNER") => {
            keyword(tokens, index + 1) == Some("TO")
                && !matches!(keyword(tokens, index - 1), Some("RENAME" | "COLUMN"))
        }
        Some("AUTHORIZATION" | "GRANT") => keyword(tokens, 1) == Some("SCHEMA"),
        _ => false,
    })
}

fn add_structure_concerns(verb: &str, object: &str, tokens: &[Token], concerns: &mut Vec<String>) {
    if verb == "DROP" {
        concerns.push(format!("DROP {object} removes it and what it holds"));
        return;
    }
    if CODE_OBJECTS.contains(&object) {
        concerns.push(format!(
            "a {object} changes what later statements do, beyond this one"
        ));
    }
    if verb == "CREATE" && keyword(tokens, 1) == Some("OR") {
        concerns.push(format!(
            "CREATE OR REPLACE overwrites the {object} that is there"
        ));
    }
    if verb == "ALTER" {
        let lossy_word = LOSSY_ALTER_WORDS
            .iter()
            .find(|word| has_keyword(tokens, word));
        if let Some(word) = lossy_word {
            concerns.push(format!("ALTER {object} … {word} can lose data"));
        }
    }
}

/// Why a statement that is on no list is refused.
fn refusal_of(verb: &str, tokens: &[Token]) -> String {
    let is_autocommit = verb == "SET" && has_keyword(tokens, "AUTOCOMMIT");
    if TRANSACTION_VERBS.contains(&verb) || is_autocommit {
        return format!(
            "{verb} is refused: the whole batch already runs in one transaction, committed at the \
             end or rolled back at the first error."
        );
    }
    if HIDDEN_SQL_VERBS.contains(&verb) {
        return format!(
            "{verb} is refused: the SQL it runs can't be checked beforehand. Send that SQL itself."
        );
    }
    let next = keyword(tokens, 1).unwrap_or_default();
    format!(
        "{} is not supported by execute_write: only changes to the rows and the structure of this \
         database are. Write it into a block with create_block for the user to run.",
        format!("{verb} {next}").trim()
    )
}

/// The kind of object a `CREATE` / `ALTER` / `DROP` is about, when it is one
/// Claude may touch.
fn object_kind(tokens: &[Token], dialect: Dialect) -> Option<&'static str> {
    let mut index = 1;
    loop {
        match keyword(tokens, index) {
            Some("DEFINER") => index = after_definer(tokens, index),
            Some(word) if OBJECT_MODIFIERS.contains(&word) => index += 1,
            None if tokens.get(index)?.is_symbol('=') => index += 1,
            Some("SCHEMA") if dialect == Dialect::Postgres => return Some("SCHEMA"),
            Some(word) => {
                return PLAIN_OBJECTS
                    .into_iter()
                    .chain(CODE_OBJECTS)
                    .find(|object| *object == word)
            }
            None => return None,
        }
    }
}

/// Past `DEFINER = user@host`, or past the bare word of `SQL SECURITY DEFINER`.
fn after_definer(tokens: &[Token], index: usize) -> usize {
    let symbol_at = |index: usize, symbol| {
        tokens
            .get(index)
            .is_some_and(|token| token.is_symbol(symbol))
    };
    if !symbol_at(index + 1, '=') {
        return index + 1;
    }
    let after_user = index + 3;
    if symbol_at(after_user, '@') || symbol_at(after_user, '(') {
        after_user + 2
    } else {
        after_user
    }
}

fn lists_several_objects(tokens: &[Token]) -> bool {
    tokens.iter().any(|token| token.is_symbol(','))
}

/// The statement itself, past the `WITH` queries in front of it.
pub(super) fn main_statement(tokens: &[Token]) -> Result<&[Token], String> {
    if keyword(tokens, 0) != Some("WITH") {
        return Ok(tokens);
    }
    let mut depth = 0;
    for (index, token) in tokens.iter().enumerate() {
        depth += depth_change(token);
        let ends_group = depth == 0 && token.is_symbol(')');
        // `name (columns) AS (query)`: only the main statement or a comma follows the query.
        match keyword(tokens, index + 1) {
            Some(verb)
                if ends_group && (ROW_VERBS.contains(&verb) || READ_VERBS.contains(&verb)) =>
            {
                return Ok(&tokens[index + 1..]);
            }
            Some(word) if ends_group && word != "AS" => {
                return Err(format!(
                    "Can't tell what this WITH statement does ({word} after its queries)."
                ))
            }
            _ => {}
        }
    }
    // Nothing follows the queries: `WITH` itself is on no list, so it is refused.
    Ok(tokens)
}

/// Cut at each `;`, except inside the `BEGIN … END` body of a routine or a trigger.
fn split_statements(tokens: &[Token]) -> Result<Vec<&[Token]>, String> {
    let mut statements = Vec::new();
    let mut start = 0;
    let mut body_depth = 0_usize;
    for (index, token) in tokens.iter().enumerate() {
        if body_depth == 0 && token.is_symbol(';') {
            statements.push(&tokens[start..index]);
            start = index + 1;
        } else if may_have_body(&tokens[start..]) {
            body_depth = body_depth_after(tokens, index, body_depth);
        }
    }
    if body_depth > 0 {
        return Err("A BEGIN has no matching END.".into());
    }
    statements.push(&tokens[start..]);
    statements.retain(|statement| !statement.is_empty());
    Ok(statements)
}

fn may_have_body(statement: &[Token]) -> bool {
    keyword(statement, 0) == Some("CREATE")
        && ["FUNCTION", "PROCEDURE", "TRIGGER"].iter().any(|object| {
            object_kind(statement, Dialect::Mysql).is_some_and(|found| found == *object)
        })
}

fn body_depth_after(tokens: &[Token], index: usize, depth: usize) -> usize {
    // `END IF`, `END LOOP`…: the block that ends was not counted when it began.
    const UNCOUNTED_BLOCKS: [&str; 4] = ["IF", "LOOP", "WHILE", "REPEAT"];
    let closes_case = index > 0 && keyword(tokens, index - 1) == Some("END");
    match keyword(tokens, index) {
        Some("BEGIN") => depth + 1,
        Some("CASE") if depth > 0 && !closes_case => depth + 1,
        Some("END") => {
            let ends_uncounted =
                keyword(tokens, index + 1).is_some_and(|next| UNCOUNTED_BLOCKS.contains(&next));
            depth.saturating_sub(usize::from(!ends_uncounted))
        }
        _ => depth,
    }
}

fn check_parentheses(tokens: &[Token]) -> Result<(), String> {
    let mut depth = 0;
    for token in tokens {
        depth += depth_change(token);
        if depth < 0 {
            break;
        }
        if depth > MAX_NESTED_PARENTHESES {
            return Err(format!(
                "Over {MAX_NESTED_PARENTHESES} parentheses inside one another: simplify the statement."
            ));
        }
    }
    if depth == 0 {
        Ok(())
    } else {
        Err("The parentheses of a statement don't match.".into())
    }
}

/// What is between each pair of outermost parentheses.
pub(super) fn parenthesized_groups(tokens: &[Token]) -> Vec<&[Token]> {
    let mut groups = Vec::new();
    let mut depth = 0;
    let mut start = 0;
    for (index, token) in tokens.iter().enumerate() {
        depth += depth_change(token);
        if depth == 1 && token.is_symbol('(') {
            start = index + 1;
        } else if depth == 0 && token.is_symbol(')') {
            groups.push(&tokens[start..index]);
        }
    }
    groups
}

pub(super) fn depth_change(token: &Token) -> i32 {
    i32::from(token.is_symbol('(')) - i32::from(token.is_symbol(')'))
}

/// The word at `index`, unless it is a name (`t.where`) or a variable (`@where`).
pub(super) fn keyword(tokens: &[Token], index: usize) -> Option<&str> {
    let token = tokens.get(index)?;
    let previous = index.checked_sub(1).and_then(|index| tokens.get(index));
    let is_part_of_name =
        previous.is_some_and(|previous| previous.is_symbol('.') || previous.is_symbol('@'));
    (token.kind == TokenKind::Word && !is_part_of_name).then_some(token.value.as_str())
}

fn has_keyword(tokens: &[Token], wanted: &str) -> bool {
    (0..tokens.len()).any(|index| keyword(tokens, index) == Some(wanted))
}

fn names_used(tokens: &[Token]) -> Vec<NameUse> {
    let is_followed_by = |index: usize, symbol| {
        tokens
            .get(index + 1)
            .is_some_and(|next: &Token| next.is_symbol(symbol))
    };
    tokens
        .iter()
        .enumerate()
        .filter(|(_, token)| matches!(token.kind, TokenKind::Word | TokenKind::QuotedName))
        .map(|(index, token)| NameUse {
            name: token.value.to_lowercase(),
            is_qualifier: is_followed_by(index, '.'),
            is_called: is_followed_by(index, '('),
            is_after_dot: index > 0 && tokens[index - 1].is_symbol('.'),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIALECTS: [Dialect; 3] = [Dialect::Sqlite, Dialect::Postgres, Dialect::Mysql];

    fn concerns(sql: &str, dialect: Dialect) -> Vec<String> {
        review(sql, dialect)
            .unwrap_or_else(|error| panic!("{sql}: {error}"))
            .into_iter()
            .flat_map(|statement| statement.concerns)
            .collect()
    }

    fn refusal(sql: &str, dialect: Dialect) -> String {
        match review(sql, dialect) {
            Err(refusal) => refusal,
            Ok(statements) => panic!("{sql} is accepted: {statements:?}"),
        }
    }

    #[test]
    fn lets_ordinary_changes_through() {
        for sql in [
            "INSERT INTO t (a) VALUES ('DROP TABLE t; DELETE FROM t')",
            "UPDATE t SET a = 1 WHERE id = 2;",
            "DELETE FROM t WHERE id = 2 -- all of them",
            "DELETE FROM t WHERE id IN (SELECT id FROM u)",
            "WITH old AS (SELECT id FROM t WHERE a < 3) DELETE FROM t WHERE id IN (SELECT id FROM old)",
            "CREATE TABLE u (id INTEGER REFERENCES t ON DELETE CASCADE)",
            "CREATE UNIQUE INDEX i ON t (a)",
            "ALTER TABLE t ADD COLUMN b TEXT",
        ] {
            for dialect in DIALECTS {
                assert_eq!(concerns(sql, dialect), Vec::<String>::new(), "{sql}");
            }
        }
    }

    #[test]
    fn tells_the_select_that_creates_a_table() {
        for (sql, label) in [
            ("SELECT * INTO u FROM t", "SELECT INTO"),
            ("WITH a AS (SELECT 1) SELECT * INTO u FROM a", "SELECT INTO"),
            (
                "WITH a AS (INSERT INTO t VALUES (1) RETURNING id) SELECT * FROM a",
                "SELECT",
            ),
        ] {
            assert_eq!(review(sql, Dialect::Postgres).unwrap()[0].label, label);
        }
    }

    #[test]
    fn asks_before_whole_table_changes() {
        for sql in [
            "UPDATE t SET a = 1",
            "DELETE FROM t",
            "delete /* WHERE id = 1 */ from t",
            "DELETE FROM t -- WHERE id = 1",
            "UPDATE t SET a = 'x WHERE id = 1'",
            "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",
            "DELETE FROM t WHERE 1 = 1",
            "DELETE FROM t WHERE (TRUE) ORDER BY id",
            "UPDATE t SET a = t.where",
            "WITH x AS (SELECT 1 FROM u WHERE id = 1) DELETE FROM t",
            "WITH insert AS (SELECT 1) DELETE FROM t",
            "WITH d AS (DELETE FROM t RETURNING id) SELECT * FROM d",
            "INSERT INTO log WITH d AS (DELETE FROM t RETURNING id) SELECT id FROM d WHERE id = 1",
            "INSERT INTO t VALUES (1); DELETE FROM t",
            "DROP TABLE t",
            "TRUNCATE t",
            "ALTER TABLE t DROP COLUMN a",
            "ALTER TABLE t ADD b INT, DROP a",
            "CREATE OR REPLACE VIEW v AS SELECT 1",
            "MERGE INTO t USING u ON t.id = u.id WHEN MATCHED THEN DELETE",
            "CREATE TRIGGER g AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION f()",
        ] {
            assert!(!concerns(sql, Dialect::Postgres).is_empty(), "{sql}");
        }
        assert!(!concerns("UPDATE t SET a = @where", Dialect::Mysql).is_empty());
        assert!(!concerns("DELETE FROM t # WHERE id = 1", Dialect::Mysql).is_empty());
        assert!(!concerns("SELECT purge()", Dialect::Postgres).is_empty());
    }

    #[test]
    fn refuses_what_breaks_the_transaction_or_hides_its_sql() {
        for sql in [
            "BEGIN; DELETE FROM t WHERE id = 1; COMMIT",
            "INSERT INTO t VALUES (1); COMMIT; DELETE FROM t",
            "SAVEPOINT a",
            "ROLLBACK",
            "SET autocommit = 0",
            "DO $$ BEGIN DELETE FROM t; END $$",
            "CALL purge()",
            "EXECUTE purge",
            "PREPARE purge AS DELETE FROM t",
            "EXPLAIN ANALYZE DELETE FROM t",
            "VACUUM",
            "CREATE INDEX CONCURRENTLY i ON t (a)",
            "CREATE DATABASE other",
            "DROP DATABASE app",
            "ALTER SYSTEM SET a = 1",
            "CREATE USER eve PASSWORD 'secret'",
            "GRANT ALL ON t TO eve",
            "COPY t FROM '/etc/passwd'",
            "WITH a AS (SELECT 1) SEARCH DEPTH FIRST BY id SET o DELETE FROM t",
            "INSERT INTO t SELECT set_config('standard_conforming_strings', 'off', false)",
            "INSERT INTO t SELECT pg_catalog.\"set_config\"('role', 'eve', false)",
            "UPDATE pg_settings SET setting = 'off' WHERE name = 'standard_conforming_strings'",
            "INSERT INTO t SELECT U&\"\\0070urge\"()",
            "ALTER TABLE t OWNER TO eve",
            "CREATE SCHEMA s AUTHORIZATION eve",
            "CREATE SCHEMA s GRANT ALL ON t TO eve",
            "(DELETE FROM t)",
            "DELETE FROM t WHERE id = (1",
            "",
            " ; -- nothing",
        ] {
            refusal(sql, Dialect::Postgres);
        }
        for sql in [
            "ATTACH 'other.db' AS other",
            "PRAGMA writable_schema = 1",
            "VACUUM INTO 'copy.db'",
            "SELECT 1",
        ] {
            refusal(sql, Dialect::Sqlite);
        }
        for sql in [
            "/*! DELETE FROM t */",
            "SET PASSWORD = 'x'",
            "LOAD DATA INFILE 'a' INTO TABLE t",
            "CREATE EVENT e ON SCHEDULE EVERY 1 DAY DO DELETE FROM t",
            "CREATE SCHEMA other",
            "DROP TABLE a, b",
            "CREATE TABLE f (id INT) ENGINE=FEDERATED CONNECTION='mysql://u:p@h/d/t'",
            "SELECT * FROM t INTO OUTFILE '/tmp/x'",
            "USE other",
            "LOCK TABLES t WRITE",
        ] {
            refusal(sql, Dialect::Mysql);
        }
    }

    #[test]
    fn refuses_mysql_structure_changes_inside_a_batch() {
        let batch = "INSERT INTO t VALUES (1); CREATE TABLE u (id INT)";
        assert!(refusal(batch, Dialect::Mysql).contains("CREATE TABLE"));
        assert_eq!(review(batch, Dialect::Postgres).unwrap().len(), 2);
        assert!(review("CREATE TABLE u (id INT);", Dialect::Mysql).is_ok());
        let truncate_first = refusal("TRUNCATE t; INSERT INTO t VALUES (1)", Dialect::Mysql);
        assert!(truncate_first.contains("TRUNCATE"));
    }

    #[test]
    fn keeps_the_body_of_a_trigger_in_one_statement() {
        let trigger = "CREATE TRIGGER g AFTER INSERT ON t BEGIN \
                       UPDATE u SET n = CASE WHEN n > 1 THEN 2 ELSE 3 END WHERE id = 1; \
                       DELETE FROM v; END";
        let statements = review(
            &format!("{trigger}; INSERT INTO t VALUES (1)"),
            Dialect::Sqlite,
        )
        .unwrap();
        assert_eq!(statements.len(), 2);
        assert_eq!(statements[0].sql, trigger);
        assert_eq!(statements[1].sql, "INSERT INTO t VALUES (1)");

        let hidden = format!("{trigger}; DELETE FROM t");
        assert_eq!(
            review(&hidden, Dialect::Sqlite).unwrap()[1].concerns.len(),
            1
        );
        refusal("CREATE TRIGGER g BEGIN DELETE FROM t;", Dialect::Sqlite);

        let procedure = "CREATE DEFINER=`root`@`%` PROCEDURE p() BEGIN \
                         IF a THEN DELETE FROM t; END IF; END";
        assert_eq!(review(procedure, Dialect::Mysql).unwrap().len(), 1);
    }

    #[test]
    fn tells_the_names_a_statement_uses() {
        let statement =
            &review("INSERT INTO `Prod` . users SELECT purge(1)", Dialect::Mysql).unwrap()[0];
        assert!(statement.find_qualifier(&["prod"]).is_some());
        assert!(statement.find_qualifier(&["users"]).is_none());
        assert!(statement.find_called(&["PURGE"]).is_some());
        assert_eq!(statement.find_changed_table(&["users"]), Some("users"));

        let sql = "INSERT INTO log (a) SELECT t.purge FROM t";
        let statement = &review(sql, Dialect::Mysql).unwrap()[0];
        assert!(statement.find_attribute(&["purge"]).is_some());
        assert!(statement.find_called(&["purge"]).is_none());
        assert!(statement.find_changed_table(&["t"]).is_none(), "only read");
        let sql = "DELETE a FROM a JOIN b ON a.id = b.id WHERE b.id = 1";
        let statement = &review(sql, Dialect::Mysql).unwrap()[0];
        assert!(statement.find_changed_table(&["b"]).is_some());
    }

    #[test]
    fn asks_before_native_functions_that_act() {
        assert!(!concerns("INSERT INTO t SELECT GET_LOCK('a', 1)", Dialect::Mysql).is_empty());
        assert!(!concerns("INSERT INTO t SELECT load_file('/a')", Dialect::Mysql).is_empty());
        assert!(!concerns(
            "UPDATE t SET a = load_extension('x') WHERE id = 1",
            Dialect::Sqlite
        )
        .is_empty());
        assert!(concerns("UPDATE t SET a = upper(a) WHERE id = 1", Dialect::Mysql).is_empty());
    }

    #[test]
    fn tells_clauses_from_columns_of_the_same_name() {
        for sql in [
            "CREATE TABLE c (connection INT, `engine` INT)",
            "ALTER TABLE c ADD connection VARCHAR(10) DEFAULT 'x'",
        ] {
            assert!(concerns(sql, Dialect::Mysql).is_empty(), "{sql}");
        }
        assert!(concerns("ALTER TABLE t RENAME owner TO boss", Dialect::Postgres).is_empty());
        assert!(!concerns("ALTER TABLE t ENGINE=MyISAM", Dialect::Mysql).is_empty());
    }

    #[test]
    fn limits_what_it_reads() {
        let nested = |depth: usize| {
            let (open, close) = ("(".repeat(depth), ")".repeat(depth));
            format!("UPDATE t SET a = {open}1{close} WHERE id = 1")
        };
        assert!(concerns(&nested(400), Dialect::Sqlite).is_empty());
        assert!(refusal(&nested(200_000), Dialect::Sqlite).contains("parentheses"));
        let long = format!("INSERT INTO t VALUES ('{}')", "a".repeat(MAX_SQL_BYTES));
        assert!(refusal(&long, Dialect::Sqlite).contains("KB"));
    }
}
