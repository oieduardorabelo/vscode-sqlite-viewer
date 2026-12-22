import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ForeignKeyJump } from '@shared/db/foreignKeys';
import type {
  ErLayout,
  QueryHistoryEntry,
  QueryResponse,
  SchemaSnapshot,
  ViewerConfig
} from '@shared/db/types';
import { CellInspector, type InspectedCell } from './components/CellInspector';
import { DataGrid } from './components/DataGrid';
import { ErDiagram } from './components/ErDiagram';
import {
  IconAlert,
  IconChart,
  IconCode,
  IconDatabase,
  IconDiagram,
  IconPanelLeft,
  IconRefresh,
  IconTable
} from './components/Icons';
import { BusyCancel } from './components/BusyCancel';
import { QueryEditor } from './components/QueryEditor';
import { Sidebar } from './components/Sidebar';
import { StatsPanel } from './components/StatsPanel';
import { formatBytes, formatCount } from './utils/format';
import { loadJump, type GridRow } from './utils/copyRow';
import { host } from './vscode';

type ActiveView = 'data' | 'sql' | 'er' | 'stats';

const DEFAULT_ER_LAYOUT: ErLayout = { positions: {}, compact: false, showViews: false };

export const App: React.FC = () => {
  const [schema, setSchema] = useState<SchemaSnapshot | null>(null);
  const [config, setConfig] = useState<ViewerConfig>({
    defaultPageSize: 100,
    maxQueryRows: 5000,
    autoReload: true
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fileChanged, setFileChanged] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeView, setActiveView] = useState<ActiveView>('data');
  const [selectedObject, setSelectedObject] = useState<string | null>(null);
  const [inspectedCell, setInspectedCell] = useState<InspectedCell | null>(null);
  const [fkJump, setFkJump] = useState<(ForeignKeyJump & { token: number }) | null>(null);

  // "edited" means the user wrote it, so replacing it must keep a copy
  const [sqlDoc, setSqlDoc] = useState({ text: '', edited: false });
  const [replacedSql, setReplacedSql] = useState<string | null>(null);
  const [erLayoutState, setErLayoutState] = useState<ErLayout | null>(null);
  const [history, setHistory] = useState<QueryHistoryEntry[]>([]);
  const [lastQueryResult, setLastQueryResult] = useState<QueryResponse | null>(null);

  useEffect(() => {
    const unsubscribe = host.subscribe((msg) => {
      if (msg.type === 'init') {
        setSchema(msg.schema);
        setConfig(msg.config);
        setHistory(msg.queryHistory);
        // A reload must not take back a move that is not saved yet
        setErLayoutState((prev) => prev ?? msg.erLayout);
        setLoadError(null);
        setFileChanged(false);
        setReloadToken((t) => t + 1);

        const allNames = [
          ...msg.schema.tables.map((t) => t.name),
          ...msg.schema.views.map((v) => v.name)
        ];
        setSelectedObject((prev) => {
          if (prev && allNames.includes(prev)) return prev;
          return allNames[0] ?? null;
        });

        setSqlDoc((prev) => {
          if (prev.text.trim()) return prev;
          const first = msg.schema.tables[0]?.name ?? msg.schema.views[0]?.name;
          const text = first
            ? `SELECT *\nFROM "${first}"\nLIMIT 100;`
            : `SELECT type, name, tbl_name\nFROM sqlite_master\nWHERE name NOT LIKE 'sqlite_%';`;
          return { text, edited: false };
        });
      } else if (msg.type === 'fileChanged') {
        setFileChanged(true);
      } else if (msg.type === 'loadError') {
        setLoadError(msg.message);
      }
    });

    host.ready();
    return unsubscribe;
  }, []);

  const selectedTableInfo = useMemo(() => {
    if (!schema || !selectedObject) return null;
    return (
      schema.tables.find((t) => t.name === selectedObject) ??
      schema.views.find((v) => v.name === selectedObject) ??
      null
    );
  }, [schema, selectedObject]);

  const handleSelectObject = (name: string) => {
    setSelectedObject(name);
    setFkJump(null);
    setInspectedCell(null);
    if (activeView === 'er') {
      setActiveView('data');
    }
  };

  const locationRef = useRef('');
  locationRef.current = `${activeView}:${selectedObject}`;

  const handleJumpToForeignKey = async (preview: ForeignKeyJump, row: GridRow) => {
    const startedAt = locationRef.current;
    const jump = await loadJump(preview, row);
    // The user went somewhere else while long text was loading
    if (locationRef.current !== startedAt) return;
    setSelectedObject(jump.table);
    setFkJump({ ...jump, token: Date.now() });
    setInspectedCell(null);
    setActiveView('data');
  };

  const replaceSql = (text: string) => {
    if (sqlDoc.text === text) return;
    if (sqlDoc.edited && sqlDoc.text.trim()) setReplacedSql(sqlDoc.text);
    setSqlDoc({ text, edited: false });
  };

  const restoreSql = () => {
    if (replacedSql === null) return;
    setReplacedSql(sqlDoc.edited && sqlDoc.text.trim() ? sqlDoc.text : null);
    setSqlDoc({ text: replacedSql, edited: true });
  };

  const handleOpenInSql = (nextSql: string) => {
    replaceSql(nextSql);
    setInspectedCell(null);
    setActiveView('sql');
  };

  // DataGrid unmounts on other views, so a used jump must not apply again on return
  useEffect(() => {
    if (activeView !== 'data') setFkJump(null);
  }, [activeView]);

  const closeInspector = useCallback(() => setInspectedCell(null), []);

  const inspectorOpen = inspectedCell !== null;
  useEffect(() => {
    if (!inspectorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeInspector();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectorOpen, closeInspector]);

  // A reload stops running work, and moves the row that the inspector shows
  const isWorking = useSyncExternalStore(host.subscribeBusy, host.hasPending);
  const canAutoReload = config.autoReload && !inspectorOpen && !isWorking;
  useEffect(() => {
    if (fileChanged && canAutoReload) {
      setFileChanged(false);
      host.reload();
    }
  }, [fileChanged, canAutoReload]);

  const erLayout = erLayoutState ?? DEFAULT_ER_LAYOUT;
  const setErLayout = (layout: ErLayout) => {
    setErLayoutState(layout);
    host.saveErLayout(layout);
  };

  const handleHistoryChange = (next: QueryHistoryEntry[]) => {
    setHistory(next);
    host.saveQueryHistory(next);
  };

  if (loadError) {
    return (
      <div className="app-shell">
        <div className="empty-state">
          <IconAlert size={28} />
          <h3>Could not open SQLite database</h3>
          <p>{loadError}</p>
          <button type="button" className="btn btn-primary" onClick={() => host.reload()}>
            <IconRefresh /> Retry
          </button>
        </div>
      </div>
    );
  }

  if (!schema) {
    return (
      <div className="app-shell">
        <div className="empty-state">
          <div className="spinner" />
          <h3>Opening database…</h3>
          <p>Loading SQLite WebAssembly engine and reading schema.</p>
        </div>
      </div>
    );
  }

  const meta = schema.metadata;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={() => setSidebarOpen((v) => !v)}
            title={sidebarOpen ? 'Hide schema sidebar' : 'Show schema sidebar'}
          >
            <IconPanelLeft />
          </button>
          <div className="db-title" title={meta.fileName}>
            <span className="db-title-icon">
              <IconDatabase />
            </span>
            <span>{meta.fileName}</span>
          </div>
          <span className="pill pill-readonly">Read-Only</span>
          <span className="pill pill-muted">{formatBytes(meta.fileSizeBytes)}</span>
          {meta.walPages > 0 && (
            <span
              className="pill pill-muted"
              title={`Includes ${meta.walPages} pages with recent changes from the -wal file`}
            >
              + WAL
            </span>
          )}
        </div>

        <nav className="nav-tabs" aria-label="Workspace view">
          <button
            type="button"
            className={`nav-tab ${activeView === 'data' ? 'active' : ''}`}
            aria-current={activeView === 'data' ? 'page' : undefined}
            onClick={() => setActiveView('data')}
          >
            <IconTable />
            <span>Data</span>
          </button>
          <button
            type="button"
            className={`nav-tab ${activeView === 'sql' ? 'active' : ''}`}
            aria-current={activeView === 'sql' ? 'page' : undefined}
            onClick={() => setActiveView('sql')}
          >
            <IconCode />
            <span>SQL</span>
          </button>
          <button
            type="button"
            className={`nav-tab ${activeView === 'er' ? 'active' : ''}`}
            aria-current={activeView === 'er' ? 'page' : undefined}
            onClick={() => {
              setInspectedCell(null);
              setActiveView('er');
            }}
          >
            <IconDiagram />
            <span>ER Diagram</span>
          </button>
          <button
            type="button"
            className={`nav-tab ${activeView === 'stats' ? 'active' : ''}`}
            aria-current={activeView === 'stats' ? 'page' : undefined}
            onClick={() => {
              setInspectedCell(null);
              setActiveView('stats');
            }}
          >
            <IconChart />
            <span>Stats &amp; Charts</span>
          </button>
        </nav>

        <div className="topbar-right">
          <BusyCancel />
          <span className="meta-text">
            {formatCount(meta.tableCount, 'table')}
            {meta.viewCount > 0 ? ` · ${formatCount(meta.viewCount, 'view')}` : ''}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => host.reload()}
            title="Reload database from disk"
          >
            <IconRefresh size={12} />
            <span>Reload</span>
          </button>
        </div>
      </header>

      {fileChanged && (!config.autoReload || inspectorOpen) && (
        <div className="banner banner-info">
          <span>
            This database file changed on disk.
            {config.autoReload && ' It reloads when you close the Cell Inspector.'}
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => host.reload()}>
            <IconRefresh size={12} /> Reload
          </button>
        </div>
      )}

      <div className="workspace">
        {sidebarOpen && (
          <Sidebar
            schema={schema}
            selectedObject={selectedObject}
            onSelectObject={handleSelectObject}
          />
        )}

        <main className="main-pane">
          <div className="split-content">
            {activeView === 'data' && (
              selectedTableInfo ? (
                <DataGrid
                  tableInfo={selectedTableInfo}
                  defaultPageSize={config.defaultPageSize}
                  reloadToken={reloadToken}
                  fkJump={fkJump?.table === selectedTableInfo.name ? fkJump : null}
                  onSelectObject={handleSelectObject}
                  onJumpToForeignKey={handleJumpToForeignKey}
                  onOpenInSql={handleOpenInSql}
                  onCloseInspector={closeInspector}
                  selectedCell={
                    inspectedCell?.request.source === 'table' ? inspectedCell.request : null
                  }
                  onInspectCell={(sel) => {
                    const { table, rowOffset } = sel.row.request;
                    setInspectedCell({
                      key: `table:${table}:${rowOffset}:${sel.column}`,
                      column: sel.column,
                      rowLabel: `${table} · Row #${rowOffset + 1}`,
                      preview: sel.preview,
                      fkJump: sel.fkJump,
                      row: sel.row,
                      request: { ...sel.row.request, column: sel.column }
                    });
                  }}
                />
              ) : (
                <div className="empty-state">
                  <IconDatabase size={28} />
                  <h3>Select a table or view</h3>
                  <p>
                    Choose an object from the schema sidebar, or open the SQL editor to run custom
                    read-only queries.
                  </p>
                </div>
              )
            )}

            {activeView === 'sql' && (
              <QueryEditor
                reloadToken={reloadToken}
                schema={schema}
                selectedObject={selectedObject}
                sql={sqlDoc.text}
                onSqlChange={(text) => setSqlDoc({ text, edited: true })}
                onReplaceSql={replaceSql}
                onRestoreSql={replacedSql === null ? null : restoreSql}
                history={history}
                onHistoryChange={handleHistoryChange}
                maxQueryRows={config.maxQueryRows}
                onResultChange={(next) => {
                  setLastQueryResult(next);
                  // The cell is from the old result
                  setInspectedCell((cell) => (cell?.request.source === 'query' ? null : cell));
                }}
                selectedCellKey={inspectedCell?.key ?? null}
                onInspectCell={(sel) => {
                  const key = `query:${sel.rowIndex}:${sel.columnIndex}`;
                  setInspectedCell({
                    key,
                    column: sel.column,
                    rowLabel: `Query Result · Row #${sel.rowIndex + 1}`,
                    preview: sel.preview,
                    request: {
                      source: 'query',
                      sql: sel.sql,
                      columnIndex: sel.columnIndex,
                      rowIndex: sel.rowIndex
                    }
                  });
                }}
              />
            )}

            {activeView === 'er' && (
              <ErDiagram
                layout={erLayout}
                onLayoutChange={setErLayout}
                schema={schema}
                selectedObject={selectedObject}
                onJumpToTable={handleSelectObject}
              />
            )}

            {activeView === 'stats' && (
              <StatsPanel
                schema={schema}
                selectedObject={selectedObject}
                lastQueryResult={lastQueryResult}
                reloadToken={reloadToken}
              />
            )}

            {inspectedCell && (activeView === 'data' || activeView === 'sql') && (
              <CellInspector
                cell={inspectedCell}
                onClose={closeInspector}
                onJumpToForeignKey={handleJumpToForeignKey}
                onOpenInSql={handleOpenInSql}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
};
