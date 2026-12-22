import React, { useEffect, useRef, useState } from 'react';
import {
  describeForeignKeyJump,
  getForeignKeyJump,
  type ForeignKeyJump
} from '@shared/db/foreignKeys';
import { buildSelectSql } from '@shared/db/sqlUtils';
import type {
  CellValue,
  ExportFormat,
  FilterOperator,
  FilterRule,
  RowsResponse,
  SortSpec,
  TableInfo
} from '@shared/db/types';
import { isBigIntCell, isBlobCell, isTruncatedTextCell } from '@shared/db/types';
import {
  cellToPlainString,
  formatBytes,
  formatCount,
  formatNumber,
  isNumericCell,
  looksLikeJson,
  shortType
} from '../utils/format';
import { moveInGrid } from '../utils/gridKeys';
import { copyCell, copyRow, type GridRow } from '../utils/copyRow';
import { host } from '../vscode';
import { ExportMenu } from './ExportMenu';
import {
  IconChevronLeft,
  IconChevronRight,
  IconCode,
  IconCopy,
  IconFilter,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSortDown,
  IconSortUp,
  IconX
} from './Icons';

interface DataGridProps {
  tableInfo: TableInfo;
  defaultPageSize: number;
  reloadToken: number;
  fkJump: (ForeignKeyJump & { token: number }) | null;
  onSelectObject: (name: string) => void;
  onJumpToForeignKey: (jump: ForeignKeyJump, row: GridRow) => Promise<void>;
  onOpenInSql: (sql: string) => void;
  onCloseInspector: () => void;
  onInspectCell: (selection: {
    column: string;
    preview: CellValue;
    fkJump: ForeignKeyJump | null;
    row: GridRow;
  }) => void;
  selectedCell: { table: string; column: string; rowOffset: number } | null;
}

const FILTER_OPS: { value: FilterOperator; label: string; needsValue: boolean }[] = [
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'equals', label: '=', needsValue: true },
  { value: 'not_equals', label: '≠', needsValue: true },
  { value: 'gt', label: '>', needsValue: true },
  { value: 'gte', label: '≥', needsValue: true },
  { value: 'lt', label: '<', needsValue: true },
  { value: 'lte', label: '≤', needsValue: true },
  { value: 'is_null', label: 'IS NULL', needsValue: false },
  { value: 'is_not_null', label: 'NOT NULL', needsValue: false }
];

interface RowsQuery {
  sort: SortSpec | null;
  search: string;
  filters: FilterRule[];
}

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const;
const cellId = (row: number, col: number) => `cell-${row}-${col}`;
const RESIZE_KEYS: Record<string, number> = { ArrowLeft: -20, ArrowRight: 20 };
const PAGE_KEYS: Record<string, number> = { PageUp: -1, PageDown: 1 };

const PAGE_SIZES = [25, 50, 100, 250, 500];

