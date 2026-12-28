//! Turning a stream of statement outcomes into one [`QueryResult`], shared by
//! the three engines.
//!
//! A block may hold a whole script. Rows-affected counts add up across its
//! statements, the rows shown first are those of the *last* statement that
//! returned rows (what the user expects after `INSERT …; SELECT …;`), and the
//! earlier statements' rows come along so the block can show each of them.

use std::time::Instant;

use serde_json::Value;

use super::{QueryResult, ResultSet};

/// Result sets kept per run besides the last one: a script of diagnostics
/// stays readable, a generated script of thousands of SELECTs stays cheap.
const MAX_EARLIER_RESULT_SETS: usize = 19;

pub struct ResultCollector {
    max_rows: usize,
    started: Instant,
    earlier_result_sets: Vec<ResultSet>,
    columns: Vec<String>,
    rows: Vec<Vec<Value>>,
    total_rows: usize,
    rows_affected: u64,
    /// A statement ended since the last row, so the next row starts a new
    /// result set.
    is_between_statements: bool,
}

impl ResultCollector {
    pub fn new(max_rows: usize) -> Self {
        Self {
            max_rows,
            started: Instant::now(),
            earlier_result_sets: Vec::new(),
            columns: Vec::new(),
            rows: Vec::new(),
            total_rows: 0,
            rows_affected: 0,
            is_between_statements: false,
        }
    }

    /// Record one row. `columns` and `cells` are only computed for rows that
    /// are kept, so a huge result costs neither memory nor IPC payload.
    pub fn add_row(
        &mut self,
        columns: impl FnOnce() -> Vec<String>,
        cells: impl FnOnce() -> Vec<Value>,
    ) {
        if self.is_between_statements {
            self.set_aside_current_result_set();
            self.is_between_statements = false;
        }
        if self.total_rows == 0 {
            self.columns = columns();
        }
        if self.total_rows < self.max_rows {
            self.rows.push(cells());
        }
        self.total_rows += 1;
    }

    fn set_aside_current_result_set(&mut self) {
        let finished = ResultSet {
            truncated: self.total_rows > self.rows.len(),
            columns: std::mem::take(&mut self.columns),
            rows: std::mem::take(&mut self.rows),
            total_rows: self.total_rows,
        };
        self.total_rows = 0;
        if self.earlier_result_sets.len() == MAX_EARLIER_RESULT_SETS {
            self.earlier_result_sets.remove(0);
        }
        self.earlier_result_sets.push(finished);
    }

    /// Record the end of one statement.
    pub fn end_statement(&mut self, rows_affected: u64) {
        self.rows_affected += rows_affected;
        if self.total_rows > 0 {
            self.is_between_statements = true;
        }
    }

    /// Whether some statement returned rows.
    pub fn has_rows(&self) -> bool {
        !self.columns.is_empty()
    }

    /// The last result set had no rows, but the engine still knows its
    /// columns: show them as headers.
    pub fn set_empty_result_columns(&mut self, columns: Vec<String>) {
        if !self.has_rows() {
            self.columns = columns;
        }
    }

    pub fn finish(self) -> QueryResult {
        let has_rows = self.has_rows();
        QueryResult {
            truncated: self.total_rows > self.rows.len(),
            columns: self.columns,
            rows: self.rows,
            // A SELECT reports how many rows it read, not rows it changed.
            rows_affected: if has_rows { 0 } else { self.rows_affected },
            elapsed_ms: u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX),
            total_rows: self.total_rows,
            earlier_result_sets: self.earlier_result_sets,
        }
    }
}

/// Convert a value received in text form into JSON, using the column type
/// name to restore numbers and booleans. Anything else stays a string, which
/// is lossless for dates, decimals with many digits, JSON documents, enums…
pub fn text_cell_to_json(text: &str, type_name: &str) -> Value {
    let type_name = type_name.to_ascii_uppercase();
    if is_integer_type(&type_name) {
        if let Ok(number) = text.parse::<i64>() {
            return integer_to_json(number);
        }
    }
    if is_float_type(&type_name) {
        if let Some(number) = parse_exact_float(text) {
            return Value::from(number);
        }
    }
    if type_name == "BOOL" || type_name == "BOOLEAN" {
        match text {
            "t" | "true" | "1" => return Value::Bool(true),
            "f" | "false" | "0" => return Value::Bool(false),
            _ => {}
        }
    }
    Value::from(text)
}

