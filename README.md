# SQLite Viewer for VS Code

A fast, read-only, zero-native-dependency VS Code extension for visualizing SQLite databases — powered by **sql.js (WASM)** and **React + Vite**.

[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=oieduardorabelo.sqlite-viewer-grid-sql-er)
[![GitHub Repository](https://img.shields.io/badge/github-oieduardorabelo%2Fvscode--sqlite--viewer-blue)](https://github.com/oieduardorabelo/vscode-sqlite-viewer)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

## Screenshots

### Data grid and cell inspector

![Data grid and cell inspector](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/data-grid.png)

### SQL editor

![SQL editor](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/sql-editor.png)

### Query plan

![Query plan](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/query-plan.png)

### ER diagram

![ER diagram](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/er-diagram.png)

### Stats and charts

![Stats and charts](https://raw.githubusercontent.com/oieduardorabelo/vscode-sqlite-viewer/main/media/screenshots/stats-charts.png)

## Features

- **Portable & Safe**: Pure WASM engine (`sql.js`) with `CustomReadonlyEditorProvider` and a comment/literal-aware read-only SQL validator. Works on macOS, Linux, Windows, and Remote workspaces with zero native rebuilds.
- **Schema Explorer**: Browse tables, views, indexes, triggers, row counts, DDL definitions, and database metadata (`page_size`, encoding, journal mode, SQLite version, recent changes from the `-wal` file).
- **Always Fresh**: Shows committed changes that are still in the `-wal` file, and loads again when another program writes. It waits while a query runs or the Cell Inspector is open.
- **Rich Data Grid**: Server-side pagination, sorting, quick search, parameterized per-column filters, resizable columns, and type/PK/FK/NULL/BLOB/JSON badges.
- **Foreign-Key Row Jump**: Click the **`→`** jump button on any non-null foreign-key cell (or inside the Cell Inspector) to open the referenced table filtered to that row. Composite keys and `REFERENCES parent` without a column work too.
- **Open in SQL**: Send the current table view (search, filters, sort) to the SQL editor, or use **Query this value** in the Cell Inspector.
- **Keyboard and Screen Readers**: Everything works without a mouse, see [Keyboard Shortcuts](#keyboard-shortcuts). Grids, charts, and diagram tables have names for screen readers, and the focus is always visible.
- **Cell Inspector**: Side drawer for inspecting NULLs, numbers (with Unix epoch timestamp hint & hex), long text, pretty/raw JSON, URLs, BLOB hex + ASCII dumps, inline image previews, and one-click **Copy Row (JSON / Markdown)**.
- **SQL Autocomplete**: Tables, views, columns, functions, and keywords while you type. It knows aliases, subqueries, and `WITH`, and quotes names such as `"order items"` for you.
- **SQL Query Editor**: Run read-only queries (`Cmd/Ctrl+Enter`), basic SQL formatting (`Cmd/Ctrl+Shift+F`), schema snippets, execution timing, persistent per-file history, sortable/filterable results.
- **Query Plan**: Press **Explain** to see how SQLite runs a query. Full table scans and temporary indexes are marked.
- **Export**: Tables, filtered views, and query results as CSV, JSON, SQL `INSERT`, or Markdown. The SQL file has the table, its rows, and its indexes (no triggers, and no hidden `rowid` values), so you can import it with `sqlite3 new.db < file.sql`.
- **Interactive ER Diagram**: Auto-laid-out SVG schema graph with FK edges, draggable table cards (your layout is saved per file), pan/zoom/fit, hover highlighting, compact/full toggle, views toggle, double-click jump-to-table, and SVG export.
- **Summary Stats & Charts**: Per-column cardinality, null %, min/max/avg/median/sum, numeric histograms, categorical top-value bars, and a **Quick Chart Builder** (Bar / Line / Histogram) for tables or your latest SQL query result.

## Supported Extensions

`.sqlite`, `.sqlite3`, `.db`, `.db3`, `.s3db`

## Installation

Install [**SQLite Viewer: Grid, SQL & ER Diagram**](https://marketplace.visualstudio.com/items?itemName=oieduardorabelo.sqlite-viewer-grid-sql-er) from the VS Code Marketplace:

```bash
code --install-extension oieduardorabelo.sqlite-viewer-grid-sql-er
```

Or in VS Code, open the **Extensions** sidebar, search for `oieduardorabelo.sqlite-viewer-grid-sql-er`, and click **Install**.

To build it yourself, see [Development](#development).

## Usage

- Click any `.sqlite`, `.sqlite3`, `.db`, `.db3`, or `.s3db` file in the Explorer — it opens automatically in **SQLite Viewer**.
- Or run **`SQLite Viewer: Open Database...`** from the Command Palette.
- Or right-click a database file in the Explorer → **Open with SQLite Viewer**.
- No database at hand? Download [samples/demo.sqlite](https://github.com/oieduardorabelo/vscode-sqlite-viewer/raw/main/samples/demo.sqlite) and open it.

### Keyboard Shortcuts

| Context | Shortcut | Action |
|---|---|---|
| Data Grid / Results | `↑` `↓` `←` `→` | Move selected cell & update inspector |
| Data Grid / Results | `Home` / `End`, with `Cmd/Ctrl` | First or last column, first or last cell of the page |
| Data Grid | `Page Up` / `Page Down` | Previous or next page |
| Column header | `Enter`, `Shift + ←` / `→` | Sort, change the width |
| Data Grid | `Enter` | Follow the foreign key of the selected cell |
| Data Grid | `Cmd/Ctrl + C` | Copy active cell value |
| Data Grid | `Cmd/Ctrl + Shift + C` | Copy entire row as JSON |
| Data Grid / SQL | `Esc` | Close Cell Inspector |
| SQL Editor | `Cmd/Ctrl + Enter` | Run read-only SQL query |
| SQL Editor | `Cmd/Ctrl + Shift + F` | Basic SQL format |
| SQL Editor | `Ctrl + Space` | Show suggestions |
| Suggestions | `↑` `↓`, `Enter` or `Tab`, `Esc` | Move, accept, close |
| SQL Editor | `Tab` | Insert 2 spaces |
| SQL Editor | `Esc`, then `Tab` | Go to the next control |
| ER Diagram | `Tab`, then `↑` `↓` `←` `→` | Go to a table, and move it |
| ER Diagram | `Enter` | Browse the data of the table |
| Export menu | `↑` `↓`, `Enter`, `Esc` | Move, export, close |

### Configuration Settings

| Setting | Default | Description |
|---|---|---|
| `sqliteViewer.defaultPageSize` | `100` | Default rows per page (`25`, `50`, `100`, `250`, `500`) |
| `sqliteViewer.maxQueryRows` | `5000` | Maximum rows returned for custom SQL queries |
| `sqliteViewer.autoReload` | `true` | Load the database again when another program changes it |
| `sqliteViewer.maxFileSizeMb` | `500` | Ask before loading SQLite files larger than this into memory |

### Large Files

The whole file is loaded into memory. These times are from an Apple Silicon Mac with a local file, and one table that holds most of the data:

| File | Rows | Open | Show or sort a page | Search all rows | Stats of all columns | Export to CSV |
|---|---|---|---|---|---|---|
| 45 MB | 0.2 million | under 0.1 s | under 0.1 s | 0.2 s | 1 s | 0.3 s |
| 134 MB | 0.6 million | under 0.1 s | 0.1 s | 0.5 s | 4 s | 0.7 s |
| 444 MB | 2.1 million | 0.1 s | 0.2 s | 1.5 s | 15 s | 2.5 s |
| 1.8 GB | 8.8 million | 0.5 s | 0.6 s | 6 s | 70 s | 10 s |

- Files of **2 GB or more** do not open.
- Memory: about 2 times the file size after opening. Stats of a big table can need 8 times the file size. Close the tab to free it.
- SQLite runs in its own thread, so VS Code stays fast, and anything that takes long has a **Cancel** button.

## Development

```bash
git clone https://github.com/oieduardorabelo/vscode-sqlite-viewer.git
cd vscode-sqlite-viewer
npm install
npm run create-sample-db   # regenerates samples/demo.sqlite
npm run check              # all checks: types, tests, build, changelog, package
npm run test:smoke         # opens the .vsix in a real VS Code and clicks through it
```

To install your own build, run `npm run check`, then `code --install-extension sqlite-viewer-grid-sql-er-*.vsix --force`, and reload the VS Code window.

`npm install` also turns on a pre-push hook that runs `npm run check`. More rules for people and AI agents are in [AGENTS.md](AGENTS.md).

Press **F5** in VS Code to launch an Extension Development Host pre-opened with `samples/demo.sqlite`.

### Release

1. Write the notes under `## Unreleased` in `CHANGELOG.md`, and push to `main`.
2. Go to **Actions → Publish → Run workflow**, and pick `patch`, `minor` or `major`.

The workflow runs all checks, commits the new version, creates the tag, publishes to the VS Code Marketplace with Trusted Publishing (no stored token), and creates a GitHub release with the `.vsix`. Use **Dry run** to only build and test the next version.

## Project Docs

- [docs/IDEAS.md](docs/IDEAS.md) — Product vision, design principles, and future ideas
- [docs/PLAN.md](docs/PLAN.md) — Architecture, technical decisions, and milestones
- [docs/SCRATCHPAD.md](docs/SCRATCHPAD.md) — Engineering log and gotchas

## License

[MIT](LICENSE)
