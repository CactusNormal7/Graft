# Graft

SQL database editor with an infinite canvas, for developers and DBAs. SQL blocks
(query, migration, stored procedure, trigger, view, script) live freely on a
canvas instead of a linear notebook.

> Status: **v0.1 (proof of concept)** — draggable SQL blocks, local SQLite
> connection, inline query execution, and JSON notebook save/load.

## Stack

- **Shell:** Tauri 2 (Rust)
- **Frontend:** React + TypeScript + Vite
- **Canvas:** React Flow (`@xyflow/react`)
- **State:** Zustand
- **DB drivers:** `sqlx` (SQLite in v0.1; Postgres/MySQL planned for v0.3)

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

1. **New project**: name it, then create a new SQLite database or point at an
   existing one. Keep "sample canvas" checked to start with three linked blocks.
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
  db.rs              SQLite execution engine (execute_sql command)
  notebook.rs        .graft file save/load commands, path_exists
  lib.rs             Tauri builder + command registration
```

## Documentation

Living docs (French), kept in sync with the code:

- [`docs/conceptuel.md`](docs/conceptuel.md) — concept, vision, modèle de blocs
- [`docs/technique.md`](docs/technique.md) — architecture, stack, flux de données
- [`docs/guide.md`](docs/guide.md) — installation et utilisation

See `CLAUDE.md` for the full project brief, roadmap, and open questions.
