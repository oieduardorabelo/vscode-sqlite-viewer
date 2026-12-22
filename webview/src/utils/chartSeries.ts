import { isBlobCell, isTruncatedTextCell, type CellValue } from '@shared/db/types';
import { cellToNumber, cellToPlainString } from './format';

export type ChartType = 'bar' | 'line' | 'histogram';
export type Aggregate = 'count' | 'sum' | 'avg' | 'min' | 'max';

export interface ChartPoint {
  label: string;
  value: number;
}

export interface ChartSeries {
  points: ChartPoint[];
  /** Before the limit of points for one chart. */
  totalPoints: number;
  /** The grid has only the start of BLOBs and long texts, so two of them can not be compared. */
  skippedRows: number;
}

const MAX_POINTS: Record<ChartType, number> = { bar: 20, line: 50, histogram: 16 };

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const lowest = (values: number[]) => values.reduce((a, b) => Math.min(a, b));
const highest = (values: number[]) => values.reduce((a, b) => Math.max(a, b));

/** Only numbers count, also in text such as '20', like in SQLite. A group without numbers has no value. */
const AGGREGATES: Record<Exclude<Aggregate, 'count'>, (values: number[]) => number> = {
  sum,
  avg: (values) => sum(values) / values.length,
  min: lowest,
  max: highest
};

function histogram(values: number[]): ChartPoint[] {
  if (values.length === 0) return [];
  const min = lowest(values);
  const max = highest(values);
  if (min === max) return [{ label: String(min), value: values.length }];
  const bins = Math.min(MAX_POINTS.histogram, Math.max(5, Math.ceil(Math.sqrt(values.length))));
  const width = (max - min) / bins;
  const counts = new Array<number>(bins).fill(0);
  for (const v of values) counts[Math.min(bins - 1, Math.floor((v - min) / width))]++;
  // Enough digits to tell two bins apart
  const digits = Math.min(20, Math.max(0, 1 - Math.floor(Math.log10(width))));
  return counts.map((value, i) => ({ label: (min + i * width).toFixed(digits), value }));
}

interface Group {
  label: string;
  /** For line charts, so -10 comes before -2. */
  order: number | null;
  rows: number;
  numbers: number[];
}

export function buildChartSeries(
  rows: CellValue[][],
  options: { type: ChartType; aggregate: Aggregate; x: number; y: number }
): ChartSeries {
  const { type, aggregate, x, y } = options;
  if (type === 'histogram') {
    const points = histogram(rows.map((r) => cellToNumber(r[x])).filter((n) => n !== null));
    return { points, totalPoints: points.length, skippedRows: 0 };
  }

  let skippedRows = 0;
  const groups = new Map<string, Group>();
  for (const row of rows) {
    if (isBlobCell(row[x]) || isTruncatedTextCell(row[x])) {
      skippedRows++;
      continue;
    }
    // Different values can have the same label, such as NULL and '(NULL)'
    const key = JSON.stringify(row[x]);
    const label = row[x] === null ? '(NULL)' : cellToPlainString(row[x]);
    const group = groups.get(key) ?? { label, order: cellToNumber(row[x]), rows: 0, numbers: [] };
    group.rows++;
    const number = cellToNumber(row[y] ?? null);
    if (number !== null) group.numbers.push(number);
    groups.set(key, group);
  }
  const points: (ChartPoint & Pick<Group, 'order'>)[] = [];
  for (const { label, order, rows: count, numbers } of groups.values()) {
    if (aggregate === 'count') points.push({ label, order, value: count });
    else if (numbers.length > 0) points.push({ label, order, value: AGGREGATES[aggregate](numbers) });
  }
  points.sort(
    type === 'bar'
      ? (a, b) => b.value - a.value
      : (a, b) =>
          a.order !== null && b.order !== null
            ? a.order - b.order
            : a.label.localeCompare(b.label, undefined, { numeric: true })
  );
  return {
    points: points.slice(0, MAX_POINTS[type]).map(({ label, value }) => ({ label, value })),
    totalPoints: points.length,
    skippedRows
  };
}

/** The axis always has 0, so the size of a bar is honest. */
export function chartRange(points: ChartPoint[]): { min: number; max: number } {
  const values = [0, ...points.map((p) => p.value)];
  const min = lowest(values);
  const max = highest(values);
  return min === max ? { min: 0, max: 1 } : { min, max };
}
