import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CellValue,
  ColumnStats,
  NumericHistogramBin,
  QueryResponse,
  SchemaSnapshot,
  TableStatsResponse
} from '@shared/db/types';
import { AUTO_RERUN_MAX_MS, cellToNumber, cellToPlainString, formatNumber, formatNumericCell } from '../utils/format';
import { host } from '../vscode';
import { IconRefresh } from './Icons';

interface StatsPanelProps {
  schema: SchemaSnapshot;
  selectedObject: string | null;
  lastQueryResult: QueryResponse | null;
  reloadToken: number;
}

type ChartType = 'bar' | 'line' | 'histogram';
type AggFn = 'count' | 'sum' | 'avg' | 'min' | 'max';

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
            onClick={() => setMode('profile')}
          >
            Column Profile
          </button>
          <button
            type="button"
            className={`btn ${mode === 'builder' ? 'btn-primary' : ''}`}
            onClick={() => setMode('builder')}
          >
            Quick Chart Builder
          </button>

          {mode === 'profile' && (
            <>
              <select
                className="select"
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
                  {formatNumber(stats.totalRows)} rows · {stats.columns.length} cols ·{' '}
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
            {error && <div className="banner banner-error">{error}</div>}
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
              <div className="kpi-value">{formatNumber(col.numeric.median)}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Sum</div>
              <div className="kpi-value">{formatNumber(col.numeric.sum)}</div>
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
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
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
                [{bin.min} – {bin.max}]: {bin.count} rows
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

const QuickChartBuilder: React.FC<{
  schema: SchemaSnapshot;
  defaultTable: string;
  lastQueryResult: QueryResponse | null;
  reloadToken: number;
}> = ({ schema, defaultTable, lastQueryResult, reloadToken }) => {
  const [source, setSource] = useState<string>(
    lastQueryResult && lastQueryResult.rows.length > 0 ? '__query__' : defaultTable
  );
  const [dataset, setDataset] = useState<{ columns: string[]; rows: CellValue[][] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [chartType, setChartType] = useState<ChartType>('bar');
  const [xCol, setXCol] = useState('');
  const [yCol, setYCol] = useState('');
  const [agg, setAgg] = useState<AggFn>('count');

  useEffect(() => {
    if (source === '__query__' && lastQueryResult) {
      setDataset({ columns: lastQueryResult.columns, rows: lastQueryResult.rows });
      return;
    }
    if (!source || source === '__query__') return;
    let cancelled = false;
    setLoading(true);
    host
      .getRows({ table: source, page: 1, pageSize: 1000 })
      .then((res) => {
        if (!cancelled) setDataset({ columns: res.columns, rows: res.rows });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, lastQueryResult, reloadToken]);

  useEffect(() => {
    if (!dataset || dataset.columns.length === 0) return;
    if (!dataset.columns.includes(xCol)) setXCol(dataset.columns[0]);
    if (!dataset.columns.includes(yCol)) setYCol(dataset.columns[1] ?? dataset.columns[0]);
  }, [dataset]);

  const series = useMemo(() => {
    if (!dataset || !xCol) return [];
    const xIdx = dataset.columns.indexOf(xCol);
    const yIdx = dataset.columns.indexOf(yCol);
    if (xIdx < 0) return [];

    if (chartType === 'histogram') {
      const values = dataset.rows
        .map((r) => cellToNumber(r[xIdx]))
        .filter((n) => n !== null);
      if (values.length === 0) return [];
      const min = Math.min(...values);
      const max = Math.max(...values);
      if (min === max) return [{ label: String(min), value: values.length }];
      const bins = Math.min(16, Math.max(5, Math.ceil(Math.sqrt(values.length))));
      const width = (max - min) / bins;
      const counts = new Array<number>(bins).fill(0);
      for (const v of values) {
        const idx = Math.min(bins - 1, Math.floor((v - min) / width));
        counts[idx]++;
      }
      return counts.map((c, i) => ({
        label: (min + i * width).toFixed(1),
        value: c
      }));
    }

    const groups = new Map<string, number[]>();
    for (const r of dataset.rows) {
      const rawX = r[xIdx];
      const key =
        rawX === null ? '(NULL)' : cellToPlainString(rawX);
      const list = groups.get(key) ?? [];
      if (agg === 'count') {
        list.push(1);
      } else if (yIdx >= 0) {
        const n = cellToNumber(r[yIdx]);
        if (n !== null) list.push(n);
      }
      groups.set(key, list);
    }

    const computed = Array.from(groups.entries()).map(([label, vals]) => {
      let value = 0;
      if (agg === 'count') value = vals.length;
      else if (vals.length === 0) value = 0;
      else if (agg === 'sum') value = vals.reduce((a, b) => a + b, 0);
      else if (agg === 'avg') value = vals.reduce((a, b) => a + b, 0) / vals.length;
      else if (agg === 'min') value = Math.min(...vals);
      else if (agg === 'max') value = Math.max(...vals);
      return { label, value: Math.round(value * 100) / 100 };
    });

    if (chartType === 'bar') {
      computed.sort((a, b) => b.value - a.value);
      return computed.slice(0, 20);
    }
    computed.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    return computed.slice(0, 50);
  }, [dataset, xCol, yCol, agg, chartType]);

  const maxVal = Math.max(1, ...series.map((s) => s.value));
  const svgW = 760;
  const svgH = 300;
  const padL = 56;
  const padR = 20;
  const padT = 20;
  const padB = 56;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  return (
    <div className="chart-builder">
      <div className="toolbar-group" style={{ justifyContent: 'space-between' }}>
        <div className="toolbar-group">
          <label className="meta-text">Source</label>
          <select className="select" value={source} onChange={(e) => setSource(e.target.value)}>
            {lastQueryResult && lastQueryResult.rows.length > 0 && (
              <option value="__query__">Last SQL Query Result ({lastQueryResult.rowCount} rows)</option>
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
          <select className="select" value={chartType} onChange={(e) => setChartType(e.target.value as ChartType)}>
            <option value="bar">Bar Chart</option>
            <option value="line">Line Chart</option>
            <option value="histogram">Histogram</option>
          </select>

          <label className="meta-text">{chartType === 'histogram' ? 'Column' : 'X'}</label>
          <select className="select" value={xCol} onChange={(e) => setXCol(e.target.value)}>
            {dataset?.columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {chartType !== 'histogram' && (
            <>
              <label className="meta-text">Metric</label>
              <select className="select" value={agg} onChange={(e) => setAgg(e.target.value as AggFn)}>
                <option value="count">COUNT</option>
                <option value="sum">SUM</option>
                <option value="avg">AVG</option>
                <option value="min">MIN</option>
                <option value="max">MAX</option>
              </select>
              {agg !== 'count' && (
                <select className="select" value={yCol} onChange={(e) => setYCol(e.target.value)}>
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
          {loading ? 'Loading…' : `${dataset?.rows.length ?? 0} sampled rows`}
        </span>
      </div>

      {series.length === 0 ? (
        <div className="empty-state" style={{ padding: 40 }}>
          <p>
            {chartType === 'histogram'
              ? 'Select a numeric column to render a histogram.'
              : 'No data available for the selected configuration.'}
          </p>
        </div>
      ) : (
        <svg viewBox={`0 0 ${svgW} ${svgH}`} style={{ width: '100%', maxHeight: 360, display: 'block' }}>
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
                  {formatNumber(Math.round(maxVal * t * 10) / 10)}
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
                points={series
                  .map((s, i) => {
                    const x = padL + (series.length === 1 ? plotW / 2 : (i / (series.length - 1)) * plotW);
                    const y = padT + plotH - (s.value / maxVal) * plotH;
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
              {series.map((s, i) => {
                const x = padL + (series.length === 1 ? plotW / 2 : (i / (series.length - 1)) * plotW);
                const y = padT + plotH - (s.value / maxVal) * plotH;
                return (
                  <g key={`${s.label}_${i}`}>
                    <circle cx={x} cy={y} r={3.5} fill="var(--accent)">
                      <title>
                        {s.label}: {formatNumber(s.value)}
                      </title>
                    </circle>
                    {(series.length <= 12 || i % Math.ceil(series.length / 10) === 0) && (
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
            series.map((s, i) => {
              const gap = 6;
              const bw = Math.max(6, (plotW - gap * (series.length - 1)) / series.length);
              const x = padL + i * (bw + gap);
              const bh = (s.value / maxVal) * plotH;
              const y = padT + plotH - bh;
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
                      {s.label}: {formatNumber(s.value)}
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
