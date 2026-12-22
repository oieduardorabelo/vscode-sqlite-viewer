# Changelog

## Unreleased

## 0.3.0

- **SQL autocomplete:** suggestions for tables, views, columns, functions, and keywords while you type. It knows aliases (`o.`), subqueries, and `WITH`, and adds quotes to names that need them.
- **SQL editor:** `Tab` can be undone, and `Shift+Tab` moves the focus out of the editor.

## 0.2.2

**New**

- **Large files:** SQLite now runs in its own thread, so a slow query, search or export never blocks VS Code. Tested with files up to 1.8 GB. The warning before loading now starts at 500 MB (was 150 MB).
- **Cancel:** a button in the top bar stops anything that takes long: a query, a search, or stats. Exports have it in their progress message.
- **Export:** no more limit of 50,000 rows for query results, and tables of any size work.
- **Light theme:** badges, numbers, charts and the ER diagram have colours that are easy to read. An exported ER diagram uses the colours of your theme.

**Fixed**

- The Cell Inspector, copy, and foreign-key jump could load a long text or BLOB from the wrong row, when the column had an index.
- Integers over 9,007,199,254,740,991 were rounded. All digits show now. In JSON exports they are text.
- Generated columns were missing in the schema, and made the types of the other columns wrong.
- A query result with two columns of the same name lost one of them in JSON export. Repeated names now get a number, such as `name_2`.
- Stats failed for columns where the sum of integers is too large.
- Charts counted `NULL` and empty text as 0.
- An export that failed showed no message.

## 0.2.1

- **SQL editor:** when "Open in SQL", a snippet, or a history item replaces SQL you wrote, **Restore my SQL** brings it back.
- **Foreign-key jump:** now works for BLOB keys up to 32 bytes (such as UUID and SHA-256) and for long text keys.
- **Filters:** `=` and `≠` accept BLOB values, for example `x'00FF'`.
- **README:** Marketplace install steps, and working links on the Marketplace page.

## 0.2.0

First version on the VS Code Marketplace.

- Data grid with paging, sorting, search, filters, and keyboard navigation
- Foreign-key row jump, cell inspector, and row copy as JSON or Markdown
- Read-only SQL editor with history, snippets, and "Open in SQL"
- ER diagram, column stats, and charts
- CSV and JSON export