/// Largest integer a JavaScript number holds exactly (2^53 - 1).
const MAX_EXACT_INTEGER: u64 = (1 << 53) - 1;

/// An integer the webview would round stays text: a rounded key would point
/// at another row.
pub fn integer_to_json(number: i64) -> Value {
    if number.unsigned_abs() > MAX_EXACT_INTEGER {
        return Value::from(number.to_string());
    }
    Value::from(number)
}

fn is_integer_type(type_name: &str) -> bool {
    const INTEGER_TYPES: [&str; 9] = [
        "INT2",
        "INT4",
        "INT8",
        "TINYINT",
        "SMALLINT",
        "MEDIUMINT",
        "INT",
        "INTEGER",
        "BIGINT",
    ];
    let base = type_name.trim_end_matches(" UNSIGNED");
    INTEGER_TYPES.contains(&base) || type_name == "YEAR"
}

fn is_float_type(type_name: &str) -> bool {
    const FLOAT_TYPES: [&str; 7] = [
        "FLOAT4", "FLOAT8", "FLOAT", "DOUBLE", "REAL", "NUMERIC", "DECIMAL",
    ];
    FLOAT_TYPES.contains(&type_name.trim_end_matches(" UNSIGNED"))
}

/// Parse a decimal only when a JSON number can hold it without losing digits
/// (money columns must not silently round); otherwise it stays text.
fn parse_exact_float(text: &str) -> Option<f64> {
    const MAX_EXACT_DIGITS: usize = 15;
    let digit_count = text.chars().filter(char::is_ascii_digit).count();
    if digit_count > MAX_EXACT_DIGITS {
        return None;
    }
    text.parse::<f64>().ok().filter(|number| number.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_last_result_set_and_sums_changes() {
        let mut collector = ResultCollector::new(10);
        collector.end_statement(2); // INSERT of two rows
        collector.add_row(|| vec!["a".into()], || vec![Value::from(1)]);
        collector.end_statement(0);
        collector.add_row(|| vec!["b".into()], || vec![Value::from(2)]);
        collector.add_row(|| vec!["b".into()], || vec![Value::from(3)]);
        collector.end_statement(0);

        let result = collector.finish();
        assert_eq!(result.columns, vec!["b"]);
        assert_eq!(result.rows.len(), 2);
        assert_eq!(result.total_rows, 2);
        assert_eq!(result.rows_affected, 0);
    }

    #[test]
    fn caps_rows_but_counts_them_all() {
        let mut collector = ResultCollector::new(1);
        for value in 0..3 {
            collector.add_row(|| vec!["n".into()], || vec![Value::from(value)]);
        }
        let result = collector.finish();
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.total_rows, 3);
        assert!(result.truncated);
    }

    #[test]
    fn reports_rows_affected_for_scripts_without_rows() {
        let mut collector = ResultCollector::new(10);
        collector.end_statement(3);
        collector.end_statement(1);
        assert_eq!(collector.finish().rows_affected, 4);
    }

    #[test]
    fn restores_numbers_and_booleans_from_text() {
        assert_eq!(text_cell_to_json("42", "INT4"), Value::from(42));
        assert_eq!(text_cell_to_json("42", "INT UNSIGNED"), Value::from(42));
        assert_eq!(
            text_cell_to_json("9007199254740991", "INT8"),
            Value::from(9_007_199_254_740_991_i64)
        );
        assert_eq!(
            text_cell_to_json("-9007199254740993", "INT8"),
            Value::from("-9007199254740993"),
            "JavaScript would round it"
        );
        assert_eq!(text_cell_to_json("1.5", "NUMERIC"), Value::from(1.5));
        assert_eq!(text_cell_to_json("t", "BOOL"), Value::Bool(true));
        assert_eq!(
            text_cell_to_json("2026-12-16", "DATE"),
            Value::from("2026-12-16")
        );
        assert_eq!(
            text_cell_to_json("12345678901234567.89", "NUMERIC"),
            Value::from("12345678901234567.89"),
            "too many digits for an exact JSON number"
        );
    }
}