export const DataGrid: React.FC<DataGridProps> = ({
  tableInfo,
  defaultPageSize,
  reloadToken,
  fkJump,
  onSelectObject,
  onJumpToForeignKey,
  onOpenInSql,
  onCloseInspector,
  onInspectCell,
  selectedCell
}) => {
  const [subTab, setSubTab] = useState<'rows' | 'schema'>('rows');
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [sort, setSort] = useState<SortSpec | null>(null);
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<FilterRule[]>([]);
  const [showFilterBar, setShowFilterBar] = useState(false);

  const [newFilterCol, setNewFilterCol] = useState('');
  const [newFilterOp, setNewFilterOp] = useState<FilterOperator>('contains');
  const [newFilterVal, setNewFilterVal] = useState('');

  const [loaded, setLoaded] = useState<{ rows: RowsResponse; query: RowsQuery } | null>(null);
  // Never show or copy rows of the previous table while the new one loads
  const current = loaded?.rows.table === tableInfo.name ? loaded : null;
  const data = current?.rows ?? null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const [refreshTick, setRefreshTick] = useState(0);

  const resizeRef = useRef<{ col: string; startX: number; startW: number } | null>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);

  // Reset per-table state when switching tables (or apply incoming FK jump filter)
  useEffect(() => {
    setSubTab('rows');
    setPage(1);
    setPageInput('1');
    setSort(null);
    setSearchDraft('');
    setSearch('');
    setColWidths({});
    setNewFilterCol(tableInfo.columns[0]?.name ?? '');
    setError(null);
    if (fkJump) {
      setFilters(
        fkJump.match.map((m) => ({
          id: `fk_${fkJump.token}_${m.column}`,
          column: m.column,
          op: 'equals',
          value: m.value
        }))
      );
      setShowFilterBar(true);
    } else {
      setFilters([]);
    }
  }, [tableInfo.name, fkJump?.token]);

  // Row offsets point to other rows after these change, so drop the selection
  useEffect(() => {
    onCloseInspector();
  }, [sort, search, filters, reloadToken, refreshTick, onCloseInspector]);

  // Debounce quick search
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchDraft);
      setPage(1);
      setPageInput('1');
    }, 260);
    return () => clearTimeout(t);
  }, [searchDraft]);

  // Fetch rows
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    host
      .getRows({
        table: tableInfo.name,
        page,
        pageSize,
        sort,
        search,
        filters
      })
      .then((res) => {
        if (!cancelled) {
          setLoaded({ rows: res, query: { sort, search, filters } });
          setPageInput(String(res.page));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tableInfo.name, page, pageSize, sort, search, filters, reloadToken, refreshTick]);

  const resizeColumn = (col: string, width: number) =>
    setColWidths((prev) => ({ ...prev, [col]: Math.max(70, Math.min(640, width)) }));

  // Column drag resizing
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizeRef.current) return;
      const delta = e.clientX - resizeRef.current.startX;
      resizeColumn(resizeRef.current.col, resizeRef.current.startW + delta);
    };
    const onUp = () => {
      resizeRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const totalPages = Math.max(1, Math.ceil((data?.filteredRows ?? 0) / pageSize));

  const cycleSort = (col: string) => {
    setPage(1);
    setSort((prev) => {
      if (!prev || prev.column !== col) return { column: col, direction: 'asc' };
      if (prev.direction === 'asc') return { column: col, direction: 'desc' };
      return null;
    });
  };

  const addFilter = () => {
    const col = newFilterCol || tableInfo.columns[0]?.name;
    if (!col) return;
    const opMeta = FILTER_OPS.find((o) => o.value === newFilterOp);
    if (opMeta?.needsValue && newFilterVal === '' && newFilterOp === 'contains') return;
    setFilters((prev) => [
      ...prev,
      { id: `f_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, column: col, op: newFilterOp, value: newFilterVal }
    ]);
    setNewFilterVal('');
    setPage(1);
  };

  const removeFilter = (id: string) => {
    setFilters((prev) => prev.filter((f) => f.id !== id));
    setPage(1);
  };

  const handleExport = async (format: ExportFormat) => {
    await host.exportData({ source: 'table', table: tableInfo.name, sort, search, filters }, format);
  };

  const columnMetaMap = new Map(tableInfo.columns.map((c) => [c.name, c]));
  const opNeedsValue = FILTER_OPS.find((o) => o.value === newFilterOp)?.needsValue ?? true;

  const showError = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const getActiveCell = () => {
    if (!data || selectedCell?.table !== tableInfo.name) return null;
    const rowIndex = selectedCell.rowOffset - (data.page - 1) * data.pageSize;
    const colIndex = data.columns.indexOf(selectedCell.column);
    return data.rows[rowIndex] && colIndex >= 0 ? { rowIndex, colIndex } : null;
  };
  const activeCell = getActiveCell();

  // Use the query that loaded these rows, a newer one can still be in flight
  const getGridRow = ({ rows, query }: NonNullable<typeof loaded>, rowIndex: number): GridRow => ({
    columns: rows.columns,
    values: rows.rows[rowIndex],
    request: {
      source: 'table',
      table: tableInfo.name,
      rowOffset: (rows.page - 1) * rows.pageSize + rowIndex,
      ...query
    }
  });

  const selectCell = (rowIndex: number, colIndex: number) => {
    if (!current) return;
    const row = getGridRow(current, rowIndex);
    const column = row.columns[colIndex];
    onInspectCell({
      column,
      preview: row.values[colIndex],
      fkJump: getForeignKeyJump(tableInfo.foreignKeys, row.columns, row.values, column),
      row
    });
    requestAnimationFrame(() => {
      document
        .getElementById(cellId(rowIndex, colIndex))
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  };

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!current || !data || data.rows.length === 0) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      const hasTextSelection = Boolean(window.getSelection()?.toString());
      if (!activeCell || (hasTextSelection && !e.shiftKey)) return;
      e.preventDefault();
      // VS Code forwards webview keys, and Cmd/Ctrl+Shift+C opens an external terminal there
      e.stopPropagation();
      const row = getGridRow(current, activeCell.rowIndex);
      const copying = e.shiftKey ? copyRow(row, 'json') : copyCell(row, activeCell.colIndex);
      copying.catch(showError);
      return;
    }

    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' && activeCell) {
      const row = getGridRow(current, activeCell.rowIndex);
      const column = row.columns[activeCell.colIndex];
      const jump = getForeignKeyJump(tableInfo.foreignKeys, row.columns, row.values, column);
      if (jump) onJumpToForeignKey(jump, row).catch(showError);
      return;
    }
    const pageStep = PAGE_KEYS[e.key];
    if (pageStep) {
      e.preventDefault();
      setPage((p) => Math.max(1, Math.min(totalPages, p + pageStep)));
      return;
    }
    const next = moveInGrid(
      e,
      activeCell && { row: activeCell.rowIndex, col: activeCell.colIndex },
      { rows: data.rows.length, cols: data.columns.length }
    );
    if (!next) return;
    e.preventDefault();
    selectCell(next.row, next.col);
  };

  const commitPageInput = () => {
    const parsed = parseInt(pageInput, 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(1, Math.min(totalPages, parsed));
      setPage(clamped);
      setPageInput(String(clamped));
    } else {
      setPageInput(String(page));
    }
  };

  return (
    <div className="center-pane">
      <div className="table-heading">
        <h2>{tableInfo.name}</h2>
        <span className="pill pill-muted">{tableInfo.type}</span>
        {tableInfo.withoutRowId && <span className="pill pill-muted">WITHOUT ROWID</span>}
        {tableInfo.isVirtual && <span className="pill pill-muted">VIRTUAL</span>}
        {data && (
          <span className="meta-text">
            {data.filteredRows !== data.totalRows
              ? `${formatNumber(data.filteredRows)} / ${formatCount(data.totalRows, 'row')}`
              : formatCount(data.totalRows, 'row')}{' '}
            · {formatCount(tableInfo.columns.length, 'col')} · {data.executionMs} ms
          </span>
        )}
      </div>

      <div className="subtabs">
        <button
          type="button"
          className={`subtab ${subTab === 'rows' ? 'active' : ''}`}
          aria-pressed={subTab === 'rows'}
          onClick={() => setSubTab('rows')}
        >
          Browse Data
        </button>
        <button
          type="button"
          className={`subtab ${subTab === 'schema' ? 'active' : ''}`}
          aria-pressed={subTab === 'schema'}
          onClick={() => setSubTab('schema')}
        >
          Schema &amp; DDL
        </button>
      </div>

      {subTab === 'rows' ? (
        <>
          <div className="toolbar">
            <div className="toolbar-group" style={{ flex: 1 }}>
              <div className="search-input-wrap" style={{ width: 240, maxWidth: '100%' }}>
                <IconSearch />
                <input
                  type="text"
                  className="input"
                  placeholder="Quick search all columns..."
                  aria-label="Search all columns"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                />
              </div>
              <button
                type="button"
                className={`btn ${showFilterBar || filters.length > 0 ? 'btn-primary' : ''}`}
                aria-expanded={showFilterBar}
                onClick={() => setShowFilterBar((v) => !v)}
              >
                <IconFilter />
                <span>Filter{filters.length > 0 ? ` (${filters.length})` : ''}</span>
              </button>
              {sort && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setSort(null)}
                  title="Clear sort"
                >
                  Sort: {sort.column} {sort.direction.toUpperCase()} <IconX size={11} />
                </button>
              )}
            </div>

            <div className="toolbar-group">
              <button
                type="button"
                className="btn btn-icon"
                onClick={() => setRefreshTick((t) => t + 1)}
                title="Refresh rows"
              >
                <IconRefresh />
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  onOpenInSql(
                    buildSelectSql(
                      tableInfo.name,
                      tableInfo.columns.map((c) => c.name),
                      { search, filters, sort }
                    )
                  )
                }
                title="Open this table with its current search, filters and sort in the SQL editor"
              >
                <IconCode />
                <span>Open in SQL</span>
              </button>
              <ExportMenu onExport={handleExport} disabled={loading || !data} />
            </div>
          </div>

          {(showFilterBar || filters.length > 0) && (
            <div className="filter-bar">
              {showFilterBar && (
                <div className="filter-row">
                  <select
                    className="select"
                    aria-label="Filter column"
                    value={newFilterCol}
                    onChange={(e) => setNewFilterCol(e.target.value)}
                  >
                    {tableInfo.columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="select"
                    aria-label="Filter operator"
                    value={newFilterOp}
                    onChange={(e) => setNewFilterOp(e.target.value as FilterOperator)}
                  >
                    {FILTER_OPS.map((op) => (
                      <option key={op.value} value={op.value}>
                        {op.label}
                      </option>
                    ))}
                  </select>
                  {opNeedsValue && (
                    <input
                      type="text"
                      className="input"
                      style={{ width: 180 }}
                      placeholder="Value..."
                      aria-label="Filter value"
                      value={newFilterVal}
                      onChange={(e) => setNewFilterVal(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') addFilter();
                      }}
                    />
                  )}
                  <button type="button" className="btn btn-primary" onClick={addFilter}>
                    <IconPlus /> Add
                  </button>
                  {filters.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setFilters([]);
                        setPage(1);
                      }}
                    >
                      Clear all
                    </button>
                  )}
                </div>
              )}
              {filters.length > 0 && (
                <div className="filter-row">
                  {filters.map((f) => {
                    const opLabel = FILTER_OPS.find((o) => o.value === f.op)?.label ?? f.op;
                    const needsVal = FILTER_OPS.find((o) => o.value === f.op)?.needsValue ?? true;
                    return (
                      <span key={f.id} className="filter-chip">
                        <strong>{f.column}</strong> {opLabel}
                        {needsVal && (
                          <span className="filter-chip-value" title={f.value.slice(0, 500)}>
                            “{f.value}”
                          </span>
                        )}
                        <button type="button" onClick={() => removeFilter(f.id)} aria-label={`Remove filter on ${f.column}`}>
                          <IconX size={11} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}

          <div
            className="grid-scroll"
            ref={gridScrollRef}
            tabIndex={0}
            role="grid"
            aria-label={`Rows of ${tableInfo.name}`}
            aria-readonly="true"
            aria-rowcount={data ? data.filteredRows + 1 : undefined}
            aria-colcount={data?.columns.length}
            aria-activedescendant={
              activeCell ? cellId(activeCell.rowIndex, activeCell.colIndex) : undefined
            }
            onKeyDown={handleGridKeyDown}
          >
            {loading && !data ? (
              <div className="empty-state">
                <div className="spinner" />
                <p>Loading rows from {tableInfo.name}…</p>
              </div>
            ) : data && data.rows.length === 0 ? (
              <div className="empty-state">
                <h3>No matching rows</h3>
                <p>
                  {search || filters.length > 0
                    ? 'Try adjusting or clearing your search and filters.'
                    : `Table "${tableInfo.name}" is empty.`}
                </p>
              </div>
            ) : data ? (
              <table className="data-table" role="presentation">
                <thead role="rowgroup">
                  <tr role="row" aria-rowindex={1}>
                    <th className="row-num" role="presentation">#</th>
                    {data.columns.map((col, idx) => {
                      const meta = columnMetaMap.get(col);
                      const isSorted = sort?.column === col;
                      const width = colWidths[col];
                      return (
                        <th
                          key={col}
                          role="columnheader"
                          aria-sort={isSorted ? ARIA_SORT[sort.direction] : 'none'}
                          style={width ? { width, minWidth: width, maxWidth: width } : undefined}
                        >
                          <button
                            type="button"
                            className="th-inner"
                            title={`Sort by ${col}`}
                            onClick={() => cycleSort(col)}
                            onKeyDown={(e) => {
                              const step = e.shiftKey ? RESIZE_KEYS[e.key] : undefined;
                              if (!step) return;
                              e.preventDefault();
                              const th = e.currentTarget.parentElement as HTMLElement;
                              resizeColumn(col, (width ?? th.getBoundingClientRect().width) + step);
                            }}
                          >
                            <div className="th-title">
                              <span className="th-name">{col}</span>
                              {meta && meta.pk > 0 && <span className="pill pill-pk">PK</span>}
                              {meta?.isForeignKey && <span className="pill pill-fk">FK</span>}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <span className="th-type">
                                {shortType(data.columnTypes[idx] ?? '')}
                              </span>
                              {isSorted &&
                                (sort.direction === 'asc' ? <IconSortUp /> : <IconSortDown />)}
                            </div>
                          </button>
                          <div
                            className="col-resizer"
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              const th = (e.currentTarget.parentElement as HTMLElement);
                              resizeRef.current = {
                                col,
                                startX: e.clientX,
                                startW: width ?? th.getBoundingClientRect().width
                              };
                            }}
                          />
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {data.rows.map((row, rIdx) => {
                    const rowOffset = (data.page - 1) * data.pageSize + rIdx;
                    return (
                      <tr key={rowOffset} role="row" aria-rowindex={rowOffset + 2}>
                        <td className="row-num" role="presentation">{rowOffset + 1}</td>
                        {row.map((cell, cIdx) => {
                          const col = data.columns[cIdx];
                          const isSelected =
                            activeCell?.rowIndex === rIdx && activeCell.colIndex === cIdx;
                          const w = colWidths[col];
                          const jump = getForeignKeyJump(tableInfo.foreignKeys, data.columns, row, col);
                          return (
                            <td
                              key={cIdx}
                              id={cellId(rIdx, cIdx)}
                              role="gridcell"
                              aria-colindex={cIdx + 1}
                              aria-selected={isSelected}
                              className={`${isNumericCell(cell) ? 'cell-num' : ''} ${
                                isSelected ? 'cell-selected' : ''
                              }`}
                              style={w ? { maxWidth: w } : undefined}
                              onClick={() => {
                                gridScrollRef.current?.focus({ preventScroll: true });
                                selectCell(rIdx, cIdx);
                              }}
                            >
                              {jump ? (
                                <span className="cell-content-wrap">
                                  <span className="cell-value-span">{renderCell(cell)}</span>
                                  <button
                                    type="button"
                                    className="fk-jump-btn"
                                    // Enter on the cell does the same, without a Tab stop for each row
                                    tabIndex={-1}
                                    title={`Jump to ${describeForeignKeyJump(jump)}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!current) return;
                                      onJumpToForeignKey(jump, getGridRow(current, rIdx)).catch(showError);
                                    }}
                                  >
                                    →
                                  </button>
                                </span>
                              ) : (
                                renderCell(cell)
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
          </div>

          <div className="pagination">
            <div className="pagination-group">
              <span className="meta-text" role="status">
                {data && data.filteredRows > 0
                  ? `Showing ${(data.page - 1) * data.pageSize + 1}–${Math.min(
                      data.page * data.pageSize,
                      data.filteredRows
                    )} of ${formatNumber(data.filteredRows)}`
                  : '0 rows'}
              </span>
              {loading && <div className="spinner" style={{ width: 12, height: 12 }} />}
            </div>

            <div className="pagination-group">
              <button
                type="button"
                className="btn btn-icon btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                title="Previous page"
              >
                <IconChevronLeft />
              </button>
              <input
                type="text"
                className="input page-input"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={commitPageInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitPageInput();
                }}
                aria-label="Page number"
              />
              <span className="meta-text">/ {formatNumber(totalPages)}</span>
              <button
                type="button"
                className="btn btn-icon btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                title="Next page"
              >
                <IconChevronRight />
              </button>

              <select
                className="select"
                style={{ height: 22, fontSize: 11, marginLeft: 6 }}
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Rows per page"
              >
                {PAGE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s} / page
                  </option>
                ))}
              </select>
            </div>
          </div>
        </>
      ) : (
        <div className="schema-view">
          <div className="card">
            <div className="card-header">
              <span>Columns ({tableInfo.columns.length})</span>
            </div>
            <table className="simple-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Constraints</th>
                  <th>Default</th>
                </tr>
              </thead>
              <tbody>
                {tableInfo.columns.map((c) => (
                  <tr key={c.name}>
                    <td style={{ color: 'var(--fg-muted)' }}>{c.cid}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 500 }}>{c.name}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--num-color)' }}>
                      {c.type || 'ANY'}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 4 }}>
                        {c.pk > 0 && <span className="pill pill-pk">PK {c.pk > 1 ? c.pk : ''}</span>}
                        {c.isForeignKey && <span className="pill pill-fk">FK</span>}
                        {c.notNull && <span className="pill pill-muted">NOT NULL</span>}
                      </div>
                    </td>
                    <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--fg-muted)' }}>
                      {c.defaultValue ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {tableInfo.foreignKeys.length > 0 && (
            <div className="card">
              <div className="card-header">
                <span>Foreign Keys ({tableInfo.foreignKeys.length})</span>
              </div>
              <table className="simple-table">
                <thead>
                  <tr>
                    <th>Column</th>
                    <th>References</th>
                    <th>On Update</th>
                    <th>On Delete</th>
                  </tr>
                </thead>
                <tbody>
                  {tableInfo.foreignKeys.map((fk, idx) => (
                    <tr key={`${fk.id}_${fk.seq}_${idx}`}>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{fk.fromColumn}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onSelectObject(fk.toTable)}
                        >
                          {fk.toTable}
                        </button>
                        .{fk.toColumn}
                      </td>
                      <td style={{ color: 'var(--fg-muted)' }}>{fk.onUpdate}</td>
                      <td style={{ color: 'var(--fg-muted)' }}>{fk.onDelete}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tableInfo.indexes.length > 0 && (
            <div className="card">
              <div className="card-header">
                <span>Indexes ({tableInfo.indexes.length})</span>
              </div>
              <table className="simple-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Columns</th>
                    <th>Unique</th>
                  </tr>
                </thead>
                <tbody>
                  {tableInfo.indexes.map((idx) => (
                    <tr key={idx.name}>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{idx.name}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>
                        {idx.columns.join(', ') || 'expression'}
                      </td>
                      <td>{idx.unique ? <span className="pill pill-unique">UNIQUE</span> : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <span>CREATE DDL</span>
              {tableInfo.sql && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => host.copyText(tableInfo.sql!, 'DDL SQL')}
                >
                  <IconCopy /> Copy
                </button>
              )}
            </div>
            <pre className="code-block">{tableInfo.sql ?? '-- No DDL available --'}</pre>
          </div>
        </div>
      )}
    </div>
  );
};

export function renderCell(cell: CellValue): React.ReactNode {
  if (cell === null) {
    return <span className="cell-null">NULL</span>;
  }
  if (typeof cell === 'number' || isBigIntCell(cell)) {
    return cellToPlainString(cell);
  }
  if (isBlobCell(cell)) {
    return (
      <span className="cell-blob">
        {cell.mime?.startsWith('image/') ? 'IMG' : 'BLOB'} {formatBytes(cell.byteLength)}
      </span>
    );
  }
  if (isTruncatedTextCell(cell)) {
    return (
      <>
        <span>{cell.preview.slice(0, 140)}</span>
        <span className="cell-trunc-tag">… ({formatNumber(cell.totalLength)} chars)</span>
      </>
    );
  }
  if (looksLikeJson(cell)) {
    return (
      <>
        <span className="cell-json-tag">JSON</span>
        <span>{cell.slice(0, 160)}</span>
      </>
    );
  }
  return cell;
}
