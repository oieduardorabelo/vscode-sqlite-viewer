# Changelog

## Unreleased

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
