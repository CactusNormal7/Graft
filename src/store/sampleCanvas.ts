/**
 * The starter canvas offered when creating a project: a migration, a seed and
 * a report, chained by execution links. It shows a newcomer, on their own
 * database, how blocks, links and "Run chain" fit together.
 */
import { BLOCK_SIZE, createLink, createSqlNode, type AnyNode, type LinkEdge } from "./canvasModel";

const COLUMN_GAP = 120;
const ROW_GAP = 100;
const ORIGIN = { x: 80, y: 120 };

const MIGRATION_SQL = `-- Creates the tables. Shift+Ctrl+Enter (⇧⌘↵ on macOS) runs the whole chain.
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  total REAL NOT NULL,
  ordered_at TEXT DEFAULT CURRENT_TIMESTAMP
);`;

const SEED_SQL = `-- Runs after the migration (execution link).
INSERT OR IGNORE INTO customers (id, name, country) VALUES
  (1, 'Ada', 'UK'),
  (2, 'Linus', 'FI'),
  (3, 'Grace', 'US');

INSERT OR IGNORE INTO orders (id, customer_id, total) VALUES
  (1, 1, 120.0), (2, 1, 35.5), (3, 2, 80.0), (4, 3, 230.0);`;

const REPORT_SQL = `SELECT c.name, c.country, COUNT(o.id) AS orders, SUM(o.total) AS revenue
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
GROUP BY c.id
ORDER BY revenue DESC;`;

/** Laid out as an L (schema → seed, then the report below the seed) so the
 *  detected "uses" link from the schema to the report stays visible. */
export function buildSampleCanvas(): { nodes: AnyNode[]; edges: LinkEdge[] } {
  const columnX = (column: number) => ORIGIN.x + column * (BLOCK_SIZE.width + COLUMN_GAP);
  const rowY = (row: number) => ORIGIN.y + row * (BLOCK_SIZE.height + ROW_GAP);
  const migration = createSqlNode(
    { x: columnX(0), y: rowY(0) },
    { title: "Create schema", blockType: "migration", sql: MIGRATION_SQL },
  );
  const seed = createSqlNode(
    { x: columnX(1), y: rowY(0) },
    { title: "Seed data", blockType: "script", sql: SEED_SQL },
  );
  const report = createSqlNode(
    { x: columnX(1), y: rowY(1) },
    { title: "Revenue by customer", blockType: "query", sql: REPORT_SQL },
  );
  return {
    nodes: [migration, seed, report],
    edges: [
      createLink("flow", migration.id, seed.id),
      createLink("flow", seed.id, report.id),
    ],
  };
}
