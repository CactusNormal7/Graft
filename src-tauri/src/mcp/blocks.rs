//! Creating and editing SQL blocks in a `.graft` file on Claude's behalf.
//!
//! The file is edited as JSON, not through typed structs: every field this
//! module does not know (results kept by the app, zones, links, settings of a
//! newer version) is written back untouched. Nothing here runs SQL; a block
//! that records what Claude ran (`write_trace`) is left as it is.
//!
//! Only files with pages (v4+) are edited; an older file is refused with a
//! hint, since the app rewrites it in the current format on its next save.

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

/// Block kinds the app knows (`BlockType` in `src/types.ts`).
pub const BLOCK_TYPES: [&str; 6] = [
    "query",
    "migration",
    "procedure",
    "trigger",
    "view",
    "script",
];
const DEFAULT_BLOCK_TYPE: &str = "query";
/// Holds the run of a block that records what Claude ran (see `write_trace`).
pub const CLAUDE_RUN_FIELD: &str = "claudeRun";
const DEFAULT_TITLE: &str = "Block from Claude";
/// The app's default block height (`BLOCK_SIZE` in `src/store/canvasModel.ts`).
const BLOCK_HEIGHT: f64 = 300.0;
/// Space left between a new block and the lowest node of its page.
const PLACEMENT_GAP: f64 = 40.0;

pub struct NewBlock {
    pub sql: String,
    pub title: Option<String>,
    pub block_type: Option<String>,
    /// Page name (case ignored); the first page when None.
    pub page: Option<String>,
    /// The added database it runs on (its id); the main one when None.
    pub database_id: Option<String>,
}

#[derive(Default)]
pub struct BlockPatch {
    pub sql: Option<String>,
    pub title: Option<String>,
    pub block_type: Option<String>,
}

/// Where a block was put, for the answer to Claude.
#[derive(Debug)]
pub struct PlacedBlock {
    pub id: String,
    pub page: String,
}

/// Add a block below the lowest node of its page.
pub fn create_block(file: &mut Value, new: NewBlock) -> Result<PlacedBlock, String> {
    let block_type = valid_block_type(new.block_type.as_deref().unwrap_or(DEFAULT_BLOCK_TYPE))?;
    let page = find_page(file, new.page.as_deref())?;
    let page_name = page["name"].as_str().unwrap_or_default().to_string();
    let nodes = page_nodes(page)?;
    let id = new_block_id();
    let mut data = json!({
        "title": new.title.filter(|title| !title.trim().is_empty()).unwrap_or_else(|| DEFAULT_TITLE.into()),
        "blockType": block_type,
        "sql": new.sql,
        "status": "idle",
        "result": null,
        "error": null,
    });
    if let Some(database_id) = new.database_id {
        data["databaseId"] = Value::String(database_id);
    }
    let position = position_below(nodes);
    nodes.push(json!({ "id": id, "type": "sqlBlock", "position": position, "data": data }));
    Ok(PlacedBlock {
        id,
        page: page_name,
    })
}

/// Change a block's SQL, title or type. A new SQL clears its last result,
/// which no longer matches it, as editing in the app does.
pub fn update_block(file: &mut Value, block_id: &str, patch: BlockPatch) -> Result<(), String> {
    let block_type = patch
        .block_type
        .as_deref()
        .map(valid_block_type)
        .transpose()?;
    let data = find_block_data(file, block_id)?;
    if data.contains_key(CLAUDE_RUN_FIELD) {
        return Err(
            "This block records what was run on the database: it can't be changed here. Create \
             another one with create_block."
                .into(),
        );
    }
    if let Some(title) = patch.title {
        data.insert("title".into(), Value::String(title));
    }
    if let Some(block_type) = block_type {
        data.insert("blockType".into(), Value::String(block_type.into()));
    }
    if let Some(sql) = patch.sql {
        data.insert("sql".into(), Value::String(sql));
        data.insert("status".into(), Value::String("idle".into()));
        data.insert("result".into(), Value::Null);
        data.insert("error".into(), Value::Null);
        data.remove("errorRange");
    }
    Ok(())
}

fn valid_block_type(block_type: &str) -> Result<&'static str, String> {
    BLOCK_TYPES
        .iter()
        .copied()
        .find(|known| known.eq_ignore_ascii_case(block_type))
        .ok_or_else(|| {
            format!(
                "Unknown block type \"{block_type}\": use one of {}.",
                BLOCK_TYPES.join(", ")
            )
        })
}

fn pages_of(file: &mut Value) -> Result<&mut Vec<Value>, String> {
    match file.get_mut("pages").and_then(Value::as_array_mut) {
        Some(pages) if !pages.is_empty() => Ok(pages),
        _ => Err(
            "This project uses an old file format: open and save it once in Graft first.".into(),
        ),
    }
}

fn find_page<'a>(file: &'a mut Value, wanted: Option<&str>) -> Result<&'a mut Value, String> {
    let pages = pages_of(file)?;
    let Some(wanted) = wanted else {
        return Ok(&mut pages[0]);
    };
    let names: Vec<String> = pages
        .iter()
        .filter_map(|page| page["name"].as_str().map(str::to_string))
        .collect();
    pages
        .iter_mut()
        .find(|page| {
            page["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(wanted))
        })
        .ok_or_else(|| format!("No page \"{wanted}\". Its pages: {}.", names.join(", ")))
}

