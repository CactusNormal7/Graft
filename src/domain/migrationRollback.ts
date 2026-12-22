/**
 * A first draft of a migration's rollback: each statement that creates or
 * adds something is undone (CREATE TABLE → DROP TABLE, ADD COLUMN → DROP
 * COLUMN, RENAME → rename back…), in reverse order. What cannot be undone
 * from the text alone (data changes, drops, type changes) is listed as a
 * comment to finish by hand. The draft lands in a block for review: it is
 * never run on its own.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbEngine } from "./connections";
import { splitStatements } from "./sqlStatements";

export interface MigrationRollback {
  sql: string;
  /** How many statements were undone; the others are left as comments. */
  reversedCount: number;
}

/** One identifier as written: quoted ("", ``, []) or bare. */
const NAME_PART = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[\w$]+)`;
/** A possibly schema-qualified name. */
const NAME = String.raw`${NAME_PART}(?:\.${NAME_PART})*`;
const IF_NOT_EXISTS = String.raw`(?:if\s+not\s+exists\s+)?`;
const NOT_REVERSED_PREVIEW_LENGTH = 80;

const CREATE_TABLE = new RegExp(
  String.raw`^create\s+(?:(?:global\s+|local\s+)?temp(?:orary)?\s+|unlogged\s+)?table\s+${IF_NOT_EXISTS}(${NAME})`,
  "i",
);
const CREATE_INDEX = new RegExp(
  String.raw`^create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?${IF_NOT_EXISTS}(${NAME})\s+on\s+(?:only\s+)?(${NAME})`,
  "i",
);
const CREATE_VIEW = new RegExp(
  String.raw`^create\s+(or\s+replace\s+)?(?:temp(?:orary)?\s+)?(materialized\s+)?view\s+${IF_NOT_EXISTS}(${NAME})`,
  "i",
);
const CREATE_TRIGGER = new RegExp(
  String.raw`^create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?trigger\s+${IF_NOT_EXISTS}(${NAME})[\s\S]*?\bon\s+(${NAME})`,
  "i",
);
/** Objects dropped by name alone, the same way on every engine that has them. */
const CREATE_NAMED_OBJECT = new RegExp(
  String.raw`^create\s+(sequence|schema|type|extension|domain)\s+${IF_NOT_EXISTS}(${NAME})`,
  "i",
);
const ALTER_TABLE = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${NAME})\s+([\s\S]+)$`, "i");
const ADD_CONSTRAINT = new RegExp(String.raw`^add\s+constraint\s+(${NAME})`, "i");
const ADD_KEY_WITHOUT_NAME = /^add\s+(?:primary\s+key|foreign\s+key|unique|check)\b/i;
const ADD_COLUMN = new RegExp(String.raw`^add\s+(?:column\s+)?${IF_NOT_EXISTS}(${NAME})`, "i");
const RENAME_TABLE = new RegExp(String.raw`^rename\s+to\s+(${NAME})$`, "i");
const RENAME_COLUMN = new RegExp(String.raw`^rename\s+(?:column\s+)?(${NAME})\s+to\s+(${NAME})$`, "i");

/** Rollback of one statement, or null when the text alone can't tell. */
function reverseStatement(statement: string, dialect: DbEngine): string | null {
  const table = CREATE_TABLE.exec(statement);
  if (table) return `DROP TABLE ${table[1]};`;

  const index = CREATE_INDEX.exec(statement);
  if (index) return dropIndex(index[1], index[2], dialect);

  const view = CREATE_VIEW.exec(statement);
  // CREATE OR REPLACE may have replaced a view whose definition is gone.
  if (view) return view[1] ? null : `DROP ${view[2] ? "MATERIALIZED " : ""}VIEW ${view[3]};`;

  const trigger = CREATE_TRIGGER.exec(statement);
  if (trigger)
    return dialect === "postgres" ? `DROP TRIGGER ${trigger[1]} ON ${trigger[2]};` : `DROP TRIGGER ${trigger[1]};`;

  const namedObject = CREATE_NAMED_OBJECT.exec(statement);
  if (namedObject) return `DROP ${namedObject[1].toUpperCase()} ${namedObject[2]};`;

  const alter = ALTER_TABLE.exec(statement);
  if (alter) return reverseAlterTable(alter[1], alter[2].trim());
  return null;
}

/** On PostgreSQL an index lives in its table's schema; MySQL names its table. */
function dropIndex(indexName: string, tableName: string, dialect: DbEngine): string {
  if (dialect === "mysql") return `DROP INDEX ${indexName} ON ${tableName};`;
  const tableParts = nameParts(tableName);
  const isIndexQualified = nameParts(indexName).length > 1;
  if (dialect === "postgres" && tableParts.length > 1 && !isIndexQualified) {
    return `DROP INDEX ${tableParts.slice(0, -1).join(".")}.${indexName};`;
  }
  return `DROP INDEX ${indexName};`;
}

function reverseAlterTable(tableName: string, action: string): string | null {
  // Several actions in one ALTER: undoing only some of them would mislead.
  if (hasTopLevelComma(action)) return null;

  const constraint = ADD_CONSTRAINT.exec(action);
  if (constraint) return `ALTER TABLE ${tableName} DROP CONSTRAINT ${constraint[1]};`;
  if (ADD_KEY_WITHOUT_NAME.test(action)) return null;

  const column = ADD_COLUMN.exec(action);
  if (column) return `ALTER TABLE ${tableName} DROP COLUMN ${column[1]};`;

  const renamedTable = RENAME_TABLE.exec(action);
  if (renamedTable) return `ALTER TABLE ${renamedTable[1]} RENAME TO ${unqualified(tableName)};`;

  const renamedColumn = RENAME_COLUMN.exec(action);
  if (renamedColumn) return `ALTER TABLE ${tableName} RENAME COLUMN ${renamedColumn[2]} TO ${renamedColumn[1]};`;
  return null;
}

function nameParts(name: string): string[] {
  return name.match(new RegExp(NAME_PART, "g")) ?? [name];
}

/** `RENAME TO` takes a bare name: the table stays in its schema. */
function unqualified(name: string): string {
  const parts = nameParts(name);
  return parts[parts.length - 1];
}

function hasTopLevelComma(text: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (const character of text) {
    if (quote) {
      if (character === quote) quote = null;
    } else if (character === "'" || character === '"' || character === "`") {
      quote = character;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
    } else if (character === "," && depth === 0) {
      return true;
    }
  }
  return false;
}

function notReversedComment(statement: string): string {
  const oneLine = statement.replace(/\s+/g, " ");
  const preview =
    oneLine.length > NOT_REVERSED_PREVIEW_LENGTH ? `${oneLine.slice(0, NOT_REVERSED_PREVIEW_LENGTH)}…` : oneLine;
  return `-- To undo by hand: ${preview}`;
}

export function migrationRollback(title: string, sql: string, dialect: DbEngine): MigrationRollback {
  const reversed = splitStatements(sql)
    .reverse()
    .map((statement) => ({ statement, rollback: reverseStatement(statement, dialect) }));
  const lines = reversed.map(({ statement, rollback }) => rollback ?? notReversedComment(statement));
  const header = `-- Rollback of "${title}", last statement first. Review before running.`;
  return {
    sql: [header, ...lines].join("\n") + "\n",
    reversedCount: reversed.filter(({ rollback }) => rollback !== null).length,
  };
}
