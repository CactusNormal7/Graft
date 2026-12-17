/**
 * Ready-made DBA health checks, one set per engine: what is running, what is
 * blocked, what takes room, what is never used. Each one opens as a block in
 * a "Diagnostics" zone, to run as is or adapt.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbEngine } from "./connections";

export interface DiagnosticQuery {
  title: string;
  sql: string;
}

const POSTGRES_DIAGNOSTICS: DiagnosticQuery[] = [
  {
    title: "Running queries",
    sql: `-- Sessions doing something right now, longest first.
SELECT pid, usename, application_name, client_addr, state,
       now() - query_start AS running_for,
       wait_event_type, wait_event,
       left(query, 200) AS query
FROM pg_stat_activity
WHERE pid <> pg_backend_pid() AND state <> 'idle'
ORDER BY query_start;`,
  },
  {
    title: "Blocked sessions",
    sql: `-- Who waits on whom. pg_cancel_backend(blocking_pid) frees a stuck chain.
SELECT blocked.pid AS blocked_pid,
       left(blocked.query, 120) AS blocked_query,
       blocking.pid AS blocking_pid,
       left(blocking.query, 120) AS blocking_query,
       now() - blocked.query_start AS waiting_for
FROM pg_stat_activity blocked
CROSS JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS blocker(pid)
JOIN pg_stat_activity blocking ON blocking.pid = blocker.pid
ORDER BY waiting_for DESC;`,
  },
  {
    title: "Largest tables",
    sql: `-- Size on disk, indexes and TOAST included.
SELECT n.nspname AS schema_name, c.relname AS table_name,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
       pg_size_pretty(pg_relation_size(c.oid)) AS table_size,
       pg_size_pretty(pg_indexes_size(c.oid)) AS indexes_size,
       c.reltuples::bigint AS estimated_rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'm')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY pg_total_relation_size(c.oid) DESC
LIMIT 20;`,
  },
  {
    title: "Unused indexes",
    sql: `-- Never scanned since the statistics were last reset; unique and primary keys are kept out.
SELECT s.schemaname AS schema_name, s.relname AS table_name, s.indexrelname AS index_name,
       pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0 AND NOT i.indisunique AND NOT i.indisprimary
ORDER BY pg_relation_size(s.indexrelid) DESC;`,
  },
  {
    title: "Tables needing vacuum",
    sql: `-- Dead rows waiting for VACUUM, and when autovacuum last passed.
SELECT schemaname AS schema_name, relname AS table_name,
       n_live_tup AS live_rows, n_dead_tup AS dead_rows,
       round(100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0), 1) AS dead_percent,
       last_autovacuum, last_autoanalyze
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 20;`,
  },
];

const MYSQL_DIAGNOSTICS: DiagnosticQuery[] = [
  {
    title: "Running queries",
    sql: `-- Sessions doing something right now, longest first. KILL QUERY <id> stops one.
SELECT id, user, host, db, command, time AS seconds, state,
       LEFT(info, 200) AS query
FROM information_schema.processlist
WHERE command <> 'Sleep' AND id <> CONNECTION_ID()
ORDER BY time DESC;`,
  },
  {
    title: "Open transactions",
    sql: `-- InnoDB transactions still open, oldest first: a forgotten one holds locks.
SELECT trx_mysql_thread_id AS session_id, trx_state, trx_started,
       TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS seconds_open,
       trx_rows_modified,
       LEFT(trx_query, 200) AS query
FROM information_schema.innodb_trx
ORDER BY trx_started;`,
  },
  {
    title: "Blocked sessions",
    sql: `-- Who waits on whom (needs the sys schema).
SELECT wait_age, locked_table,
       waiting_pid, LEFT(waiting_query, 120) AS waiting_query,
       blocking_pid, LEFT(blocking_query, 120) AS blocking_query
FROM sys.innodb_lock_waits
ORDER BY wait_age_secs DESC;`,
  },
  {
    title: "Largest tables",
    sql: `-- Size from the server's statistics (approximate for InnoDB).
SELECT table_schema, table_name,
       ROUND((data_length + index_length) / 1024 / 1024, 1) AS total_mb,
       ROUND(data_length / 1024 / 1024, 1) AS data_mb,
       ROUND(index_length / 1024 / 1024, 1) AS index_mb,
       table_rows AS estimated_rows
FROM information_schema.tables
WHERE table_type = 'BASE TABLE'
  AND table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')
ORDER BY data_length + index_length DESC
LIMIT 20;`,
  },
  {
    title: "Unused indexes",
    sql: `-- Never used since the server started (needs performance_schema, off by default on MariaDB).
SELECT object_schema AS table_schema, object_name AS table_name, index_name
FROM sys.schema_unused_indexes
ORDER BY object_schema, object_name;`,
  },
];

const SQLITE_DIAGNOSTICS: DiagnosticQuery[] = [
  {
    title: "Integrity check",
    sql: `-- A single "ok" row means the file is sound.
PRAGMA integrity_check;`,
  },
  {
    title: "Foreign key violations",
    sql: `-- Rows pointing at a parent that does not exist, left by an import or a session with foreign keys off.
PRAGMA foreign_key_check;`,
  },
  {
    title: "Largest tables",
    sql: `-- Space taken by each table and index in the file.
SELECT name AS object_name, COUNT(*) AS pages, SUM(pgsize) / 1024 AS size_kb
FROM dbstat
GROUP BY name
ORDER BY SUM(pgsize) DESC
LIMIT 20;`,
  },
  {
    title: "Indexes",
    sql: `-- Every index, the table it serves and why it exists (c: CREATE INDEX, u: UNIQUE, pk: PRIMARY KEY).
SELECT m.name AS table_name, il.name AS index_name, il."unique" AS is_unique, il.origin
FROM sqlite_schema m
JOIN pragma_index_list(m.name) il
WHERE m.type = 'table'
ORDER BY m.name, il.name;`,
  },
  {
    title: "File size",
    sql: `-- Free pages are reclaimed by VACUUM.
SELECT page_count * page_size / 1024 AS size_kb,
       freelist_count * page_size / 1024 AS free_kb
FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count();`,
  },
];

const DIAGNOSTICS_BY_ENGINE: Record<DbEngine, DiagnosticQuery[]> = {
  postgres: POSTGRES_DIAGNOSTICS,
  mysql: MYSQL_DIAGNOSTICS,
  sqlite: SQLITE_DIAGNOSTICS,
};

export function diagnosticQueries(engine: DbEngine): DiagnosticQuery[] {
  return DIAGNOSTICS_BY_ENGINE[engine];
}