fn page_nodes(page: &mut Value) -> Result<&mut Vec<Value>, String> {
    let page = page
        .as_object_mut()
        .ok_or("A page of this project is not an object.")?;
    page.entry("nodes")
        .or_insert_with(|| Value::Array(Vec::new()))
        .as_array_mut()
        .ok_or_else(|| "A page of this project has malformed nodes.".into())
}

pub fn find_block_data<'a>(
    file: &'a mut Value,
    block_id: &str,
) -> Result<&'a mut Map<String, Value>, String> {
    pages_of(file)?
        .iter_mut()
        .filter_map(|page| page.get_mut("nodes").and_then(Value::as_array_mut))
        .flatten()
        .find(|node| {
            node["id"] == block_id && node["type"].as_str().unwrap_or("sqlBlock") == "sqlBlock"
        })
        .and_then(|node| node.get_mut("data"))
        .and_then(Value::as_object_mut)
        .ok_or_else(|| format!("No block {block_id}: see list_blocks."))
}

/// Below the lowest top-level node, aligned on the leftmost one; the origin
/// on an empty page. Nodes inside a zone have relative positions: skipped.
fn position_below(nodes: &[Value]) -> Value {
    let top_level = nodes.iter().filter(|node| node.get("parentId").is_none());
    let mut left = f64::INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for node in top_level {
        let x = node["position"]["x"].as_f64().unwrap_or(0.0);
        let y = node["position"]["y"].as_f64().unwrap_or(0.0);
        let height = node["data"]["height"].as_f64().unwrap_or(BLOCK_HEIGHT);
        left = left.min(x);
        bottom = bottom.max(y + height);
    }
    if bottom == f64::NEG_INFINITY {
        return json!({ "x": 0, "y": 0 });
    }
    json!({ "x": json_number(left), "y": json_number(bottom + PLACEMENT_GAP) })
}

/// A whole number written without `.0`, as the app writes positions.
fn json_number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < i64::MAX as f64 {
        Value::from(value as i64)
    } else {
        Value::from(value)
    }
}

/// Unique enough within a file: the app's own ids are `block-<time>-<n>`.
fn new_block_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!("block-claude-{nanos:x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Value {
        json!({
            "version": 8,
            "pages": [
                { "id": "page-1", "name": "Audit", "nodes": [
                    { "id": "block-1", "type": "sqlBlock", "position": { "x": 100, "y": 50 },
                      "data": { "title": "Users", "blockType": "query", "sql": "SELECT 1", "height": 200,
                                "result": { "columns": ["x"] }, "tags": ["kept"] } },
                    { "id": "note-1", "type": "note", "position": { "x": 400, "y": 600 }, "data": { "text": "n" } }
                ], "edges": [] },
                { "id": "page-2", "name": "Empty", "nodes": [], "edges": [] }
            ]
        })
    }

    fn new_block(page: Option<&str>) -> NewBlock {
        NewBlock {
            sql: "SELECT 2".into(),
            title: None,
            block_type: Some("Migration".into()),
            page: page.map(str::to_string),
            database_id: Some("database-1".into()),
        }
    }

    #[test]
    fn adds_a_block_below_the_lowest_node() {
        let mut file = project();
        let placed = create_block(&mut file, new_block(None)).unwrap();
        assert_eq!(placed.page, "Audit");
        let node = &file["pages"][0]["nodes"][2];
        assert_eq!(node["id"], placed.id.as_str());
        assert_eq!(node["position"], json!({ "x": 100, "y": 940 }));
        assert_eq!(node["data"]["blockType"], "migration");
        assert_eq!(node["data"]["title"], DEFAULT_TITLE);
        assert_eq!(node["data"]["databaseId"], "database-1");
    }

    #[test]
    fn puts_the_first_block_of_a_page_at_the_origin() {
        let mut file = project();
        create_block(&mut file, new_block(Some("empty"))).unwrap();
        assert_eq!(
            file["pages"][1]["nodes"][0]["position"],
            json!({ "x": 0, "y": 0 })
        );
    }

    #[test]
    fn refuses_unknown_pages_types_and_old_files() {
        let mut file = project();
        assert!(create_block(&mut file, new_block(Some("Nope")))
            .unwrap_err()
            .contains("Audit, Empty"));
        let mut bad_type = new_block(None);
        bad_type.block_type = Some("table".into());
        assert!(create_block(&mut file, bad_type)
            .unwrap_err()
            .contains("query, migration"));
        let mut old = json!({ "version": 3, "nodes": [] });
        assert!(create_block(&mut old, new_block(None))
            .unwrap_err()
            .contains("old file format"));
    }

    #[test]
    fn edits_a_block_and_keeps_what_it_does_not_know() {
        let mut file = project();
        let patch = BlockPatch {
            sql: Some("SELECT 3".into()),
            title: Some("Renamed".into()),
            block_type: None,
        };
        update_block(&mut file, "block-1", patch).unwrap();
        let data = &file["pages"][0]["nodes"][0]["data"];
        assert_eq!(data["sql"], "SELECT 3");
        assert_eq!(data["title"], "Renamed");
        assert_eq!(
            data["result"],
            Value::Null,
            "the old result no longer matches the SQL"
        );
        assert_eq!(data["tags"], json!(["kept"]));
        assert!(
            update_block(&mut file, "note-1", BlockPatch::default()).is_err(),
            "a note is not a block"
        );
    }
}
