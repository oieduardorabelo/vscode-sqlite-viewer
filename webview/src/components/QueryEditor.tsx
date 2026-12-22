import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CellValue,
  ExportFormat,
  QueryHistoryEntry,
  QueryResponse,
  SchemaSnapshot,
  SortSpec
} from '@shared/db/types';
import {
  AUTO_RERUN_MAX_MS,
  cellToPlainString,
  compareNumericCells,
  formatCount,
  formatNumber,
  formatRelativeTime,
  formatSqlBasic,
  isNumericCell
} from '../utils/format';
import { escapeIdent } from '@shared/db/sqlUtils';
import type { QueryPlan } from '@shared/db/queryPlan';
import { moveInGrid, type GridCell } from '../utils/gridKeys';
import { host } from '../vscode';
import { renderCell } from './DataGrid';
import { ExportMenu } from './ExportMenu';
import { PlanView } from './PlanView';
import { SqlInput } from './SqlInput';
import {
  IconHistory,
  IconPlay,
  IconSearch,
  IconSortDown,
  IconSortUp,
  IconTrash
} from './Icons';

interface QueryEditorProps {
  reloadToken: number;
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

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;
const cellId = (row: number, col: number) => `result-${row}-${col}`;

type QueryView =
  | { kind: 'empty' }
  | { kind: 'running' }
  | { kind: 'error'; message: string }
  | { kind: 'rows'; result: QueryResponse; sql: string }
  | { kind: 'plan'; plan: QueryPlan; sql: string };

const VIEW_STATUS: Record<Exclude<QueryView['kind'], 'rows'>, string> = {
  empty: '',
  running: 'Query is running',
  error: '',
  plan: 'Query plan is ready'
};

export const QueryEditor: React.FC<QueryEditorProps> = ({
  reloadToken,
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
  const [view, setView] = useState<QueryView>({ kind: 'empty' });
  const running = view.kind === 'running';
  const result = view.kind === 'rows' ? view.result : null;
  const executedSql = view.kind === 'rows' ? view.sql : '';
  const [showHistory, setShowHistory] = useState(true);
  const [historyFilter, setHistoryFilter] = useState('');
  const [resultFilter, setResultFilter] = useState('');
  const [sort, setSort] = useState<SortSpec | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Each action gets a number, so an old answer can not replace a newer one
  const actionRef = useRef(0);
  const historyRef = useRef(history);
  historyRef.current = history;

  const show = (next: QueryView) => {
    setView(next);
    if (next.kind !== 'running') onResultChange?.(next.kind === 'rows' ? next.result : null);
  };

  const execute = async (overrideSql?: string) => {
    const query = (overrideSql ?? sql).trim();
    if (!query || running) return;
    const action = ++actionRef.current;
    const showIfCurrent = (next: QueryView) => action === actionRef.current && show(next);
    show({ kind: 'running' });
    setSort(null);
    setResultFilter('');

    const started = performance.now();
    const addToHistory = (outcome: Pick<QueryHistoryEntry, 'executionMs' | 'rowCount' | 'error'>) => {
      const entry = { id: `q_${Date.now()}`, sql: query, executedAt: Date.now(), ...outcome };
      onHistoryChange([entry, ...historyRef.current.filter((h) => h.sql !== query)].slice(0, 50));
    };
    try {
      const next = await host.runQuery(query, maxQueryRows);
      showIfCurrent({ kind: 'rows', result: next, sql: query });
      addToHistory({ executionMs: next.executionMs, rowCount: next.rowCount });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      showIfCurrent({ kind: 'error', message });
      const executionMs = Math.round((performance.now() - started) * 100) / 100;
      addToHistory({ executionMs, rowCount: 0, error: message });
    }
  };

  const explain = (query: string) =>
    host.getQueryPlan(query).then(
      (plan): QueryView => ({ kind: 'plan', plan, sql: query }),
      (err: Error): QueryView => ({ kind: 'error', message: err.message })
    );

  // The rows are from the old file now, and the inspector would read other rows from the new one
  const shownTokenRef = useRef(reloadToken);
  useEffect(() => {
    if (shownTokenRef.current === reloadToken) return;
    shownTokenRef.current = reloadToken;
    const action = ++actionRef.current;
    const showIfCurrent = (next: QueryView) => action === actionRef.current && show(next);
    if (view.kind === 'plan') void explain(view.sql).then(showIfCurrent);
    if (view.kind !== 'rows') return;
    if (view.result.executionMs > AUTO_RERUN_MAX_MS) {
      show({
        kind: 'error',
        message: 'The file changed, and this query is slow. Run it again to see new rows.'
      });
      return;
    }
    host.runQuery(view.sql, maxQueryRows).then(
      (next) => showIfCurrent({ kind: 'rows', result: next, sql: view.sql }),
      (err: Error) => showIfCurrent({ kind: 'error', message: err.message })
    );
  }, [reloadToken]);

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
  const inspect = (row: number, col: number) => {
    if (!result) return;
    const { originalIndex, row: values } = displayRows[row];
    onInspectCell({
      sql: executedSql,
      column: result.columns[col],
      columnIndex: col,
      rowIndex: originalIndex,
      preview: values[col]
    });
    requestAnimationFrame(() =>
      document.getElementById(cellId(row, col))?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    );
  };

  const getActiveCell = (): GridCell | null => {
    const [source, index, col] = selectedCellKey?.split(':') ?? [];
    if (!result || source !== 'query') return null;
    const row = displayRows.findIndex((r) => r.originalIndex === Number(index));
    return row < 0 ? null : { row, col: Number(col) };
  };
  const activeCell = getActiveCell();

  const handleGridKeyDown = (e: React.KeyboardEvent) => {
    if (!result || e.target !== e.currentTarget) return;
    const size = { rows: displayRows.length, cols: result.columns.length };
    const next = moveInGrid(e, activeCell, size);
    if (!next) return;
    e.preventDefault();
    inspect(next.row, next.col);
  };

  const snippets = useMemo(() => {
    const items: { label: string; query: string }[] = [];
    if (activeTable) {
      items.push({
        label: `SELECT * FROM ${activeTable}`,
        query: `SELECT * FROM ${escapeIdent(activeTable)}\nLIMIT 100;`
      });
      items.push({
        label: `COUNT ${activeTable}`,
        query: `SELECT COUNT(*) AS row_count FROM ${escapeIdent(activeTable)};`
      });
      items.push({
        label: `PRAGMA table_info(${activeTable})`,
        query: `PRAGMA table_info(${escapeIdent(activeTable)});`
      });
    }
    items.push({
      label: 'All tables',
      query: `SELECT type, name, tbl_name\nFROM sqlite_master\nWHERE name NOT LIKE 'sqlite_%'\nORDER BY type, name;`
    });
    if (schema.tables.length >= 2) {
      const fkTable = schema.tables.find((t) => t.foreignKeys.some((fk) => fk.targetExists));
      const fk = fkTable?.foreignKeys.find((f) => f.targetExists);
      if (fkTable && fk) {
        const on = fkTable.foreignKeys
          .filter((f) => f.id === fk.id)
          .map((f) => `a.${escapeIdent(f.fromColumn)} = b.${escapeIdent(f.toColumn)}`);
        items.push({
          label: `JOIN ${fkTable.name} → ${fk.toTable}`,
          query: `SELECT a.*, b.*\nFROM ${escapeIdent(fkTable.name)} AS a\nJOIN ${escapeIdent(fk.toTable)} AS b ON ${on.join(' AND ')}\nLIMIT 100;`
        });
      }
    }
    return items;
  }, [activeTable, schema.tables]);

  return (
    <div className="query-view">
      <div className="query-main">
        {/* Screen readers only announce a change of an element that was there before */}
        <div className="sr-only" role="status">
          {view.kind === 'rows'
            ? formatCount(displayRows.length, 'row')
            : VIEW_STATUS[view.kind]}
        </div>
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
              disabled={running || !sql.trim()}
              onClick={() => {
                const action = ++actionRef.current;
                show({ kind: 'running' });
                void explain(sql.trim()).then((next) => action === actionRef.current && show(next));
              }}
              title="Show how SQLite runs this query, and which tables it reads completely"
            >
              Explain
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
            <span className="meta-text">⌘/Ctrl+Enter to run · Ctrl+Space for suggestions</span>
          </div>
          <div className="toolbar-group">
            <button
              type="button"
              className={`btn ${showHistory ? 'btn-primary' : ''}`}
              aria-expanded={showHistory}
              onClick={() => setShowHistory((v) => !v)}
            >
              <IconHistory />
              <span>History ({history.length})</span>
            </button>
          </div>
        </div>

        <div className="editor-pane">
          <SqlInput
            schema={schema}
            sql={sql}
            onSqlChange={onSqlChange}
            onRun={() => void execute()}
            textareaRef={textareaRef}
          />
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

        {view.kind === 'error' && (
          <div className="banner banner-error" role="alert">
            {view.message}
          </div>
        )}

        {result && (
          <div className="toolbar" style={{ padding: '5px 12px' }}>
            <div className="toolbar-group">
              <span className="meta-text" style={{ color: 'var(--fg)', fontWeight: 500 }}>
                {resultFilter && `${formatNumber(displayRows.length)} / `}
                {formatCount(result.rowCount, 'row')}
              </span>
              <span className="meta-text">· {formatCount(result.columns.length, 'col')} · {result.executionMs} ms</span>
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
                  aria-label="Filter results"
                  value={resultFilter}
                  onChange={(e) => setResultFilter(e.target.value)}
                />
              </div>
              <ExportMenu onExport={handleExport} disabled={!executedSql} />
            </div>
          </div>
        )}

        <div
          className="grid-scroll"
          tabIndex={0}
          role={result ? 'grid' : undefined}
          aria-label={result ? 'Query result' : undefined}
          aria-readonly={result ? 'true' : undefined}
          aria-rowcount={result ? displayRows.length + 1 : undefined}
          aria-activedescendant={activeCell ? cellId(activeCell.row, activeCell.col) : undefined}
          onKeyDown={handleGridKeyDown}
        >
          {view.kind === 'plan' && <PlanView plan={view.plan} />}
          {view.kind === 'empty' && (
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
            <table className="data-table" role="presentation">
              <thead role="rowgroup">
                <tr role="row" aria-rowindex={1}>
                  <th className="row-num" role="presentation">#</th>
                  {result.columns.map((col, idx) => {
                    const isSorted = sort?.column === col;
                    return (
                      <th
                        key={`${col}_${idx}`}
                        role="columnheader"
                        aria-sort={isSorted ? ARIA_SORT[sort.direction] : 'none'}
                      >
                        <button
                          type="button"
                          className="th-inner"
                          title={`Sort by ${col}`}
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
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody role="rowgroup">
                {displayRows.map(({ row, originalIndex }, displayIdx) => (
                  <tr key={originalIndex} role="row" aria-rowindex={displayIdx + 2}>
                    <td className="row-num" role="presentation">{displayIdx + 1}</td>
                    {row.map((cell, cIdx) => {
                      const key = `query:${originalIndex}:${cIdx}`;
                      return (
                        <td
                          key={cIdx}
                          id={cellId(displayIdx, cIdx)}
                          role="gridcell"
                          aria-selected={selectedCellKey === key}
                          className={`${isNumericCell(cell) ? 'cell-num' : ''} ${
                            selectedCellKey === key ? 'cell-selected' : ''
                          }`}
                          onClick={() => inspect(displayIdx, cIdx)}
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
        <aside className="query-history" aria-label="Query history">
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
                aria-label="Search history"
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
                      {item.error ? 'Error' : `${formatCount(item.rowCount, 'row')} · ${item.executionMs}ms`}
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
