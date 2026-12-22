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
│         ├─ WAL sidecar check + FileSystemWatcher         │
│         ├─ Nonce-secured Webview HTML + CSP              │
│         ├─ Message Router (typed protocol)               │
│         ├─ Save Dialog for CSV/JSON/SVG exports          │
│         └─ SqliteService (sql.js WASM wrapper)           │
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
   - Check companion `<file>-wal` file via `vscode.workspace.fs.stat` and display a gentle warning when uncommitted WAL data exists.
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
