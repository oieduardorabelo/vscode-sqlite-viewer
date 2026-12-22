# SQLite Viewer for VS Code

A fast, read-only, zero-native-dependency VS Code extension for visualizing SQLite databases — powered by **sql.js (WASM)** and **React + Vite**.

[![GitHub Repository](https://img.shields.io/badge/github-oieduardorabelo%2Fvscode--sqlite--viewer-blue)](https://github.com/oieduardorabelo/vscode-sqlite-viewer)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

## Screenshots

### Data grid and cell inspector

![Data grid and cell inspector](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/data-grid.png)

### SQL editor

![SQL editor](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/sql-editor.png)

### ER diagram

![ER diagram](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/er-diagram.png)

### Stats and charts

![Stats and charts](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/stats-charts.png)

## Features

- **Portable & Safe**: Pure WASM engine (`sql.js`) with `CustomReadonlyEditorProvider` and a comment/literal-aware read-only SQL validator. Works on macOS, Linux, Windows, and Remote workspaces with zero native rebuilds.
- **Schema Explorer**: Browse tables, views, indexes, triggers, row counts, DDL definitions, and database metadata (`page_size`, encoding, journal mode, SQLite version, companion `-wal` file notice).
- **Rich Data Grid**: Server-side pagination, sorting, quick search, parameterized per-column filters, resizable columns, and type/PK/FK/NULL/BLOB/JSON badges.
- **Foreign-Key Row Jump**: Click the **`→`** jump button on any non-null foreign-key cell (or inside the Cell Inspector) to open the referenced table filtered to that row. Composite keys and `REFERENCES parent` without a column work too.
- **Open in SQL**: Send the current table view (search, filters, sort) to the SQL editor, or use **Query this value** in the Cell Inspector.
- **Keyboard Navigation**: Click a cell in the grid and use Arrow keys to move, `Cmd/Ctrl+C` to copy the active cell, `Cmd/Ctrl+Shift+C` to copy the entire row as JSON, and `Esc` to close the inspector.
- **Cell Inspector**: Side drawer for inspecting NULLs, numbers (with Unix epoch timestamp hint & hex), long text, pretty/raw JSON, URLs, BLOB hex + ASCII dumps, inline image previews, and one-click **Copy Row (JSON / Markdown)**.
- **SQL Query Editor**: Run read-only queries (`Cmd/Ctrl+Enter`), basic SQL formatting (`Cmd/Ctrl+Shift+F`), schema snippets, execution timing, persistent per-file history, sortable/filterable results, and CSV/JSON export.
- **Interactive ER Diagram**: Auto-laid-out SVG schema graph with FK edges, draggable table cards, pan/zoom/fit, hover highlighting, compact/full toggle, views toggle, double-click jump-to-table, and SVG export.
- **Summary Stats & Charts**: Per-column cardinality, null %, min/max/avg/median/sum, numeric histograms, categorical top-value bars, and a **Quick Chart Builder** (Bar / Line / Histogram) for tables or your latest SQL query result.

## Supported Extensions

`.sqlite`, `.sqlite3`, `.db`, `.db3`, `.s3db`

## Installation

### Option 1: Build & Install Locally from Source

```bash
git clone https://github.com/oieduardorabelo/vscode-sqlite-viewer.git
cd vscode-sqlite-viewer
npm install
npm run build
npm test
npm run package
code --install-extension sqlite-viewer-grid-sql-er-*.vsix --force
```

Then reload your VS Code window (`Cmd+Shift+P` → **Developer: Reload Window**).

### Option 2: Install a Prebuilt `.vsix`

```bash
code --install-extension path/to/sqlite-viewer-grid-sql-er-0.2.0.vsix
```

Or in VS Code: **Extensions** sidebar → **`⋯`** → **Install from VSIX...**

## Usage

- Click any `.sqlite`, `.sqlite3`, `.db`, `.db3`, or `.s3db` file in the Explorer — it opens automatically in **SQLite Viewer**.
- Or run **`SQLite Viewer: Open Database...`** from the Command Palette.
- Or right-click a database file in the Explorer → **Open with SQLite Viewer**.
- Try it immediately on the included sample database [samples/demo.sqlite](samples/demo.sqlite):
  ```bash
  code samples/demo.sqlite
  ```

### Keyboard Shortcuts

| Context | Shortcut | Action |
|---|---|---|
| Data Grid | `↑` `↓` `←` `→` | Move selected cell & update inspector |
| Data Grid | `Cmd/Ctrl + C` | Copy active cell value |
| Data Grid | `Cmd/Ctrl + Shift + C` | Copy entire row as JSON |
| Data Grid / SQL | `Esc` | Close Cell Inspector |
| SQL Editor | `Cmd/Ctrl + Enter` | Run read-only SQL query |
| SQL Editor | `Cmd/Ctrl + Shift + F` | Basic SQL format |
| SQL Editor | `Tab` | Insert 2 spaces |

### Configuration Settings

| Setting | Default | Description |
|---|---|---|
| `sqliteViewer.defaultPageSize` | `100` | Default rows per page (`25`, `50`, `100`, `250`, `500`) |
| `sqliteViewer.maxQueryRows` | `5000` | Maximum rows returned for custom SQL queries |
| `sqliteViewer.maxFileSizeMb` | `150` | Prompt before loading SQLite files larger than this into memory |

## Development

```bash
npm install
npm run create-sample-db   # regenerates samples/demo.sqlite
npm run typecheck          # strict TS check (extension host + webview)
npm run build              # esbuild extension + sql-wasm.wasm + vite webview
npm test                   # unit + integration tests (node --test)
npm run package            # builds the .vsix
npm run test:smoke -- *.vsix  # opens the .vsix in a real VS Code and clicks through it
```

Press **F5** in VS Code to launch an Extension Development Host pre-opened with `samples/demo.sqlite`.

### Release

```bash
npm version patch          # bumps package.json, commits, and creates the tag
git push --follow-tags     # the tag starts the Publish workflow
```

The workflow runs all checks, then publishes to the VS Code Marketplace with Trusted Publishing (no stored token).

## Project Docs

- [docs/IDEAS.md](docs/IDEAS.md) — Product vision, design principles, and future ideas
- [docs/PLAN.md](docs/PLAN.md) — Architecture, technical decisions, and milestones
- [docs/SCRATCHPAD.md](docs/SCRATCHPAD.md) — Engineering log and gotchas

## License

[MIT](LICENSE)
