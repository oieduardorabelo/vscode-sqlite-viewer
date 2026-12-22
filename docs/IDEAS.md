# Ideas & Product Vision

## Core Vision
Make opening a `.sqlite`, `.sqlite3`, `.db`, `.db3`, or `.s3db` file inside VS Code feel instant, native, safe, and visually illuminating — no external desktop app, no native binary crashes, no accidental writes.

## Design Principles
1. **Zero-friction portability**: Pure WASM (`sql.js`) means the extension works across macOS, Linux, Windows, Apple Silicon, x64, Remote SSH, Dev Containers, and VS Code Web-compatible environments with zero native rebuilds.
2. **Safe by default (read-only)**: The viewer uses `CustomReadonlyEditorProvider`, reads a snapshot into memory, and enforces read-only SQL execution so inspecting production backups or app state can never corrupt data.
3. **Dense, native VS Code aesthetic**: Honor VS Code theme variables (`--vscode-*`) across Light, Dark, and High Contrast themes. No heavy third-party UI kits fighting the editor palette.
4. **Progressive detail**: Grids stay fast and compact (truncated cell previews + lazy BLOB loading), while clicking any cell opens a rich Inspector drawer (formatted JSON, long text, hex/ASCII dump, inline image preview for PNG/JPEG/GIF/WebP/SVG).
5. **Visual understanding first**: Beyond rows and columns, users immediately want to understand *shape*: foreign-key relationships (interactive ER diagram), column distributions (histograms/bar charts), and null/cardinality health.

## v1 Feature Scope
- [x] Read-only custom editor for `.sqlite`, `.sqlite3`, `.db`, `.db3`, `.s3db`
- [x] Command Palette launcher (`SQLite Viewer: Open Database...`) + explorer context menu action
- [x] Schema sidebar: Tables, Views, Indexes, Triggers, row counts, search/filter, DB metadata (page size, page count, encoding, journal mode, SQLite version, file size, WAL notice)
- [x] Data grid: server-side pagination, sorting, quick search, structured column filters (parameterized), resizable columns, type badges, DDL tab
- [x] Cell Inspector: NULL, numbers/timestamps, URL detection, text with length/word stats, JSON pretty-print with collapsible tree-like formatted view, BLOB hex+ASCII viewer & image preview
- [x] SQL Query Editor: `Cmd/Ctrl+Enter` execute, read-only SQL guard, basic formatting, quick snippets, execution timing, query history (persisted per file), result sorting/filtering/inspection/charting
- [x] Export: CSV (RFC 4180 escaped) and JSON (pretty/compact) for tables or query results via VS Code Save dialog
- [x] Schema/ER Diagram: Interactive SVG with FK-aware auto-layout, draggable table cards, pan/zoom/fit, edge hover highlighting, compact/detailed toggle, jump-to-table, SVG export
- [x] Summary Stats & Charts: Per-column stats (null %, distinct, min/max/avg/median/sum), numeric histograms, categorical top-value bars, and a quick chart builder (bar/line/histogram)
- [x] File-change detection & one-click reload + WAL sidecar warning banner

## Future Ideas (v2+)
- **Opt-in edit mode**: Dirty-state editing with SQL preview diff before saving back to disk.
- **SQLite Extensions / FTS**: Better inspection of `FTS5` virtual tables and R-Tree tables.
- **Schema Diff**: Compare two `.sqlite` files side-by-side and generate migration SQL.
- **Query Tabs**: Multiple named SQL scratchpad tabs synced to `.sql` files in the workspace.
- **Explain Query Plan**: Visual tree rendering of `EXPLAIN QUERY PLAN` output with index scan warnings.
- **Spatial / Geo preview**: Render GeoJSON/WKT points in a lightweight preview panel.
- **Large DB streaming**: Optional worker-thread/native `better-sqlite3` backend when opening multi-GB databases on desktop.
- **Keyboard-first grid navigation**: Arrow keys, `Cmd+C` cell copy, `Cmd+Shift+C` row as JSON/Markdown table.
- **Copy as SQL INSERT / Markdown**: Handy extra export formats in the context menu.
- **Command-line / URI deep link**: Open directly to a specific table via command arguments.
