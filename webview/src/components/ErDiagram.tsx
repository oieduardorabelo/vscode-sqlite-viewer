import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ErLayout, SchemaSnapshot, TableInfo } from '@shared/db/types';
import { formatCount, formatNumber, shortType } from '../utils/format';
import {
  applySavedPositions,
  computeErLayout,
  ER_HEADER_HEIGHT,
  ER_ROW_HEIGHT,
  separateCards,
  type NodePosition
} from '../utils/layout';
import { host } from '../vscode';
import { IconDownload, IconRefresh, IconSearch } from './Icons';

interface ErDiagramProps {
  schema: SchemaSnapshot;
  selectedObject: string | null;
  layout: ErLayout;
  onLayoutChange: (layout: ErLayout) => void;
  onJumpToTable: (name: string) => void;
}

interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

const KEYBOARD_STEP = 20;
/** The help text at the bottom of the canvas. */
const HINT_HEIGHT = 36;
const ARROW_STEPS: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0]
};

function describeCard(table: TableInfo): string {
  const targets = [...new Set(table.foreignKeys.map((fk) => fk.toTable))];
  const links = targets.length > 0 ? `, points to ${targets.join(', ')}` : '';
  return `${table.type} ${table.name}, ${formatCount(table.columns.length, 'column')}${links}`;
}

const toSaved = (positions: Record<string, NodePosition>): ErLayout['positions'] =>
  Object.fromEntries(Object.entries(positions).map(([name, { x, y }]) => [name, { x, y }]));

