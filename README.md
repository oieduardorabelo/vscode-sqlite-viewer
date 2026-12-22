# SQLite Viewer (VS Code Extension)

A fast, read-only, zero-native-dependency VS Code extension for visualizing SQLite databases — powered by **sql.js (WASM)** and **React + Vite**.

## Features

- **Portable & Safe**: Pure WASM engine (`sql.js`) with `CustomReadonlyEditorProvider` and read-only SQL enforcement. Works on macOS, Linux, Windows, and Remote workspaces without native builds.
- **Schema Explorer**: Browse tables, views, indexes, triggers, row counts, DDL definitions, and database metadata (`page_size`, encoding, journal mode, SQLite version, WAL warning).
- **Rich Data Grid**: Paginated browsing, sorting, quick search, parameterized per-column filters, column resizing, and type badges.
- **Cell Inspector**: Side drawer for inspecting NULLs, long text, pretty-printed JSON, URLs, BLOB hex + ASCII dumps, and inline image previews.
- **SQL Query Editor**: Run read-only queries (`Cmd/Ctrl+Enter`), quick schema snippets, SQL formatting, execution timing, and persistent per-file query history.
- **Interactive ER Diagram**: Auto-laid-out SVG schema graph with foreign-key edges, drag/pan/zoom, hover highlighting, compact/detailed modes, jump-to-table, and SVG export.
- **Summary Stats & Charts**: Per-column cardinality, null %, min/max/avg/median/sum, numeric histograms, categorical bar charts, and a quick chart builder.
- **Data Export**: Export tables or query results to CSV or JSON via VS Code's save dialog.

## Supported Extensions

`.sqlite`, `.sqlite3`, `.db`, `.db3`, `.s3db`

## Development

```bash
npm install
npm run build
npm test
```

Press **F5** in VS Code to launch an Extension Development Host and open `samples/demo.sqlite` (or generate it with `npm run create-sample-db`).

## Project Docs

- [docs/IDEAS.md](docs/IDEAS.md) — Product vision, design principles, and future ideas
- [docs/PLAN.md](docs/PLAN.md) — Architecture, technical decisions, and milestones
- [docs/SCRATCHPAD.md](docs/SCRATCHPAD.md) — Engineering log and gotchas
