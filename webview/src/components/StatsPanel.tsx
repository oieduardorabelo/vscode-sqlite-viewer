import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CellValue,
  ColumnStats,
  NumericHistogramBin,
  QueryResponse,
  SchemaSnapshot,
  TableStatsResponse
} from '@shared/db/types';
import { AUTO_RERUN_MAX_MS, formatCount, formatExact, formatNumber, formatNumericCell } from '../utils/format';
import { buildChartSeries, chartRange, type Aggregate, type ChartSeries, type ChartType } from '../utils/chartSeries';
import { host } from '../vscode';
import { IconRefresh } from './Icons';

interface StatsPanelProps {
  schema: SchemaSnapshot;
  selectedObject: string | null;
  lastQueryResult: QueryResponse | null;
  reloadToken: number;
}

interface ChartData {
  columns: string[];
  rows: CellValue[][];
  /** null when the query has more rows than its limit. */
  totalRows: number | null;
}

function describeSample({ rows, totalRows }: ChartData, series: ChartSeries): string {
  const { points, totalPoints } = series;
  const count = formatNumber(rows.length);
  const used =
    totalRows === rows.length
      ? formatCount(rows.length, 'row')
      : `First ${count} of ${totalRows === null ? 'more' : formatNumber(totalRows)} rows`;
  return [
    used,
    points.length < totalPoints && `${points.length} of ${formatNumber(totalPoints)} groups`
  ]
    .filter(Boolean)
    .join(' · ');
}