export const ErDiagram: React.FC<ErDiagramProps> = ({
  schema,
  selectedObject,
  layout,
  onLayoutChange,
  onJumpToTable
}) => {
  const { compact, showViews } = layout;
  const [highlightQuery, setHighlightQuery] = useState('');
  const [hoveredTable, setHoveredTable] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const [moveStatus, setMoveStatus] = useState('');

  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<
    | { mode: 'pan'; startX: number; startY: number; origX: number; origY: number }
    | { mode: 'node'; name: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);

  const nodes = useMemo(
    () => (showViews ? [...schema.tables, ...schema.views] : schema.tables),
    [schema.tables, schema.views, showViews]
  );

  const automatic = useMemo(() => computeErLayout(nodes, compact), [nodes, compact]);
  const saved = useMemo(
    () => applySavedPositions(automatic, layout.positions),
    [automatic, layout.positions]
  );
  // The layout is only saved when the drag ends
  const [dragged, setDragged] = useState<{ name: string; x: number; y: number } | null>(null);
  const positions = useMemo(
    () =>
      dragged && Object.hasOwn(saved, dragged.name)
        ? { ...saved, [dragged.name]: { ...saved[dragged.name], x: dragged.x, y: dragged.y } }
        : saved,
    [saved, dragged]
  );

  const edges = useMemo(() => {
    const names = new Set(nodes.map((n) => n.name));
    const list: {
      key: string;
      fromTable: string;
      fromColumn: string;
      toTable: string;
      toColumn: string;
    }[] = [];
    for (const t of nodes) {
      for (const fk of t.foreignKeys) {
        if (names.has(fk.toTable)) {
          list.push({
            key: `${t.name}.${fk.fromColumn}->${fk.toTable}.${fk.toColumn}`,
            fromTable: t.name,
            fromColumn: fk.fromColumn,
            toTable: fk.toTable,
            toColumn: fk.toColumn
          });
        }
      }
    }
    return list;
  }, [nodes]);

  const fitToScreen = useCallback((posMap: Record<string, NodePosition>) => {
    const entries = Object.values(posMap);
    const wrap = wrapRef.current;
    if (!entries.length || !wrap) {
      setViewport({ x: 0, y: 0, zoom: 1 });
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of entries) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + p.width);
      maxY = Math.max(maxY, p.y + p.height);
    }
    const pad = 40;
    const contentW = maxX - minX + pad * 2;
    const contentH = maxY - minY + pad * 2;
    const { width, height: fullHeight } = wrap.getBoundingClientRect();
    const height = fullHeight - HINT_HEIGHT;
    const zoom = Math.max(0.2, Math.min(1.25, Math.min(width / contentW, height / contentH)));
    const x = (width - (maxX - minX) * zoom) / 2 - minX * zoom;
    const y = (height - (maxY - minY) * zoom) / 2 - minY * zoom;
    setViewport({ x, y, zoom });
  }, []);

  // Show everything when the set of tables or the size of the cards changes
  const shape = `${compact}:${nodes.map((n) => n.name).join('\n')}`;
  useEffect(() => {
    const t = setTimeout(() => fitToScreen(positions), 30);
    return () => clearTimeout(t);
  }, [shape]);

  const resetLayout = () => {
    onLayoutChange({ ...layout, positions: {} });
    requestAnimationFrame(() => fitToScreen(automatic));
  };

  const toggleCompact = () => {
    const next = { ...layout, compact: !compact };
    // Only cards that grow can cover others, so all other choices keep the places of the user
    if (compact && Object.keys(layout.positions).length > 0) {
      // Hidden views too, because they can show again later
      const all = computeErLayout([...schema.tables, ...schema.views], next.compact);
      next.positions = toSaved(separateCards(applySavedPositions(all, layout.positions)));
    }
    onLayoutChange(next);
  };

  /** Saves all tables, because the automatic place of the others can change later. */
  const moveTable = (name: string, x: number, y: number) =>
    onLayoutChange({
      ...layout,
      positions: {
        ...layout.positions,
        ...toSaved(positions),
        [name]: { x, y }
      }
    });
  // The state can be one render late when the drop comes
  const dropRef = useRef<typeof dragged>(null);
  const moveTableRef = useRef(moveTable);
  moveTableRef.current = moveTable;

  const handleCardKeyDown = (e: React.KeyboardEvent, name: string, pos: NodePosition) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onJumpToTable(name);
      return;
    }
    const step = ARROW_STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    const x = Math.round(pos.x + step[0] * KEYBOARD_STEP);
    const y = Math.round(pos.y + step[1] * KEYBOARD_STEP);
    moveTable(name, x, y);
    showCard({ ...pos, x, y });
    setMoveStatus(`${name} moved to ${x}, ${y}`);
  };

  /** Moves the canvas when Tab goes to a card outside of the view. */
  const showCard = (pos: NodePosition) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const { width, height } = wrap.getBoundingClientRect();
    // The browser also scrolls to the focused card, which would shift the whole canvas
    wrap.scrollTo(0, 0);
    setViewport((v) => {
      const inside = (start: number, size: number, offset: number, room: number) => {
        const from = start * v.zoom + offset;
        return from >= 0 && from + Math.min(size * v.zoom, room) <= room;
      };
      if (inside(pos.x, pos.width, v.x, width) && inside(pos.y, pos.height, v.y, height)) return v;
      return { ...v, x: 24 - pos.x * v.zoom, y: 24 - pos.y * v.zoom };
    });
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.mode === 'pan') {
        setViewport((v) => ({
          ...v,
          x: drag.origX + (e.clientX - drag.startX),
          y: drag.origY + (e.clientY - drag.startY)
        }));
      } else {
        const dx = (e.clientX - drag.startX) / viewport.zoom;
        const dy = (e.clientY - drag.startY) / viewport.zoom;
        dropRef.current = { name: drag.name, x: drag.origX + dx, y: drag.origY + dy };
        setDragged(dropRef.current);
      }
    };
    const onUp = () => {
      dragRef.current = null;
      setIsPanning(false);
      const drop = dropRef.current;
      if (drop) moveTableRef.current(drop.name, drop.x, drop.y);
      dropRef.current = null;
      setDragged(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [viewport.zoom]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const delta = e.deltaY < 0 ? 1.1 : 0.91;

    setViewport((prev) => {
      const nextZoom = Math.max(0.18, Math.min(2.5, prev.zoom * delta));
      const worldX = (mx - prev.x) / prev.zoom;
      const worldY = (my - prev.y) / prev.zoom;
      return {
        zoom: nextZoom,
        x: mx - worldX * nextZoom,
        y: my - worldY * nextZoom
      };
    });
  };

  const handleExportSvg = async () => {
    const entries = Object.values(positions);
    if (!entries.length || !svgRef.current) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of entries) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + p.width);
      maxY = Math.max(maxY, p.y + p.height);
    }
    const pad = 40;
    const w = Math.ceil(maxX - minX + pad * 2);
    const h = Math.ceil(maxY - minY + pad * 2);
    const clone = svgRef.current.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    clone.setAttribute('viewBox', `${minX - pad} ${minY - pad} ${w} ${h}`);
    const g = clone.querySelector('g[data-viewport]');
    if (g) g.removeAttribute('transform');

    // The file has no theme variables, so write the colours that are on the screen now
    const originals = svgRef.current.querySelectorAll('*');
    clone.querySelectorAll('*').forEach((el, i) => {
      const style = getComputedStyle(originals[i]);
      for (const name of ['fill', 'stroke', 'font-family']) {
        if (el.hasAttribute(name) || name === 'font-family') {
          el.setAttribute(name, style.getPropertyValue(name));
        }
      }
    });

    // Background, so the file is readable in any viewer
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', String(minX - pad));
    bg.setAttribute('y', String(minY - pad));
    bg.setAttribute('width', String(w));
    bg.setAttribute('height', String(h));
    bg.setAttribute('fill', getComputedStyle(document.body).backgroundColor);
    clone.insertBefore(bg, clone.firstChild);

    await host.exportSvg(`${schema.metadata.fileName.replace(/\.[^.]+$/, '')}_er`, clone.outerHTML);
  };

  const activeFocus = hoveredTable;
  const searchLower = highlightQuery.trim().toLowerCase();

  const relatedTables = useMemo(() => {
    if (!activeFocus) return null;
    const set = new Set<string>([activeFocus]);
    for (const e of edges) {
      if (e.fromTable === activeFocus) set.add(e.toTable);
      if (e.toTable === activeFocus) set.add(e.fromTable);
    }
    return set;
  }, [activeFocus, edges]);

  const getColAnchorY = (tableName: string, colName: string): number => {
    const pos = positions[tableName];
    const table = nodes.find((n) => n.name === tableName);
    if (!pos) return 0;
    if (compact || !table) return pos.y + pos.height / 2;
    const idx = table.columns.findIndex((c) => c.name === colName);
    if (idx < 0) return pos.y + ER_HEADER_HEIGHT / 2;
    return pos.y + ER_HEADER_HEIGHT + idx * ER_ROW_HEIGHT + ER_ROW_HEIGHT / 2;
  };

  if (nodes.length === 0) {
    return (
      <div className="empty-state">
        <h3>No tables found</h3>
        <p>This database does not contain any tables to visualize.</p>
      </div>
    );
  }

  return (
    <div className="er-view">
      <div className="sr-only" role="status">
        {moveStatus}
      </div>
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="search-input-wrap" style={{ width: 190 }}>
            <IconSearch />
            <input
              type="text"
              className="input"
              placeholder="Highlight table..."
              aria-label="Highlight table"
              value={highlightQuery}
              onChange={(e) => setHighlightQuery(e.target.value)}
            />
          </div>
          <span className="meta-text">
            {formatCount(nodes.length, showViews ? 'object' : 'table')} ·{' '}
            {formatCount(edges.length, 'foreign key')}
          </span>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className={`btn btn-sm ${compact ? 'btn-primary' : ''}`}
            aria-pressed={compact}
            onClick={toggleCompact}
          >
            {compact ? 'Full columns' : 'Compact'}
          </button>
          {schema.views.length > 0 && (
            <button
              type="button"
              className={`btn btn-sm ${showViews ? 'btn-primary' : ''}`}
              aria-pressed={showViews}
              onClick={() => onLayoutChange({ ...layout, showViews: !showViews })}
            >
              {showViews ? 'Hide views' : 'Show views'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setViewport((v) => ({ ...v, zoom: Math.max(0.2, v.zoom * 0.85) }))}
            title="Zoom out"
            aria-label="Zoom out"
          >
            −
          </button>
          <span className="meta-text" style={{ minWidth: 38, textAlign: 'center' }}>
            {Math.round(viewport.zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setViewport((v) => ({ ...v, zoom: Math.min(2.5, v.zoom * 1.15) }))}
            title="Zoom in"
            aria-label="Zoom in"
          >
            +
          </button>
          <button type="button" className="btn btn-sm" onClick={() => fitToScreen(positions)}>
            Fit
          </button>
          <button type="button" className="btn btn-sm" onClick={() => resetLayout()}>
            <IconRefresh size={12} /> Reset layout
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleExportSvg()}>
            <IconDownload size={12} /> SVG
          </button>
        </div>
      </div>

      <div
        ref={wrapRef}
        className={`er-canvas-wrap ${isPanning ? 'grabbing' : ''}`}
        onWheel={handleWheel}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          setIsPanning(true);
          dragRef.current = {
            mode: 'pan',
            startX: e.clientX,
            startY: e.clientY,
            origX: viewport.x,
            origY: viewport.y
          };
        }}
      >
        <svg ref={svgRef} className="er-svg" role="group" aria-label="ER diagram">
          <defs>
            <marker
              id="er-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--fk-color)" />
            </marker>
            <marker
              id="er-arrow-muted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--fg-muted)" />
            </marker>
            <marker
              id="er-many"
              viewBox="0 0 10 10"
              refX="2"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 9 1 L 2 5 L 9 9" fill="none" stroke="var(--fk-color)" strokeWidth="1.4" />
            </marker>
          </defs>

          <g
            data-viewport="true"
            transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}
          >
            {/* Foreign key edges */}
            {edges.map((edge) => {
              const fromPos = positions[edge.fromTable];
              const toPos = positions[edge.toTable];
              if (!fromPos || !toPos) return null;

              const isSelf = edge.fromTable === edge.toTable;
              const y1 = getColAnchorY(edge.fromTable, edge.fromColumn);
              const y2 = getColAnchorY(edge.toTable, edge.toColumn);

              let pathD: string;
              if (isSelf) {
                const x1 = fromPos.x + fromPos.width;
                pathD = `M ${x1} ${y1} C ${x1 + 52} ${y1 - 24}, ${x1 + 52} ${y2 + 24}, ${x1} ${y2}`;
              } else {
                const fromCenterX = fromPos.x + fromPos.width / 2;
                const toCenterX = toPos.x + toPos.width / 2;
                const goingLeft = toCenterX < fromCenterX;
                const x1 = goingLeft ? fromPos.x : fromPos.x + fromPos.width;
                const x2 = goingLeft ? toPos.x + toPos.width : toPos.x;
                const curveOffset = Math.max(48, Math.abs(x2 - x1) * 0.48);
                const c1x = goingLeft ? x1 - curveOffset : x1 + curveOffset;
                const c2x = goingLeft ? x2 + curveOffset : x2 - curveOffset;
                pathD = `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
              }

              const isActive =
                activeFocus !== null &&
                (edge.fromTable === activeFocus || edge.toTable === activeFocus);
              const dimmed = activeFocus !== null && !isActive;

              return (
                <path
                  key={edge.key}
                  d={pathD}
                  fill="none"
                  stroke={isActive ? 'var(--fk-color)' : 'var(--fg-muted)'}
                  strokeWidth={isActive ? 2.2 : 1.4}
                  strokeOpacity={dimmed ? 0.18 : isActive ? 0.98 : 0.7}
                  markerStart={isActive ? 'url(#er-many)' : undefined}
                  markerEnd={isActive ? 'url(#er-arrow)' : 'url(#er-arrow-muted)'}
                >
                  <title>
                    {edge.fromTable}.{edge.fromColumn} → {edge.toTable}.{edge.toColumn}
                  </title>
                </path>
              );
            })}

            {/* Table cards */}
            {nodes.map((table) => {
              const pos = positions[table.name];
              if (!pos) return null;

              const matchesSearch = !searchLower || table.name.toLowerCase().includes(searchLower);
              const dimmed =
                (relatedTables !== null && !relatedTables.has(table.name)) ||
                (searchLower.length > 0 && !matchesSearch);
              const isSelected = selectedObject === table.name;
              const isHovered = hoveredTable === table.name;

              return (
                <g
                  key={table.name}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  opacity={dimmed ? 0.25 : 1}
                  style={{ cursor: 'move' }}
                  className="er-card"
                  tabIndex={0}
                  role="button"
                  aria-label={describeCard(table)}
                  onFocus={() => {
                    setHoveredTable(table.name);
                    if (!dragRef.current) showCard(pos);
                  }}
                  onBlur={() => setHoveredTable(null)}
                  onKeyDown={(e) => handleCardKeyDown(e, table.name, pos)}
                  onMouseEnter={() => setHoveredTable(table.name)}
                  onMouseLeave={() => setHoveredTable(null)}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    dragRef.current = {
                      mode: 'node',
                      name: table.name,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: pos.x,
                      origY: pos.y
                    };
                  }}
                  // A screen reader clicks without a mouse, so without a click count
                  onClick={(e) => {
                    if (e.detail === 0) onJumpToTable(table.name);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onJumpToTable(table.name);
                  }}
                >
                  {/* Drop shadow */}
                  <rect
                    x={0}
                    y={2}
                    width={pos.width}
                    height={pos.height}
                    rx={7}
                    fill="#000000"
                    fillOpacity={0.25}
                  />
                  {/* Card surface */}
                  <rect
                    width={pos.width}
                    height={pos.height}
                    rx={7}
                    fill="var(--bg-panel)"
                    stroke={
                      isHovered || isSelected
                        ? 'var(--fk-color)'
                        : table.type === 'view'
                          ? 'var(--blob-color)'
                          : 'rgba(139, 148, 158, 0.35)'
                    }
                    strokeWidth={isHovered || isSelected ? 1.8 : 1}
                  />
                  {/* Header background */}
                  <path
                    d={`M 0 ${ER_HEADER_HEIGHT} V 7 Q 0 0 7 0 H ${pos.width - 7} Q ${pos.width} 0 ${pos.width} 7 V ${ER_HEADER_HEIGHT} Z`}
                    fill={table.type === 'view' ? 'var(--blob-color)' : 'var(--fk-color)'}
                    fillOpacity={0.14}
                  />
                  <line
                    x1={0}
                    y1={ER_HEADER_HEIGHT}
                    x2={pos.width}
                    y2={ER_HEADER_HEIGHT}
                    stroke="rgba(139, 148, 158, 0.25)"
                  />

                  {/* Table name */}
                  <text
                    x={10}
                    y={21}
                    fontSize={12.5}
                    fontWeight={600}
                    fill="var(--fg)"
                    fontFamily="var(--vscode-font-family, system-ui, sans-serif)"
                  >
                    {table.name.length > 22 ? `${table.name.slice(0, 21)}…` : table.name}
                  </text>
                  {/* Row count */}
                  <text
                    x={pos.width - 10}
                    y={21}
                    fontSize={10}
                    textAnchor="end"
                    fill="var(--fg-muted)"
                    fontFamily="var(--vscode-editor-font-family, monospace)"
                  >
                    {table.type === 'view'
                      ? 'VIEW'
                      : table.rowCount !== null
                        ? formatNumber(table.rowCount)
                        : 'VIRT'}
                  </text>

                  {compact ? (
                    <text
                      x={10}
                      y={ER_HEADER_HEIGHT + 15}
                      fontSize={10.5}
                      fill="var(--fg-muted)"
                    >
                      {formatCount(table.columns.length, 'col')} ·{' '}
                      {formatCount(table.foreignKeys.length, 'FK')}
                    </text>
                  ) : (
                    table.columns.map((col, idx) => {
                      const ry = ER_HEADER_HEIGHT + idx * ER_ROW_HEIGHT + 16;
                      return (
                        <g key={col.name}>
                          {col.pk > 0 ? (
                            <text
                              x={10}
                              y={ry}
                              fontSize={9}
                              fontWeight={700}
                              fill="var(--pk-color)"
                              fontFamily="monospace"
                            >
                              PK
                            </text>
                          ) : col.isForeignKey ? (
                            <text
                              x={10}
                              y={ry}
                              fontSize={9}
                              fontWeight={700}
                              fill="var(--fk-color)"
                              fontFamily="monospace"
                            >
                              FK
                            </text>
                          ) : null}
                          <text
                            x={28}
                            y={ry}
                            fontSize={11.5}
                            fill="var(--fg)"
                            fontFamily="var(--vscode-editor-font-family, monospace)"
                          >
                            {col.name.length > 18 ? `${col.name.slice(0, 17)}…` : col.name}
                          </text>
                          <text
                            x={pos.width - 10}
                            y={ry}
                            fontSize={9.5}
                            textAnchor="end"
                            fill="var(--fg-muted)"
                            fontFamily="var(--vscode-editor-font-family, monospace)"
                          >
                            {shortType(col.type)}
                            {col.notNull ? '*' : ''}
                          </text>
                        </g>
                      );
                    })
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        <div className="er-hint">
          Drag tables, or use Tab and arrow keys · Scroll to zoom · Drag canvas to pan · Double-click or Enter to browse data
        </div>
      </div>
    </div>
  );
};
