import React, { useMemo, useRef, useState } from 'react';
import type {
  CellValue,
  ExportFormat,
  QueryHistoryEntry,
  QueryResponse,
  SchemaSnapshot,
  SortSpec
} from '@shared/db/types';
import {
  cellToPlainString,
  compareNumericCells,
  formatNumber,
  formatRelativeTime,
  formatSqlBasic,
  isNumericCell
} from '../utils/format';
import { host } from '../vscode';
import { renderCell } from './DataGrid';
import { ExportMenu } from './ExportMenu';
import {
  IconHistory,
  IconPlay,
  IconSearch,
  IconSortDown,
  IconSortUp,
  IconTrash
} from './Icons';

interface QueryEditorProps {
  schema: SchemaSnapshot;
  selectedObject: string | null;
  sql: string;
  onSqlChange: (sql: string) => void;
  onReplaceSql: (sql: string) => void;
  onRestoreSql: (() => void) | null;
  history: QueryHistoryEntry[];
  onHistoryChange: (history: QueryHistoryEntry[]) => void;
  maxQueryRows: number;
  onResultChange?: (result: QueryResponse | null) => void;
  onInspectCell: (selection: {
    sql: string;
    column: string;
    columnIndex: number;
    rowIndex: number;
    preview: CellValue;
  }) => void;
  selectedCellKey: string | null;
}