export const StatsPanel: React.FC<StatsPanelProps> = ({
  schema,
  selectedObject,
  lastQueryResult,
  reloadToken
}) => {
  const [mode, setMode] = useState<'profile' | 'builder'>('profile');
  const [targetTable, setTargetTable] = useState(
    selectedObject ?? schema.tables[0]?.name ?? ''
  );
  const [loaded, setLoaded] = useState<{ stats: TableStatsResponse; reloadToken: number } | null>(
    null
  );
  const stats = loaded?.stats.table === targetTable ? loaded.stats : null;
  const isOld = stats !== null && loaded?.reloadToken !== reloadToken;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const refreshedRef = useRef(0);

  // Sync with sidebar selection when user switches tables
  useEffect(() => {
    if (selectedObject) setTargetTable(selectedObject);
  }, [selectedObject]);

  useEffect(() => {
    if (!targetTable || mode !== 'profile') return;
    // Slow stats stay as they are, with a note, until the user asks for new ones
    if (isOld && stats.executionMs > AUTO_RERUN_MAX_MS && refreshTick === refreshedRef.current) return;
    refreshedRef.current = refreshTick;
    let cancelled = false;
    setLoading(true);
    setError(null);
    host
      .getTableStats(targetTable)
      .then((res) => {
        if (!cancelled) setLoaded({ stats: res, reloadToken });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [targetTable, mode, reloadToken, refreshTick]);

  const allObjects = useMemo(
    () => [...schema.tables, ...schema.views],
    [schema.tables, schema.views]
  );

  return (
    <div className="main-pane">
      <div className="toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className={`btn ${mode === 'profile' ? 'btn-primary' : ''}`}
            aria-pressed={mode === 'profile'}
            onClick={() => setMode('profile')}
          >
            Column Profile
          </button>
          <button
            type="button"
            className={`btn ${mode === 'builder' ? 'btn-primary' : ''}`}
            aria-pressed={mode === 'builder'}
            onClick={() => setMode('builder')}
          >
            Quick Chart Builder
          </button>

          {mode === 'profile' && (
            <>
              <select
                className="select"
                aria-label="Table"
                value={targetTable}
                onChange={(e) => setTargetTable(e.target.value)}
              >
                {allObjects.map((o) => (
                  <option key={o.name} value={o.name}>
                    {o.name} ({o.type})
                  </option>
                ))}
              </select>
              {isOld && !loading && <span className="pill pill-pk">File changed, stats are old</span>}
              {stats && (
                <span className="meta-text">
                  {formatCount(stats.totalRows, 'row')} · {formatCount(stats.columns.length, 'col')} ·{' '}
                  {stats.executionMs} ms
                </span>
              )}
            </>
          )}
        </div>
        {mode === 'profile' && (
          <div className="toolbar-group">
            <button
              type="button"
              className="btn btn-icon"
              onClick={() => setRefreshTick((t) => t + 1)}
              title="Recompute statistics"
            >
              <IconRefresh />
            </button>
          </div>
        )}
      </div>

      <div className="stats-view">
        {mode === 'profile' ? (
          <>
            {error && <div className="banner banner-error" role="alert">{error}</div>}
            {loading && !stats && (
              <div className="empty-state">
                <div className="spinner" />
                <p>Profiling {targetTable}…</p>
              </div>
            )}
            {stats && (
              <div className="stats-grid">
                {stats.columns.map((col) => (
                  <ColumnStatCard key={col.name} col={col} />
                ))}
              </div>
            )}
          </>
        ) : (
          <QuickChartBuilder
            schema={schema}
            defaultTable={targetTable}
            lastQueryResult={lastQueryResult}
            reloadToken={reloadToken}
          />
        )}
      </div>
    </div>
  );
};

const ColumnStatCard: React.FC<{ col: ColumnStats }> = ({ col }) => {
  const nonNullPct =
    col.totalRows > 0 ? Math.round((col.nonNullCount / col.totalRows) * 1000) / 10 : 0;

  return (
    <div className="stat-card">
      <div className="stat-card-header">
        <span className="stat-card-name" title={col.name}>
          {col.name}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          <span className="pill pill-muted">{col.type || 'ANY'}</span>
          <span className="pill pill-fk">{col.inferredKind}</span>
        </div>
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--fg-muted)', marginBottom: 4 }}>
          <span>Non-null: {nonNullPct}%</span>
          <span>Null: {formatNumber(col.nullCount)} ({col.nullPct}%)</span>
        </div>
        <div className="null-meter">
          <div className="null-meter-fill" style={{ width: `${nonNullPct}%` }} />
        </div>
      </div>

      <div className="kpi-row">
        <div className="kpi">
          <div className="kpi-label">Distinct</div>
          <div className="kpi-value">{formatNumber(col.distinctCount)}</div>
        </div>
        {col.numeric && (
          <>
            <div className="kpi">
              <div className="kpi-label">Min</div>
              <div className="kpi-value">{formatNumericCell(col.numeric.min)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Max</div>
              <div className="kpi-value">{formatNumericCell(col.numeric.max)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Avg</div>
              <div className="kpi-value">{formatNumber(col.numeric.avg)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Median</div>
              <div className="kpi-value">{formatNumericCell(col.numeric.median)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Sum</div>
              <div className="kpi-value">{formatNumericCell(col.numeric.sum)}</div>
            </div>
          </>
        )}
        {!col.numeric && col.text && (
          <>
            <div className="kpi">
              <div className="kpi-label">Min Len</div>
              <div className="kpi-value">{formatNumber(col.text.minLength)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Max Len</div>
              <div className="kpi-value">{formatNumber(col.text.maxLength)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Avg Len</div>
              <div className="kpi-value">{formatNumber(col.text.avgLength)}</div>
            </div>
          </>
        )}
      </div>

      {col.numeric && col.numeric.histogram.length > 0 && (
        <div>
          <div className="kpi-label" style={{ marginBottom: 4 }}>Distribution</div>
          <HistogramSvg bins={col.numeric.histogram} />
        </div>
      )}

      {!col.numeric && col.topValues.length > 0 && (
        <div>
          <div className="kpi-label" style={{ marginBottom: 5 }}>Top Values</div>
          <div className="top-bars">
            {col.topValues.slice(0, 6).map((item, i) => (
              <div className="top-bar-row" key={`${item.value}_${i}`} title={`${item.value}: ${item.count} (${item.pct}%)`}>
                <span className="top-bar-label">{item.value || '(empty)'}</span>
                <div className="top-bar-track">
                  <div className="top-bar-fill" style={{ width: `${Math.max(2, item.pct)}%` }} />
                </div>
                <span className="top-bar-count">{formatNumber(item.count)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const HistogramSvg: React.FC<{ bins: NumericHistogramBin[] }> = ({ bins }) => {
  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const w = 310;
  const h = 88;
  const padBottom = 18;
  const innerH = h - padBottom - 8;
  const gap = 3;
  const barW = Math.max(4, (w - gap * (bins.length - 1)) / bins.length);

  return (
    <svg
      role="img"
      aria-label={`Histogram: ${bins.map((b) => `${formatNumericCell(b.min)} to ${formatNumericCell(b.max)}: ${b.count} rows`).join(', ')}`}
      viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
      {bins.map((bin, i) => {
        const bh = (bin.count / maxCount) * innerH;
        const x = i * (barW + gap);
        const y = h - padBottom - bh;
        return (
          <g key={`${bin.label}_${i}`}>
            <rect
              x={x}
              y={y}
              width={barW}
              height={Math.max(1.5, bh)}
              rx={2}
              fill="var(--accent)"
              fillOpacity={0.85}
            >
              <title>
                [{formatNumericCell(bin.min)} – {formatNumericCell(bin.max)}]: {formatCount(bin.count, 'row')}
              </title>
            </rect>
            {(i === 0 || i === bins.length - 1 || i === Math.floor(bins.length / 2)) && (
              <text
                x={x + barW / 2}
                y={h - 4}
                textAnchor="middle"
                fontSize={9}
                fill="var(--fg-muted)"
                fontFamily="var(--font-mono)"
              >
                {bin.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};

// A table name can not have this character
const QUERY_SOURCE = '\u0000query';

const QuickChartBuilder: React.FC<{
  schema: SchemaSnapshot;
  defaultTable: string;
  lastQueryResult: QueryResponse | null;
  reloadToken: number;
}> = ({ schema, defaultTable, lastQueryResult, reloadToken }) => {
  const [source, setSource] = useState<string>(
    lastQueryResult && lastQueryResult.rows.length > 0 ? QUERY_SOURCE : defaultTable
  );
  const [loaded, setLoaded] = useState<{ source: string; data: ChartData } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chartType, setChartType] = useState<ChartType>('bar');
  const [pickedX, setPickedX] = useState('');
  const [pickedY, setPickedY] = useState('');
  const [agg, setAgg] = useState<Aggregate>('count');

  const queryData = useMemo((): ChartData | null => {
    if (!lastQueryResult) return null;
    const { columns, rows, rowCount, truncated } = lastQueryResult;
    return { columns, rows, totalRows: truncated ? null : rowCount };
  }, [lastQueryResult]);

  useEffect(() => {
    setError(null);
    setLoading(false);
    if (!source || source === QUERY_SOURCE) return;
    let cancelled = false;
    setLoading(true);
    host
      .getRows({ table: source, page: 1, pageSize: 1000 })
      .then((res) => {
        if (cancelled) return;
        const data = { columns: res.columns, rows: res.rows, totalRows: res.totalRows };
        setLoaded({ source, data });
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setLoaded(null);
        setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, reloadToken]);

  // Never show rows of the previous source while the new one loads
  const tableData = loaded?.source === source ? loaded.data : null;
  const dataset = source === QUERY_SOURCE ? queryData : tableData;
  const columns = dataset?.columns ?? [];
  const xCol = columns.includes(pickedX) ? pickedX : (columns[0] ?? '');
  const yCol = columns.includes(pickedY) ? pickedY : (columns[1] ?? xCol);

  const series = useMemo(() => {
    const x = dataset?.columns.indexOf(xCol) ?? -1;
    const y = dataset?.columns.indexOf(yCol) ?? -1;
    if (!dataset || x < 0) return { points: [], totalPoints: 0 };
    return buildChartSeries(dataset.rows, { type: chartType, aggregate: agg, x, y });
  }, [dataset, xCol, yCol, agg, chartType]);
  const { points } = series;
  const range = chartRange(points);
  const svgW = 760;
  const svgH = 300;
  const padL = 56;
  const padR = 20;
  const padT = 20;
  const padB = 56;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  // Infinity is drawn at the edge
  const clamp = (value: number) => Math.min(range.max, Math.max(range.min, value));
  const yOf = (value: number | bigint) => padT + ((range.max - clamp(Number(value))) / (range.max - range.min)) * plotH;

  return (
    <div className="chart-builder">
      <div className="toolbar-group" style={{ justifyContent: 'space-between' }}>
        <div className="toolbar-group">
          <label className="meta-text">Source</label>
          <select className="select" aria-label="Chart source" value={source} onChange={(e) => setSource(e.target.value)}>
            {lastQueryResult && lastQueryResult.rows.length > 0 && (
              <option value={QUERY_SOURCE}>Last SQL Query Result ({formatCount(lastQueryResult.rowCount, 'row')})</option>
            )}
            {schema.tables.map((t) => (
              <option key={t.name} value={t.name}>
                Table: {t.name}
              </option>
            ))}
            {schema.views.map((v) => (
              <option key={v.name} value={v.name}>
                View: {v.name}
              </option>
            ))}
          </select>

          <label className="meta-text">Chart</label>
          <select className="select" aria-label="Chart type" value={chartType} onChange={(e) => setChartType(e.target.value as ChartType)}>
            <option value="bar">Bar Chart</option>
            <option value="line">Line Chart</option>
            <option value="histogram">Histogram</option>
          </select>

          <label className="meta-text">{chartType === 'histogram' ? 'Column' : 'X'}</label>
          <select className="select" aria-label="X column" value={xCol} onChange={(e) => setPickedX(e.target.value)}>
            {dataset?.columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {chartType !== 'histogram' && (
            <>
              <label className="meta-text">Metric</label>
              <select className="select" aria-label="Metric" value={agg} onChange={(e) => setAgg(e.target.value as Aggregate)}>
                <option value="count">COUNT</option>
                <option value="sum">SUM</option>
                <option value="avg">AVG</option>
                <option value="min">MIN</option>
                <option value="max">MAX</option>
              </select>
              {agg !== 'count' && (
                <select className="select" aria-label="Metric column" value={yCol} onChange={(e) => setPickedY(e.target.value)}>
                  {dataset?.columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>
        <span className="meta-text">
          {loading ? 'Loading…' : dataset && describeSample(dataset, series)}
        </span>
      </div>

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      {points.length === 0 ? (
        <div className="empty-state" style={{ padding: 40 }}>
          <p>
            {chartType === 'histogram'
              ? 'Select a numeric column to render a histogram.'
              : 'No data available for the selected configuration.'}
          </p>
        </div>
      ) : (
        <svg
          role="img"
          aria-label={points.map((p) => `${p.label}: ${formatExact(p.value)}`).join(', ')}
          viewBox={`0 0 ${svgW} ${svgH}`} style={{ width: '100%', maxHeight: 360, display: 'block' }}>
          {/* Gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = padT + plotH * (1 - t);
            return (
              <g key={t}>
                <line
                  x1={padL}
                  y1={y}
                  x2={svgW - padR}
                  y2={y}
                  stroke="rgba(139,148,158,0.2)"
                  strokeDasharray={t === 0 ? undefined : '3 3'}
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize={10}
                  fill="var(--fg-muted)"
                  fontFamily="var(--font-mono)"
                >
                  {formatNumber(range.min + (range.max - range.min) * t)}
                </text>
              </g>
            );
          })}

          {chartType === 'line' ? (
            <>
              <polyline
                fill="none"
                stroke="var(--accent)"
                strokeWidth={2.2}
                points={points
                  .map((s, i) => {
                    const x = padL + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
                    const y = yOf(s.value);
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
              {points.map((s, i) => {
                const x = padL + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
                const y = yOf(s.value);
                return (
                  <g key={`${s.label}_${i}`}>
                    <circle cx={x} cy={y} r={3.5} fill="var(--accent)">
                      <title>
                        {s.label}: {formatExact(s.value)}
                      </title>
                    </circle>
                    {(points.length <= 12 || i % Math.ceil(points.length / 10) === 0) && (
                      <text
                        x={x}
                        y={svgH - padB + 16}
                        textAnchor="middle"
                        fontSize={9.5}
                        fill="var(--fg-muted)"
                      >
                        {s.label.length > 10 ? `${s.label.slice(0, 9)}…` : s.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </>
          ) : (
            points.map((s, i) => {
              const gap = 6;
              const bw = Math.max(6, (plotW - gap * (points.length - 1)) / points.length);
              const x = padL + i * (bw + gap);
              const y = Math.min(yOf(s.value), yOf(0));
              const bh = Math.abs(yOf(s.value) - yOf(0));
              return (
                <g key={`${s.label}_${i}`}>
                  <rect
                    x={x}
                    y={y}
                    width={bw}
                    height={Math.max(1.5, bh)}
                    rx={3}
                    fill="var(--accent)"
                    fillOpacity={0.88}
                  >
                    <title>
                      {s.label}: {formatExact(s.value)}
                    </title>
                  </rect>
                  <text
                    x={x + bw / 2}
                    y={svgH - padB + 15}
                    textAnchor="end"
                    fontSize={9.5}
                    fill="var(--fg-muted)"
                    transform={`rotate(-28 ${x + bw / 2} ${svgH - padB + 15})`}
                  >
                    {s.label.length > 14 ? `${s.label.slice(0, 13)}…` : s.label}
                  </text>
                </g>
              );
            })
          )}
        </svg>
      )}
    </div>
  );
};
