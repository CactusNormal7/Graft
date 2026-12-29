//! Cutting SQL into tokens the way each engine reads it, so that
//! `write_guard` judges what the server will run and not what a string or a
//! comment says. Anything it cannot read for sure (an unterminated quote, a
//! comment MySQL executes) is an error, never a guess.

use super::inserts::Dialect;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TokenKind {
    /// A keyword or an unquoted name.
    Word,
    /// A quoted name; in MySQL also `"…"`, a string or a name by its settings.
    QuotedName,
    Text,
    Number,
    Symbol,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    pub kind: TokenKind,
    /// Uppercase for a word, unquoted for a quoted name, as written otherwise.
    pub value: String,
    /// Where it is in the SQL, in bytes.
    pub start: usize,
    pub end: usize,
}

impl Token {
    pub fn is_symbol(&self, symbol: char) -> bool {
        self.kind == TokenKind::Symbol && self.value.starts_with(symbol)
    }
}

pub fn tokenize(sql: &str, dialect: Dialect) -> Result<Vec<Token>, String> {
    if sql.contains('\0') {
        return Err("The SQL holds a null character.".into());
    }
    let mut lexer = Lexer {
        sql,
        dialect,
        position: 0,
        tokens: Vec::new(),
    };
    while lexer.position < sql.len() {
        lexer.read_next()?;
    }
    Ok(lexer.tokens)
}

struct Lexer<'a> {
    sql: &'a str,
    dialect: Dialect,
    position: usize,
    tokens: Vec<Token>,
}

