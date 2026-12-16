# Graft

SQL database editor with an infinite canvas, for developers and DBAs. SQL blocks
(query, migration, stored procedure, trigger, view, script) live freely on a
canvas instead of a linear notebook.

> Status: **v0.1 (proof of concept)** — SQL blocks on a canvas, typed links that
> run as chains, SQLite / PostgreSQL / MySQL connections, inline results, and
> `.graft` JSON projects.

## Stack

- **Shell:** Tauri 2 (Rust)
- **Frontend:** React + TypeScript + Vite
- **Canvas:** React Flow (`@xyflow/react`)
- **State:** Zustand
- **DB drivers:** `sqlx` (SQLite, PostgreSQL, MySQL/MariaDB); passwords in the OS keychain (`keyring`)

## Prerequisites

- [Node.js](https://nodejs.org) + [pnpm](https://pnpm.io)
- [Rust](https://www.rust-lang.org/tools/install) (stable) and the
  [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS

## Develop

```bash
pnpm install
pnpm tauri dev
```

## Build

```bash
pnpm tauri build
```

## Using v0.1

1. **New project**: name it, pick SQLite (new or existing file), PostgreSQL or
   MySQL (host, database, user; the password goes to the OS keychain), and
   optionally start from a sample canvas of three linked blocks.
2. **Add blocks**: **+ Block** in the toolbar, or double-click the canvas.
3. **Link blocks**: drag from a block's edge handle onto another block
   ("runs after"). Drop on empty canvas to create a linked block.
4. **Run**: ⌘↵ runs a block, ⇧⌘↵ runs it and everything downstream,
   **Run all** runs the page in link order. Chains stop at the first error.
5. **Save** (⌘S) persists the project as a `.graft` JSON file.

See [`docs/guide.md`](docs/guide.md) for the full guide (in French).

## Layout

```
src/                 React frontend
  domain/            Pure logic, no React: links, SQL dependency detection,
                     ORM/INSERT generation, result shapes, snippets
  store/             Zustand store, split into slices (project, pages,
                     blocks, links, execution, ui…) + .graft (de)serialization
  canvas/            React Flow canvas: nodes/, links/, results/
  components/        App shell: toolbar, sidebar, palette, modals, toasts
  screens/           Home screen
  styles/            Design tokens + app styles
  types.ts           Shared file-format types
src-tauri/src/
  db/                Engines (sqlite, postgres, mysql): execute_sql,
                     introspect_schema, test_connection
  credentials.rs     Database passwords in the OS keychain
  notebook.rs        .graft file save/load commands, path_exists
  lib.rs             Tauri builder + command registration
```

## Documentation

Living docs (French), kept in sync with the code:

- [`docs/conceptuel.md`](docs/conceptuel.md) — concept, vision, modèle de blocs
- [`docs/technique.md`](docs/technique.md) — architecture, stack, flux de données
- [`docs/guide.md`](docs/guide.md) — installation et utilisation

See `CLAUDE.md` for the full project brief, roadmap, and open questions.
