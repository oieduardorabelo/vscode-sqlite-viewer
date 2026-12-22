# Architecture & Implementation Plan

## Goals
Build a complete, polished, zero-native-dependency VS Code extension for visualizing SQLite databases with a React + Vite webview and `sql.js` (WASM).

## High-Level Architecture

```
┌──────────────────────────────────────────────────────────┐
│                 VS Code Extension Host                   │
│                                                          │
│  src/extension.ts                                        │
│    └─ SqliteEditorProvider (CustomReadonlyEditorProvider)│
│         ├─ File I/O via vscode.workspace.fs (remote-safe)│
│         ├─ Reads main + -wal + -journal, polls changes   │
│         ├─ Nonce-secured Webview HTML + CSP              │
│         ├─ Message Router (typed protocol)               │
│         ├─ Save Dialog for CSV/JSON/SVG exports          │
│         └─ DbClient (one worker per file, cancel)        │
│            └─ dbWorker thread: SqliteService (sql.js)    │
│              ├─ In-memory DB snapshot                    │
│              ├─ Schema introspection & DB PRAGMAs        │
│              ├─ Parameterized query/filter/sort/paging   │
│              ├─ Lazy BLOB preview loader                 │
│              ├─ Column statistics & histogram SQL        │
│              └─ Read-only SQL validator (sqlUtils.ts)    │
└──────────────────────────┬───────────────────────────────┘
                           │ typed postMessage protocol
                           │ (src/protocol/messages.ts)
┌──────────────────────────▼───────────────────────────────┐
│                Webview (React + Vite)                    │
│                                                          │
│  webview/src/                                            │
│    ├─ App.tsx (workspace shell, tabs, reload/WAL banner) │
│    ├─ Sidebar (schema explorer, metadata, search)        │
│    ├─ DataGrid (paged rows, sort, filters, DDL view)     │
│    ├─ CellInspector (JSON, text, hex/ASCII, image BLOB)  │
│    ├─ QueryEditor (SQL editor, history, snippets, stats) │
│    ├─ ErDiagram (interactive SVG, auto-layout, drag/zoom)│
│    ├─ StatsPanel (column cards, histograms, quick charts)│
│    └─ ExportMenu (CSV / JSON)                            │
└──────────────────────────────────────────────────────────┘
```

## Key Technical Decisions
1. **Engine: `sql.js` (WASM)**
   - Load `sql-wasm.wasm` from `dist/sql-wasm.wasm` (copied during build).
   - Read DB bytes with `vscode.workspace.fs.readFile(uri)` so local and remote filesystems work seamlessly.
   - `src/db/sidecarFiles.ts` adds committed changes from `-wal`, and takes back an unfinished transaction with `-journal`, before sql.js opens the bytes.
2. **Read-Only Safety**
   - `CustomReadonlyEditorProvider` ensures VS Code never marks the DB file dirty or writes back.
   - `isReadOnlySql()` strips comments and quoted strings before checking statements so only `SELECT`, `WITH`, `EXPLAIN`, `VALUES`, and read-only `PRAGMA` calls run.
   - All table browsing, sorting, and structured filtering use `escapeIdent()` for identifiers and `?` bound parameters for values.
3. **Performance & Payload Hygiene**
   - Paginated queries (`25 | 50 | 100 | 250 | 500` rows per page; default `100`).
   - BLOB values in grid responses are represented as lightweight descriptors (`__type: 'blob'`, byte length, hex preview of first 24 bytes, detected MIME hint). Full BLOB inspection fetches on demand up to 1 MB via `getBlob`.
   - Long text cells are truncated in grid rows (configurable preview cap, e.g., 2,000 chars) while `getCell` fetches the full cell text when inspected.
   - Webview uses `retainContextWhenHidden: true` so switching tabs doesn't reset ER layout or query results.
4. **Shared Types & Protocol**
   - `src/db/types.ts`: Schema, Table, Column, ForeignKey, Index, Trigger, DbMeta, QueryResult, FilterRule, ColumnStats, CellValue.
   - `src/protocol/messages.ts`: Discriminated unions `WebviewToExtensionMessage` and `ExtensionToWebviewMessage` with `requestId` correlation for clean async request/response handling in React.
5. **Zero-Dependency Visualizations**
   - ER Diagram: pure SVG with connected-component layered auto-layout, smooth Bézier FK edges, crow's-foot markers, drag/pan/zoom, hover highlight, SVG export.
   - Charts: pure SVG histograms, horizontal category bar charts, and bar/line chart builder with tooltips.
6. **Build Pipeline**
   - `esbuild.mjs`: bundles `src/extension.ts` -> `dist/extension.js` (CommonJS, external `vscode`) and copies `sql-wasm.wasm` -> `dist/sql-wasm.wasm`.
   - `vite` (`webview/vite.config.ts`): bundles `webview/` -> `dist/webview/` with deterministic entry filenames (`assets/index.js`, `assets/index.css`) and `base: './'`.
   - `tsc --noEmit`: type-checks both extension host and webview.
7. **Verification Strategy**
   - `node --test` unit tests for `sqlUtils.ts` (identifier quoting, read-only SQL guard, comment/string edge cases, filter builder, CSV/JSON serialization).
   - `node --test` integration tests for `sqliteService.ts` against a generated SQLite fixture (`tests/fixtureBuilder.ts`) covering tables, views, composite PKs, FKs, `WITHOUT ROWID`, JSON, BLOBs/PNGs, NULLs, pagination, filtering, sorting, stats, and blocked mutating queries.
   - Build + typecheck + VSIX package dry-run (`@vscode/vsce` if available or manifest validation).

