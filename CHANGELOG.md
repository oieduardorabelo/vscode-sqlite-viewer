# Changelog

## Unreleased

## 0.6.1

- **Fixed:** a SQL export of a full-text table lost the `rowid` when the table name has `--` or `/*`.
- **Fixed:** the histogram in stats put some integers over 9,007,199,254,740,991 in the wrong bar.
- **Fixed:** the average in charts rounded large integers, and a sum of a large number and many small ones lost the small ones.
- **Fixed:** two different BLOBs or long texts could have the same label in a chart.
- **Fixed:** a new query result kept the Cell Inspector of the old one open.
- **Screen readers:** the query history panel now has a name.
- **Fixed:** ER diagram tables covered each other after you moved one in the **Compact** view and went back to full columns.

## 0.6.0

- **Keyboard:** everything works without a mouse. New in the grid: `Home`, `End`, `Page Up`, `Page Down`, and `Enter` to follow a foreign key. Query results, the ER diagram, and the export menu now have keys too.
- **Screen readers:** all controls, grids, charts, and diagram tables have names, and the focus is always visible.
- **ER diagram:** your layout is saved for each file, with the **Compact** and **Show views** choices.
- **Fixed:** charts showed negative values wrong, counted empty values as 0, and rounded small numbers to 0. Now they also say when they do not show all rows or groups.
- **Fixed:** stats showed numbers such as `0.00001` as 0.
- **Fixed:** the JOIN snippet was wrong for foreign keys with many columns, and snippets did not work for names with a quote.
- **Fixed:** charts put different BLOBs or long texts in one group when they start the same.
- **Fixed:** charts, and the median and sum in stats, rounded integers over 9,007,199,254,740,991. Infinity was shown as 0 in stats.
- **Fixed:** a SQL export of a full-text table (FTS) now keeps the `rowid`, because other tables point to it.
- **SQL editor:** press `Esc`, then `Tab`, to go to the next control.

## 0.5.0

- **Query plan:** the new **Explain** button shows how SQLite runs a query, and marks full table scans and temporary indexes.
- **Export as SQL:** `CREATE TABLE`, `INSERT` rows, and indexes. Values keep their exact type, so an import gives the same table back.
- **Export as Markdown:** for issues, docs, and chats.
- **Fixed:** query results with the columns `x` and `X` now get different names, because SQLite sees them as the same name.
- **Fixed:** a byte order mark at the start of a text was removed.
- **Fixed:** clearing the history while a query runs did not work.

## 0.4.0

- **Recent writes:** rows that are only in the `-wal` file now show, so you see what SQLite sees while your app runs. Before, only the main file was read. A transaction that did not finish, in `-wal` or `-journal`, is left out.
- **Automatic reload:** the database loads again when another program changes it. Your table, page, filters, and SQL stay. It waits while a query runs or the Cell Inspector is open. Turn it off with `sqliteViewer.autoReload`.
- **Fixed:** the file was read in one pass, so a write at the same moment could give a broken copy. Now the files are checked to belong together.
- **Fixed:** the watcher for changes did not work for file names with characters such as `[`.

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