impl Lexer<'_> {
    fn read_next(&mut self) -> Result<(), String> {
        let sql = self.sql;
        let rest = &sql[self.position..];
        let Some(first) = rest.chars().next() else {
            return Ok(());
        };
        if first.is_ascii_whitespace() || first == '\u{b}' {
            self.position += 1;
            return Ok(());
        }
        if self.is_line_comment(rest) {
            self.skip_line_comment(rest);
            return Ok(());
        }
        if rest.starts_with("/*") {
            return self.skip_block_comment(rest);
        }
        match first {
            '\'' => self.read_text(rest),
            '"' | '`' => self.read_quoted_name(rest, first),
            '[' if self.dialect == Dialect::Sqlite => self.read_quoted_name(rest, ']'),
            '$' if self.dialect == Dialect::Postgres => self.read_dollar_quoted(rest),
            _ if is_word_character(first, self.dialect) => {
                self.read_word(rest);
                Ok(())
            }
            _ => {
                self.push(TokenKind::Symbol, first.to_string(), first.len_utf8());
                Ok(())
            }
        }
    }

    fn push(&mut self, kind: TokenKind, value: String, length: usize) {
        self.tokens.push(Token {
            kind,
            value,
            start: self.position,
            end: self.position + length,
        });
        self.position += length;
    }

    /// MySQL wants a space after `--` (`5--1` is a subtraction) and has `#`.
    fn is_line_comment(&self, rest: &str) -> bool {
        if self.dialect != Dialect::Mysql {
            return rest.starts_with("--");
        }
        let is_dash_comment = rest.strip_prefix("--").is_some_and(|after| {
            after
                .chars()
                .next()
                .is_none_or(|next| next.is_ascii_whitespace() || next.is_ascii_control())
        });
        is_dash_comment || rest.starts_with('#')
    }

    fn skip_line_comment(&mut self, rest: &str) {
        let is_line_end = |character: char| {
            character == '\n' || (character == '\r' && self.dialect == Dialect::Postgres)
        };
        self.position += rest.find(is_line_end).unwrap_or(rest.len());
    }

    fn skip_block_comment(&mut self, rest: &str) -> Result<(), String> {
        let is_executed = rest.starts_with("/*!") || rest.starts_with("/*M!");
        if self.dialect == Dialect::Mysql && is_executed {
            return Err(
                "A /*! … */ comment is executed by the server: write its SQL as plain text.".into(),
            );
        }
        let length = match self.dialect {
            Dialect::Postgres => nested_comment_length(rest),
            Dialect::Sqlite | Dialect::Mysql => rest[2..].find("*/").map(|end| end + 4),
        };
        self.position += length.ok_or("A /* comment is not closed.")?;
        Ok(())
    }

    fn read_text(&mut self, rest: &str) -> Result<(), String> {
        let is_escape_string = self.follows_escape_prefix();
        if self.follows_escape_string() {
            return Err("Two strings side by side, the first one an E'…': join them.".into());
        }
        let has_escapes = self.dialect == Dialect::Mysql || is_escape_string;
        let length = quoted_length(rest, '\'', has_escapes).ok_or("A ' quote is not closed.")?;
        self.push(TokenKind::Text, rest[..length].to_string(), length);
        Ok(())
    }

    /// The word just before is the `E` of PostgreSQL's `E'…'`.
    fn follows_escape_prefix(&self) -> bool {
        self.dialect == Dialect::Postgres
            && self.tokens.last().is_some_and(|token| {
                token.kind == TokenKind::Word && token.value == "E" && token.end == self.position
            })
    }

    /// PostgreSQL joins strings split over lines, and the second keeps the
    /// escapes of an `E'…'`: rare enough not to guess where it ends.
    fn follows_escape_string(&self) -> bool {
        let [.., prefix, text] = self.tokens.as_slice() else {
            return false;
        };
        self.dialect == Dialect::Postgres
            && text.kind == TokenKind::Text
            && prefix.kind == TokenKind::Word
            && prefix.value == "E"
            && prefix.end == text.start
    }

    fn read_quoted_name(&mut self, rest: &str, closing: char) -> Result<(), String> {
        let length = if closing == ']' {
            rest.find(closing).map(|end| end + 1)
        } else {
            let has_escapes = self.dialect == Dialect::Mysql && closing == '"';
            quoted_length(rest, closing, has_escapes)
        };
        let length = length.ok_or_else(|| format!("A {closing} quote is not closed."))?;
        let content = &rest[1..length - 1];
        if self.dialect == Dialect::Mysql && closing == '"' && content.contains('\\') {
            // With ANSI_QUOTES this is a name, where a backslash escapes nothing.
            return Err("A \"…\" text holds a backslash: write it between ' quotes.".into());
        }
        let name = content.replace(&format!("{closing}{closing}"), &closing.to_string());
        self.push(TokenKind::QuotedName, name, length);
        Ok(())
    }

    fn read_dollar_quoted(&mut self, rest: &str) -> Result<(), String> {
        let Some(tag) = dollar_quote_tag(rest) else {
            self.push(TokenKind::Symbol, "$".into(), 1);
            return Ok(());
        };
        let end = rest[tag.len()..]
            .find(tag)
            .ok_or_else(|| format!("A {tag} quote is not closed."))?;
        let length = end + 2 * tag.len();
        self.push(TokenKind::Text, rest[..length].to_string(), length);
        Ok(())
    }

    fn read_word(&mut self, rest: &str) {
        let length = rest
            .find(|character| !is_word_character(character, self.dialect))
            .unwrap_or(rest.len());
        let word = &rest[..length];
        let is_number = word.chars().all(|character| character.is_ascii_digit());
        let kind = if is_number {
            TokenKind::Number
        } else {
            TokenKind::Word
        };
        self.push(kind, word.to_ascii_uppercase(), length);
    }
}

/// Every engine takes any character past ASCII in a name.
fn is_word_character(character: char, dialect: Dialect) -> bool {
    character.is_ascii_alphanumeric()
        || character == '_'
        || !character.is_ascii()
        || (character == '$' && dialect != Dialect::Sqlite)
}

/// Length of the quoted text opening `rest`, its two quotes included. A
/// doubled quote stays inside; so does an escaped one when `has_escapes`.
fn quoted_length(rest: &str, quote: char, has_escapes: bool) -> Option<usize> {
    let mut characters = rest.char_indices().skip(1).peekable();
    while let Some((index, character)) = characters.next() {
        if has_escapes && character == '\\' {
            characters.next();
            continue;
        }
        if character != quote {
            continue;
        }
        if characters.next_if(|(_, next)| *next == quote).is_none() {
            return Some(index + quote.len_utf8());
        }
    }
    None
}

