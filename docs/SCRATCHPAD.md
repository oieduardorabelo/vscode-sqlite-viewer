# Engineering Scratchpad

Running log of decisions, discoveries, gotchas, and verification checks as we build the extension end to end.

## Environment Notes (2026-12-22)
- OS: macOS
- Node: `v26.15.1`
- npm: `12.2.3`
- Git: `2.98.0`
- Repo started completely empty with no prior commits.
- User choices locked in:
  - Read-only viewer for v1 (browse, filter/sort/paginate, SELECT queries, export CSV/JSON)
  - `sql.js` (WASM) engine for portability & zero native deps
  - React + Vite for webview UI
  - All 4 visualization features: ER diagram, SQL query editor w/ history, cell inspector & CSV/JSON export, summary stats & charts
  - Keep ideas, scratchpads, and plans inside the repo and commit as we go

## Design Notes & Gotchas to Watch
- **sql.js WASM path**: In bundled VS Code extensions, `locateFile` should point directly to `path.join(extensionUri.fsPath, 'dist', 'sql-wasm.wasm')` (or `wasmBinary` read via `fs.readFile` — passing `wasmBinary` is even more reliable across virtual/remote filesystems!).
- **Read-only SQL guard**: Must NOT naively regex-search for `DROP` or `DELETE` because column names (`deleted_at`), string literals (`'DROP TABLE foo'`), or comments (`-- delete old`) would false-positive. Solution: write a tiny character-level SQL lexer that strips `-- line` comments, `/* block */` comments, `'single'`, `"double"`, and `` `backtick` `` literals/identifiers, splits on `;`, then inspects the first keyword (and handles `PRAGMA key = val` vs `PRAGMA key` / `PRAGMA table_info(...)`).
- **PRAGMA safety**: Allow read-only `PRAGMA` calls without `=` (e.g. `PRAGMA table_info(x)`, `PRAGMA database_list`, `PRAGMA foreign_keys`), and block assignment forms (`PRAGMA ... = ...`) and mutating pragmas like `writable_schema`, `wal_checkpoint`, `optimize`, `shrink_memory`, `incremental_vacuum`.
- **Large cells & BLOBs over postMessage**: Keep grid payloads small. Convert `Uint8Array` cells into structured preview objects (`{ kind: 'blob', byteLength, hexPreview, mime }`) and cap inline text at `MAX_GRID_TEXT_LENGTH = 2000`. Fetch full content only when inspecting or exporting.
- **SQLite `WITHOUT ROWID` / views / composite PKs**: Never assume a `rowid` column exists. Use `SELECT *` with `LIMIT ? OFFSET ?` for paging, and `COUNT(*)` for total rows. For lazy `getCell`, pass the exact table/view, column, and row offset (or `rowid` when available, otherwise `LIMIT 1 OFFSET ?` matching the current sort/filter).
- **CSP + Vite**: Use `vite` with `base: './'` and fixed filenames (`assets/index.js`, `assets/index.css`) so the extension provider can inject a fresh cryptographic nonce on the `<script type="module">` tag cleanly without manifest parsing. Also make sure the webview does NOT emit inline event handlers.
- **Theme adaptation**: Map all surfaces, borders, badges, accents, and chart series to VS Code theme CSS variables with tasteful fallback colors so it also previews cleanly in a regular browser via `vite dev`.
- **Charting & ER diagram without heavy deps**: Pure React + SVG keeps the VSIX tiny, loads instantly, respects VS Code themes natively, and gives us full control over interactions (hover tooltips, drag/pan/zoom, crow's-foot FK lines, SVG export).
- **TypeScript & `sql.js`**: Install `@types/sql.js` (or provide a tiny `src/db/sql.js.d.ts` if needed) so strict TS passes with zero `any` leaks.
- **Package icon**: VS Code expects a PNG icon for marketplace packaging (SVG is disallowed by `vsce`). We can generate a clean minimalist PNG icon or check if we should add one during polish.

## Progress Log
- Initialized `docs/IDEAS.md`, `docs/PLAN.md`, `docs/SCRATCHPAD.md`, `.gitignore`, and `README.md`.
- Built `package.json`, `tsconfig.json`, `esbuild.mjs`, `.vscode/launch.json`, `.vscode/tasks.json`, and Vite+React webview config (`b7f7a43`).
- Implemented `src/db/types.ts`, `src/db/sqlUtils.ts`, `src/db/sqliteService.ts`, `src/protocol/messages.ts`, `src/editor/sqliteEditorProvider.ts`, and `src/extension.ts` (`f891059`).
- Built React webview UI: theme CSS, typed host RPC bridge, `Sidebar`, `DataGrid` (paging/sort/filter/DDL/resize), `CellInspector` (JSON/text/hex/image BLOB), `QueryEditor` (run/format/snippets/history/export), `ErDiagram` (auto-layout/drag/pan/zoom/SVG export), and `StatsPanel` (column profile, histograms, quick chart builder) (`f690067`).
- Added `scripts/createSampleDb.mjs` -> `samples/demo.sqlite` (102 KB; 9 tables incl. `WITHOUT ROWID` & self-FK, 1 view, 5 indexes, 1 trigger, JSON, long truncated text, PNG/SVG/binary BLOBs).
- Added `scripts/runTests.mjs`, `tests/sqlUtils.test.ts`, and `tests/sqliteService.test.ts`: **15/15 passing (92 ms)**, zero TypeScript errors across extension host & webview, clean `esbuild` + `vite` production builds.
- `v0.2.0`: FK row jump, grid keyboard navigation, row copy (JSON / Markdown), open in SQL, PNG icon, MIT license, and public GitHub repo.
  - FK targets are resolved once in `src/db/foreignKeys.ts`. `PRAGMA foreign_key_list` gives no column for `REFERENCES parent`, and gives names as typed in the DDL.
  - VS Code forwards webview keydown events to the workbench. The grid stops `Cmd/Ctrl+Shift+C`, or VS Code also opens an external terminal.
  - Grid text over 2,000 chars is only a preview, so copy loads the full text first.
- `v0.2.1`: restore replaced SQL, FK jump for BLOB and long text keys, and automatic publishing.
  - Releases run from **Actions → Publish** (`publish.yml`), not from a local tag. It uses Marketplace Trusted Publishing (OIDC, no stored token).
  - `scripts/smokeTest.mjs` drives the `.vsix` in a real VS Code. Every VS Code start on Ubuntu needs `--no-sandbox`, or it exits with no error.
- `v0.2.2`: SQLite in a worker thread, cancel, exports without limits, light theme colours, CI on Linux, Windows and macOS.
  - The inspector read a different row than the grid for indexed columns, because `SELECT v` used the index order.
  - sql.js rounds integers over 2^53, unless it is asked for `bigint`.
  - Exported SVG must have no `color-mix()` or CSS variables: other viewers can not read them.
- `v0.3.0`: SQL autocomplete. `document.execCommand('insertText')` keeps undo in a textarea, a new `value` does not.
- `v0.4.0`: `-wal` and `-journal` support, automatic reload. sql.js can not open a file in WAL mode, so bytes 18 and 19 of the copy are set to 1.
- `v0.5.0`: query plan, SQL and Markdown export. sql.js removed a byte order mark at the start of a text, because of its default `TextDecoder`.
- `v0.6.0`: keyboard and screen reader support, saved ER layout, smoke test for all features. `files.simpleDialog.enable` turns the save dialog into HTML, so a test can use it.

## Smoke Check Checklist
- [x] `dist/extension.js` bundled cleanly with `vscode` external
- [x] `dist/sql-wasm.wasm` copied into `dist/`
- [x] `dist/webview/assets/index.js` & `dist/webview/assets/index.css` built with deterministic names for nonce-based CSP
- [x] `samples/demo.sqlite` generated and ready for **F5** launch
- [x] All 15 unit & integration tests pass
- [x] Repo docs (`IDEAS.md`, `PLAN.md`, `SCRATCHPAD.md`) updated and committed incrementally