export const QueryEditor: React.FC<QueryEditorProps> = ({
  schema,
  selectedObject,
  sql,
  onSqlChange,
  onReplaceSql,
  onRestoreSql,
  history,
  onHistoryChange,
  maxQueryRows,
  onResultChange,
  onInspectCell,
  selectedCellKey
}) => {
  const [result, setResult] = useState<QueryResponse | null>(null);
  const [executedSql, setExecutedSql] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(true);
  const [historyFilter, setHistoryFilter] = useState('');
  const [resultFilter, setResultFilter] = useState('');
  const [sort, setSort] = useState<SortSpec | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lineNumsRef = useRef<HTMLDivElement>(null);

  const lineCount = useMemo(() => Math.max(1, sql.split('\n').length), [sql]);

  const execute = async (overrideSql?: string) => {
    const query = (overrideSql ?? sql).trim();
    if (!query || running) return;
    setRunning(true);
    setError(null);
    setSort(null);
    setResultFilter('');

    const started = performance.now();
    try {
      const res = await host.runQuery(query, maxQueryRows);
      setResult(res);
      setExecutedSql(query);
      onResultChange?.(res);

      const entry: QueryHistoryEntry = {
        id: `q_${Date.now()}`,
        sql: query,
        executedAt: Date.now(),
        executionMs: res.executionMs,
        rowCount: res.rowCount
      };
      const next = [entry, ...history.filter((h) => h.sql !== query)].slice(0, 50);
      onHistoryChange(next);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setResult(null);
      onResultChange?.(null);

      const entry: QueryHistoryEntry = {
        id: `q_${Date.now()}`,
        sql: query,
        executedAt: Date.now(),
        executionMs: Math.round((performance.now() - started) * 100) / 100,
        rowCount: 0,
        error: message
      };
      const next = [entry, ...history.filter((h) => h.sql !== query)].slice(0, 50);
      onHistoryChange(next);
    } finally {
      setRunning(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void execute();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      onSqlChange(formatSqlBasic(sql));
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${sql.slice(0, start)}  ${sql.slice(end)}`;
      onSqlChange(next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  const handleExport = async (format: ExportFormat) => {
    if (!executedSql) return;
    await host.exportData({ source: 'query', sql: executedSql }, format);
  };

  const displayRows = useMemo(() => {
    if (!result) return [];
    const q = resultFilter.trim().toLowerCase();
    let indexed = result.rows.map((row, originalIndex) => ({ row, originalIndex }));

    if (q) {
      indexed = indexed.filter(({ row }) =>
        row.some((cell) => cellToPlainString(cell).toLowerCase().includes(q))
      );
    }

    if (sort) {
      const colIdx = result.columns.indexOf(sort.column);
      if (colIdx >= 0) {
        const factor = sort.direction === 'asc' ? 1 : -1;
        indexed = [...indexed].sort((a, b) => {
          const av = a.row[colIdx];
          const bv = b.row[colIdx];
          if (av === null && bv === null) return 0;
          if (av === null) return 1;
          if (bv === null) return -1;
          if (isNumericCell(av) && isNumericCell(bv)) {
            return compareNumericCells(av, bv) * factor;
          }
          return cellToPlainString(av).localeCompare(cellToPlainString(bv)) * factor;
        });
      }
    }
    return indexed;
  }, [result, resultFilter, sort]);

  const filteredHistory = useMemo(() => {
    const q = historyFilter.trim().toLowerCase();
    return history.filter((h) => !q || h.sql.toLowerCase().includes(q));
  }, [history, historyFilter]);

  const activeTable = selectedObject ?? schema.tables[0]?.name;
  const snippets = useMemo(() => {
    const items: { label: string; query: string }[] = [];
    if (activeTable) {
      items.push({
        label: `SELECT * FROM ${activeTable}`,
        query: `SELECT * FROM "${activeTable}"\nLIMIT 100;`
      });
      items.push({
        label: `COUNT ${activeTable}`,
        query: `SELECT COUNT(*) AS row_count FROM "${activeTable}";`
      });
      items.push({
        label: `PRAGMA table_info(${activeTable})`,
        query: `PRAGMA table_info("${activeTable}");`
      });
    }
    items.push({
      label: 'All tables',
      query: `SELECT type, name, tbl_name\nFROM sqlite_master\nWHERE name NOT LIKE 'sqlite_%'\nORDER BY type, name;`
    });
    if (schema.tables.length >= 2) {
      const fkTable = schema.tables.find((t) => t.foreignKeys.length > 0);
      if (fkTable) {
        const fk = fkTable.foreignKeys[0];
        items.push({
          label: `JOIN ${fkTable.name} → ${fk.toTable}`,
          query: `SELECT a.*, b.*\nFROM "${fkTable.name}" AS a\nJOIN "${fk.toTable}" AS b ON a."${fk.fromColumn}" = b."${fk.toColumn}"\nLIMIT 100;`
        });
      }
    }
    return items;
  }, [activeTable, schema.tables]);

  return (
    <div className="query-view">
      <div className="query-main">
        <div className="toolbar">
          <div className="toolbar-group">
            <button
              type="button"
              className="btn btn-primary"
              disabled={running || !sql.trim()}
              onClick={() => void execute()}
              title="Run query (Cmd/Ctrl + Enter)"
            >
              <IconPlay />
              <span>{running ? 'Running…' : 'Run'}</span>
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => onSqlChange(formatSqlBasic(sql))}
              title="Format SQL (Cmd/Ctrl + Shift + F)"
            >
              Format
            </button>
            {onRestoreSql && (
              <button
                type="button"
                className="btn"
                onClick={onRestoreSql}
                title="Bring back the SQL you wrote before it was replaced"
              >
                Restore my SQL
              </button>
            )}
            <span className="pill pill-readonly">READ-ONLY SQL</span>
            <span className="meta-text">⌘/Ctrl+Enter to execute</span>
          </div>
          <div className="toolbar-group">
            <button
              type="button"
              className={`btn ${showHistory ? 'btn-primary' : ''}`}
              onClick={() => setShowHistory((v) => !v)}
            >
              <IconHistory />
              <span>History ({history.length})</span>
            </button>
          </div>
        </div>

        <div className="editor-pane">
          <div className="editor-wrap">
            <div className="line-numbers" ref={lineNumsRef}>
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <textarea
              ref={textareaRef}
              className="sql-textarea"
              spellCheck={false}
              value={sql}
              onChange={(e) => onSqlChange(e.target.value)}
              onKeyDown={handleKeyDown}
              onScroll={(e) => {
                if (lineNumsRef.current) {
                  lineNumsRef.current.scrollTop = e.currentTarget.scrollTop;
                }
              }}
              placeholder="-- Write a read-only SELECT, WITH, EXPLAIN, or PRAGMA query..."
            />
          </div>
          <div className="snippet-strip">
            <span style={{ fontSize: 10.5, color: 'var(--fg-muted)', marginRight: 2 }}>
              Snippets:
            </span>
            {snippets.map((s) => (
              <button
                key={s.label}
                type="button"
                className="snippet-btn"
                onClick={() => {
                  onReplaceSql(s.query);
                  textareaRef.current?.focus();
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {error && <div className="banner banner-error">{error}</div>}

        {result && (
          <div className="toolbar" style={{ padding: '5px 12px' }}>
            <div className="toolbar-group">
              <span className="meta-text" style={{ color: 'var(--fg)', fontWeight: 500 }}>
                {formatNumber(displayRows.length)}
                {resultFilter ? ` / ${formatNumber(result.rowCount)}` : ''} rows
              </span>
              <span className="meta-text">· {result.columns.length} cols · {result.executionMs} ms</span>
              {result.truncated && (
                <span className="pill pill-pk">Capped at {formatNumber(maxQueryRows)}</span>
              )}
            </div>
            <div className="toolbar-group">
              <div className="search-input-wrap" style={{ width: 180 }}>
                <IconSearch />
                <input
                  type="text"
                  className="input"
                  style={{ height: 22 }}
                  placeholder="Filter results…"
                  value={resultFilter}
                  onChange={(e) => setResultFilter(e.target.value)}
                />
              </div>
              <ExportMenu onExport={handleExport} disabled={!executedSql} />
            </div>
          </div>
        )}

        <div className="grid-scroll">
          {!result && !error && !running && (
            <div className="empty-state">
              <h3>Ready to query</h3>
              <p>
                Write a read-only SQL statement above and press <strong>Cmd/Ctrl + Enter</strong>.
                Mutating statements (INSERT, UPDATE, DELETE, DROP, etc.) are blocked safely.
              </p>
            </div>
          )}
          {running && (
            <div className="empty-state">
              <div className="spinner" />
              <p>Executing query…</p>
            </div>
          )}
          {result && result.columns.length === 0 && (
            <div className="empty-state">
              <h3>Statement completed</h3>
              <p>No result columns returned ({result.executionMs} ms).</p>
            </div>
          )}
          {result && result.columns.length > 0 && (
            <table className="data-table">
              <thead>
                <tr>
                  <th className="row-num">#</th>
                  {result.columns.map((col, idx) => {
                    const isSorted = sort?.column === col;
                    return (
                      <th key={`${col}_${idx}`}>
                        <div
                          className="th-inner"
                          onClick={() =>
                            setSort((prev) => {
                              if (!prev || prev.column !== col) return { column: col, direction: 'asc' };
                              if (prev.direction === 'asc') return { column: col, direction: 'desc' };
                              return null;
                            })
                          }
                        >
                          <span className="th-name">{col}</span>
                          {isSorted &&
                            (sort.direction === 'asc' ? <IconSortUp /> : <IconSortDown />)}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {displayRows.map(({ row, originalIndex }, displayIdx) => (
                  <tr key={originalIndex}>
                    <td className="row-num">{displayIdx + 1}</td>
                    {row.map((cell, cIdx) => {
                      const key = `query:${originalIndex}:${cIdx}`;
                      return (
                        <td
                          key={cIdx}
                          className={`${isNumericCell(cell) ? 'cell-num' : ''} ${
                            selectedCellKey === key ? 'cell-selected' : ''
                          }`}
                          onClick={() =>
                            onInspectCell({
                              sql: executedSql,
                              column: result.columns[cIdx],
                              columnIndex: cIdx,
                              rowIndex: originalIndex,
                              preview: cell
                            })
                          }
                        >
                          {renderCell(cell)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {showHistory && (
        <aside className="query-history">
          <div className="inspector-header">
            <strong style={{ fontSize: 12 }}>History</strong>
            {history.length > 0 && (
              <button
                type="button"
                className="btn btn-icon btn-sm btn-ghost"
                title="Clear history"
                onClick={() => onHistoryChange([])}
              >
                <IconTrash />
              </button>
            )}
          </div>
          <div style={{ padding: '6px 6px 2px 6px' }}>
            <div className="search-input-wrap">
              <IconSearch />
              <input
                type="text"
                className="input"
                style={{ height: 24 }}
                placeholder="Search history..."
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value)}
              />
            </div>
          </div>
          <div className="history-list">
            {filteredHistory.length === 0 ? (
              <div style={{ padding: 14, fontSize: 11.5, color: 'var(--fg-muted)', textAlign: 'center' }}>
                No queries yet.
              </div>
            ) : (
              filteredHistory.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="history-item"
                  onClick={() => onReplaceSql(item.sql)}
                  onDoubleClick={() => {
                    onReplaceSql(item.sql);
                    void execute(item.sql);
                  }}
                  title="Click to load, double-click to run"
                >
                  <div className="history-sql">{item.sql}</div>
                  <div className="history-meta">
                    <span style={item.error ? { color: 'var(--error-fg)' } : undefined}>
                      {item.error ? 'Error' : `${item.rowCount} rows · ${item.executionMs}ms`}
                    </span>
                    <span>{formatRelativeTime(item.executedAt)}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>
      )}
    </div>
  );
};
