/**
 * The starter canvas offered when creating a project: a migration, a seed and
 * a report, chained by execution links. It shows a newcomer, on their own
 * database, how blocks, links and "Run chain" fit together. The SQL is written
 * for the project's engine so the chain runs as-is.
 */
import type { DbEngine } from "../domain/connections";
import { BLOCK_SIZE, createLink, createSqlNode, type AnyNode, type LinkEdge } from "./canvasModel";

const COLUMN_GAP = 120;
const ROW_GAP = 100;
const ORIGIN = { x: 80, y: 120 };

/** The few spots where the three engines disagree. */
const DIALECT_TWEAKS: Record<DbEngine, { timestampType: string; insertIgnoring: (insert: string) => string }> = {
  sqlite: {
    timestampType: "TEXT",
    insertIgnoring: (insert) => insert.replace("INSERT INTO", "INSERT OR IGNORE INTO") + ";",
  },
  postgres: {
    timestampType: "TIMESTAMP",
    insertIgnoring: (insert) => `${insert}\nON CONFLICT DO NOTHING;`,
  },
  mysql: {
    timestampType: "TIMESTAMP",
    insertIgnoring: (insert) => insert.replace("INSERT INTO", "INSERT IGNORE INTO") + ";",
  },
};

function sampleSql(engine: DbEngine) {
  const tweaks = DIALECT_TWEAKS[engine];
  // Table-level FOREIGN KEY: MySQL silently ignores an inline REFERENCES.
  const migration = `-- Creates the tables. Shift+Ctrl+Enter (⇧⌘↵ on macOS) runs the whole chain.
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  country VARCHAR(2)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL,
  total REAL NOT NULL,
  ordered_at ${tweaks.timestampType} DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers (id)
);`;

  const seed = `-- Runs after the migration (execution link).
${tweaks.insertIgnoring(`INSERT INTO customers (id, name, country) VALUES
  (1, 'Ada', 'UK'),
  (2, 'Linus', 'FI'),
  (3, 'Grace', 'US')`)}

${tweaks.insertIgnoring(`INSERT INTO orders (id, customer_id, total) VALUES
  (1, 1, 120.0), (2, 1, 35.5), (3, 2, 80.0), (4, 3, 230.0)`)}`;

  const report = `SELECT c.name, c.country, COUNT(o.id) AS orders, SUM(o.total) AS revenue
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
GROUP BY c.id, c.name, c.country
ORDER BY revenue DESC;`;

  return { migration, seed, report };
}

/** Laid out as an L (schema → seed, then the report below the seed) so the
 *  detected "uses" link from the schema to the report stays visible. */
export function buildSampleCanvas(engine: DbEngine): { nodes: AnyNode[]; edges: LinkEdge[] } {
  const sql = sampleSql(engine);
  const columnX = (column: number) => ORIGIN.x + column * (BLOCK_SIZE.width + COLUMN_GAP);
  const rowY = (row: number) => ORIGIN.y + row * (BLOCK_SIZE.height + ROW_GAP);
  const migration = createSqlNode(
    { x: columnX(0), y: rowY(0) },
    { title: "Create schema", blockType: "migration", sql: sql.migration },
  );
  const seed = createSqlNode(
    { x: columnX(1), y: rowY(0) },
    { title: "Seed data", blockType: "script", sql: sql.seed },
  );
  const report = createSqlNode(
    { x: columnX(1), y: rowY(1) },
    { title: "Revenue by customer", blockType: "query", sql: sql.report },
  );
  return {
    nodes: [migration, seed, report],
    edges: [
      createLink("flow", migration.id, seed.id),
      createLink("flow", seed.id, report.id),
    ],
  };
}
