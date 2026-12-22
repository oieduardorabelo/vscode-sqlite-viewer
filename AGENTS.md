# Agent guide

VS Code extension: read-only SQLite viewer. Extension host in `src/`, React webview in `webview/src/`, and `src/db/` is shared by both.

Rules that a script can check live in scripts, not here. If you find a new kind of mistake, add a check first, and write it here only if no check is possible.

## Commands

| When | Command |
|---|---|
| Before each commit | `npm run check` (typecheck, tests, build, changelog, package, package content) |
| UI, packaging, or VS Code API changes | `npm run check && npm run test:smoke` (real VS Code) |
| Release | GitHub **Actions → Publish**. Never tag or publish from a local machine |

- The smoke test downloads VS Code. To use the installed one on macOS: `VSCODE_PATH="/Applications/Visual Studio Code.app/Contents/MacOS/Code" npm run test:smoke`
- Before you change a workflow: `brew install actionlint shellcheck`, so `npm run check` lints it too. CI always does.
- `npm install` turns on the pre-push hook, which runs `npm run check`. Do not skip it with `--no-verify`.

## Change workflow

1. Add a test for each bug fix. Pure logic goes in `src/db/`, so it can be tested without a UI.
2. For a new UI feature, add a step to `scripts/smokeTest.mjs`. For a new view, also call `checkNames`, which finds controls without a name for screen readers.
3. Write user-facing changes under `## Unreleased` in `CHANGELOG.md`, in simple English.
4. Update `README.md` for new features, shortcuts, or settings. If the UI in the pictures changed: `SMOKE_SCREENSHOTS=/tmp/shots npm run test:smoke`, look at them, and copy the ones without `light-` to `media/screenshots/`.
5. Push, and wait for CI to be green on Linux, Windows and macOS.

## Ask the owner first

- A release: it goes public at once, and a version can not be used twice.
- A new `name` or `publisher` in `package.json`: it is the extension ID, and a new one is a new extension for users.
- A new name for the repo or for `publish.yml`: Marketplace Trusted Publishing matches both by exact name.
- Dependabot: the owner does not want it.
- Rewriting pushed history.

## Things that break in silence

- **Grid cells can be previews.** Text over 2,000 characters and BLOBs are cut in `CellValue`. Load the full value before you copy, compare, or filter (`webview/src/utils/copyRow.ts`).
- **Never round data, only its display.** Integers over 2^53 are `bigint` or `BigIntCell`. Use `src/db/histogram.ts`, `cellToNumber` and `formatExact`, not `Number()` or `toFixed`.
- **Rows and query can be out of sync.** New filters are set before new rows arrive. Use the query stored with the loaded rows.
- **Row offsets need the same SQL.** SQLite can return `SELECT v` in another order than `SELECT *`. Build every read of a table view with `buildTableSelect`.
- **The main file alone can be wrong or old.** Always read it with `readDatabaseFiles`, and compare with `node:sqlite` in tests.
- **After a reload, a row number can be another row.** Never repeat a cell request on the new file.
- **SQLite runs in a worker** (`src/db/dbWorker.ts`). Never call `SqliteService` from the extension host, it blocks VS Code.
- **Foreign keys** can have no target column, other casing, many columns, or a missing parent. Use `src/db/foreignKeys.ts`, not raw PRAGMA data.
- **React state is one render late in window events.** A drag can end before the next render, so read its last value from a ref.
- **VS Code also gets webview keys.** Call `stopPropagation()` for a shortcut that VS Code uses too, such as `Cmd+Shift+C`.
- **SQL text from values:** use bound parameters, or `buildSelectSql` when the user must see the SQL.
- **`.vscodeignore`:** `!` rules win over all others, so they can add files back.
- **VS Code on Ubuntu** needs `--no-sandbox` on every start, or it exits with no error.
- **Marketplace:** names must be unique across all publishers, and search does not show every taken name. A new version takes some minutes to go live, so check it before you say it is live.
- **A browser test with a fake host is not VS Code.** Say which one you tested.