## Milestones
1. **Docs & Repo Setup** — `docs/IDEAS.md`, `docs/PLAN.md`, `docs/SCRATCHPAD.md`, `.gitignore`, `README.md`.
2. **Project Scaffold & Build** — `package.json`, `tsconfig.json`, `esbuild.mjs`, `webview/` Vite + React setup, `.vscode/launch.json`.
3. **Database Layer & Editor Provider** — `types.ts`, `sqlUtils.ts`, `sqliteService.ts`, `messages.ts`, `sqliteEditorProvider.ts`, `extension.ts`.
4. **Webview Shell & Data Grid** — CSS theme system, `vscode.ts` RPC client, `Sidebar`, `DataGrid` (paging, sort, filter, quick search, DDL view).
5. **Query Editor, Inspector & Export** — `CellInspector` (JSON/text/hex/image), `QueryEditor` (run, history, snippets, format), `ExportMenu` (CSV/JSON).
6. **ER Diagram & Stats Charts** — `ErDiagram` (auto-layout, drag/pan/zoom, SVG export), `StatsPanel` (column stats, histograms, bars, chart builder).
7. **Testing, Sample DB, Verification & Polish** — Unit/integration tests, `samples/demo.sqlite` generator + fixture, typecheck, production build, packaging verification.

## Roadmap to 1.0

Status: `todo`, `doing`, `done` (published and seen live).

| Version | Content | Done when | Status |
|---|---|---|---|
| 0.2.2 Solid | Large files, Windows and macOS in CI, light theme | 50, 150 and 500 MB tested, real limits in README, CI green on 3 systems | done |
| 0.3.0 Write SQL | SQL autocomplete | Works with aliases and quoted names | done |
| 0.4.0 Fresh data | Rows from the `-wal` file, reload when the file changes | Rows match what SQLite itself returns | done |
| 0.5.0 Understand and share | Query plan view, export as `INSERT` and Markdown | Full table scans are marked, exported SQL imports back correctly | done |
| 0.6.0 Polish | Keyboard and screen reader support, saved ER layout, new screenshots | No known data bugs, all features in the smoke test | done |
| 1.0.0 | No new features planned, only what real use finds | The owner tried it on real databases, and decides to publish | todo |

Not in this plan: edit mode, schema diff, files too big for memory, Open VSX.

### Needs the owner

- **Publish 1.0.0, when you want:** first add notes under `## Unreleased` in `CHANGELOG.md`, then GitHub **Actions → Publish**, branch `main`, bump `major`.
- **Real use:** open some of your own databases, best one that an app writes to at the same time. All tests use the demo file or made-up data.
- **Real screen reader:** names, roles and keys are tested, but nobody listened to it with VoiceOver or NVDA yet.
- **Open VSX** (Cursor, VSCodium): needs your account and token. Not in this plan.

### Measurements and decisions

**0.2.2**

- Old code ran SQLite in the extension host: stats of a 444 MB file blocked VS Code for 17 s, JSON export failed (`Invalid string length`), and an endless query needed a restart. Now SQLite runs in a worker thread (`src/db/dbWorker.ts`), and the longest block of the host is 3 ms at every size.
- Cancel stops the worker and opens the file again (0.06 s at 444 MB, 1 s at 1.8 GB). sql.js has no way to interrupt a query.
- Times per size are in the README. Peak memory with stats: 0.6 GB (45 MB file), 1.3 GB (134 MB), 3.7 GB (444 MB), 13 GB (1.8 GB). Most of it is `COUNT(DISTINCT)`.
- Exports go to a temp file in chunks, then to the target, so a failed export leaves no half file.
- CI uses the Intel Mac runner. Jobs for the arm64 one waited 15 minutes and failed, because GitHub had no free machine.

**0.3.0**

- Autocomplete is pure logic in `src/db/sqlComplete.ts`, with no parser library. The tests run each accepted suggestion in SQLite.
- It is off where it would take keys from the user: after a complete word, in strings and comments, and for one letter after a table name (this is an alias).

**0.4.0**

- The tests copy the files of a live writer, and compare all rows with real SQLite (`node:sqlite`): three page sizes, uncommitted and cut transactions, restarted WAL, smaller database, rollback journal, and super-journal.
- Files are read in the order sidecars, main, sidecars, sidecars. If a new `-wal` or `-journal` started in between, all is read again.
- Changes are found by polling 3 files each 1.5 s, only while the tab is visible. File events do not come for remote files, and come late on Windows for files that stay open.
- After a reload, a query or stats that took over 1 s does not run again by itself.

**0.5.0**

- The tests import the exported SQL with real SQLite (`node:sqlite`), and compare value, type and bytes of every cell. sql.js gives integers as `bigint` and reals as `number`, so `10` and `10.0` stay different.
- A SQL export has the `CREATE TABLE`, the rows, and the indexes. Not included: triggers. The `rowid` is only written for FTS tables, where other tables point to it. In a normal table without `INTEGER PRIMARY KEY` it is not data: `VACUUM` can change it, and `.dump` leaves it out too.
- The plan marks a full scan of a normal table, and a temporary index. For virtual tables SQLite does not say it, so the plan does not either.

**0.6.0**

- The ER layout is in the workspace state of VS Code, one per file. New tables go below the saved ones, and removed tables are ignored.
- Charts use the first 1,000 rows of a table and say so. Their numbers are exact, also for integers over 2^53. BLOBs and long texts are grouped by a hash of the full value, because the grid only has their start.
- No data bugs are known.
- The smoke test covers each feature in VS Code stable on 3 systems, and in 1.85 on Linux. It compares exported files with the database, and it fails when a control has no accessible name.
- The README pictures come from the smoke test, so they always show the real extension.