fn nested_comment_length(rest: &str) -> Option<usize> {
    let mut depth = 0;
    let mut position = 0;
    while let Some(offset) = rest[position..].find(['/', '*']) {
        position += offset;
        if rest[position..].starts_with("/*") {
            depth += 1;
            position += 2;
        } else if rest[position..].starts_with("*/") {
            depth -= 1;
            position += 2;
            if depth == 0 {
                return Some(position);
            }
        } else {
            position += 1;
        }
    }
    None
}

/// The `$$` or `$tag$` opening `rest`, if it opens one.
fn dollar_quote_tag(rest: &str) -> Option<&str> {
    let name_length = rest[1..].find('$')?;
    let name = &rest[1..=name_length];
    let is_tag = !name.starts_with(|first: char| first.is_ascii_digit())
        && name.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || !character.is_ascii()
        });
    is_tag.then(|| &rest[..name_length + 2])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(sql: &str, dialect: Dialect) -> Vec<String> {
        let tokens = tokenize(sql, dialect).unwrap();
        tokens.into_iter().map(|token| token.value).collect()
    }

    #[test]
    fn leaves_comments_out_as_each_engine_reads_them() {
        assert_eq!(
            values("a -- b\n c /* d */ e", Dialect::Sqlite),
            ["A", "C", "E"]
        );
        assert_eq!(
            values("a /* b /* c */ d */ e", Dialect::Postgres),
            ["A", "E"]
        );
        assert_eq!(
            values("a /* b /* c */ d", Dialect::Mysql),
            ["A", "D"],
            "MySQL does not nest them"
        );
        assert_eq!(values("a # b\n c", Dialect::Mysql), ["A", "C"]);
        assert_eq!(values("a #> b", Dialect::Postgres), ["A", "#", ">", "B"]);
        assert_eq!(values("5--1", Dialect::Mysql), ["5", "-", "-", "1"]);
        assert_eq!(values("5--1", Dialect::Sqlite), ["5"]);
        assert_eq!(values("a -- b\r c", Dialect::Postgres), ["A", "C"]);
    }

    #[test]
    fn keeps_quoted_text_whole() {
        assert_eq!(
            values("'it''s ; WHERE' x", Dialect::Sqlite),
            ["'it''s ; WHERE'", "X"]
        );
        assert_eq!(values(r"'a\' b' c", Dialect::Mysql), [r"'a\' b'", "C"]);
        assert_eq!(values(r"'a\' b", Dialect::Postgres), [r"'a\'", "B"]);
        assert_eq!(values(r"E'a\' b' c", Dialect::Postgres)[2], "C");
        assert_eq!(
            values("$f$ DELETE; $f$ x $1", Dialect::Postgres)[1..],
            ["X", "$", "1"]
        );
        assert_eq!(
            values("[a b].`c``d`.\"e\"", Dialect::Sqlite),
            ["a b", ".", "c`d", ".", "e"]
        );
    }

    #[test]
    fn refuses_what_it_cannot_read_for_sure() {
        assert!(tokenize("DELETE FROM t /*! WHERE id = 1 */", Dialect::Mysql).is_err());
        assert!(tokenize("DELETE FROM t /*M!100100 x */", Dialect::Mysql).is_err());
        assert!(tokenize("SELECT 'a", Dialect::Sqlite).is_err());
        assert!(tokenize("SELECT /* a", Dialect::Postgres).is_err());
        assert!(tokenize("SELECT $$ a", Dialect::Postgres).is_err());
        assert!(tokenize("SELECT E'a'\n'\\' b'", Dialect::Postgres).is_err());
        assert!(tokenize(r#"SELECT "a\" b""#, Dialect::Mysql).is_err());
        assert!(tokenize("SELECT 1 \0", Dialect::Sqlite).is_err());
    }
}
