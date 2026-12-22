import { isBlobCell, isTruncatedTextCell, type CellValue } from '@shared/db/types';
import { isWhole, planBins, simplify, type Numeric } from '@shared/db/histogram';
import { cellToNumber, cellToPlainString } from './format';

export type ChartType = 'bar' | 'line' | 'histogram';
export type Aggregate = 'count' | 'sum' | 'avg' | 'min' | 'max';

export interface ChartPoint {
  label: string;
  value: Numeric;
}

export interface ChartSeries {
  points: ChartPoint[];
  /** Before the limit of points for one chart. */
  totalPoints: number;
}

const MAX_POINTS: Record<ChartType, number> = { bar: 20, line: 50, histogram: 16 };

const lowest = <T extends Numeric>(values: T[]) => values.reduce((a, b) => (b < a ? b : a));
const highest = <T extends Numeric>(values: T[]) => values.reduce((a, b) => (b > a ? b : a));

function sum(values: Numeric[]): Numeric {
  const whole = simplify(values.filter(isWhole).reduce<bigint>((a, b) => a + BigInt(b), 0n));
  // Small parts would get lost one by one next to a large number, so add them first
  const rest = values.filter((v) => !isWhole(v)).reduce<number>((a, b) => a + Number(b), 0);
  return isWhole(rest) ? simplify(BigInt(whole) + BigInt(rest)) : Number(whole) + rest;
}

function average(values: Numeric[]): Numeric {
  const total = sum(values);
  if (typeof total === 'number') return total / values.length;
  const count = BigInt(values.length);
  if (total % count === 0n) return simplify(total / count);
  // 64 more bits, so it is only rounded once
  const scaled = Number((total << 64n) / count);
  return Number.isFinite(scaled) ? scaled / 2 ** 64 : Number(total / count);
}

/** Only numbers count, also in text such as '20', like in SQLite. A group without numbers has no value. */
const AGGREGATES: Record<Exclude<Aggregate, 'count'>, (values: Numeric[]) => Numeric> = {
  sum,
  avg: average,
  min: lowest,
  max: highest
};

function histogram(all: Numeric[]): ChartPoint[] {
  const values = all.filter((v) => typeof v === 'bigint' || Number.isFinite(v));
  if (values.length === 0) return [];
  const min = lowest(values);
  const max = highest(values);
  if (min === max) return [{ label: String(min), value: values.length }];

  const { starts, width } = planBins(min, max, values.length, MAX_POINTS.histogram);
  const counts = new Array<number>(starts.length).fill(0);
  for (const v of values) counts[starts.findLastIndex((start) => v >= start)]++;
  // Enough digits to tell two bins apart
  const digits = Math.min(20, Math.max(0, 1 - Math.floor(Math.log10(width))));
  return starts.map((start, i) => ({
    label: typeof start === 'bigint' ? String(start) : start.toFixed(digits),
    value: counts[i]
  }));
}

/** With 1,000 different values, 6 digits are the same for two of them in 3% of cases. */
const HASH_DIGITS = 10;

/** BLOBs and long texts can look the same, so their label has a part of the hash. */
function labelOf(cell: CellValue): string {
  if (cell === null) return '(NULL)';
  const text = cellToPlainString(cell);
  if (isBlobCell(cell)) return `#${cell.hash.slice(0, HASH_DIGITS)} ${text}`;
  if (isTruncatedTextCell(cell)) return `${text.slice(0, 60)}… #${cell.hash.slice(0, HASH_DIGITS)}`;
  return text;
}

interface Group {
  label: string;
  /** For line charts, so -10 comes before -2. */
  order: Numeric | null;
  rows: number;
  numbers: Numeric[];
}

const compare = (a: Numeric, b: Numeric) => (a < b ? -1 : a > b ? 1 : 0);

export function buildChartSeries(
  rows: CellValue[][],
  options: { type: ChartType; aggregate: Aggregate; x: number; y: number }
): ChartSeries {
  const { type, aggregate, x, y } = options;
  if (type === 'histogram') {
    const points = histogram(rows.map((r) => cellToNumber(r[x])).filter((n) => n !== null));
    return { points, totalPoints: points.length };
  }

  const groups = new Map<string, Group>();
  for (const row of rows) {
    const cell = row[x];
    // Different values can have the same label, such as NULL and '(NULL)'
    const key = typeof cell === 'number' ? String(cell) : JSON.stringify(cell);
    const group = groups.get(key) ?? { label: labelOf(cell), order: cellToNumber(cell), rows: 0, numbers: [] };
    group.rows++;
    const number = cellToNumber(row[y] ?? null);
    if (number !== null) group.numbers.push(number);
    groups.set(key, group);
  }
  const points: (ChartPoint & Pick<Group, 'order'>)[] = [];
  for (const { label, order, rows: count, numbers } of groups.values()) {
    if (aggregate === 'count') points.push({ label, order, value: count });
    else if (numbers.length > 0) {
      const value = AGGREGATES[aggregate](numbers);
      // Infinity minus Infinity is no number
      if (!Number.isNaN(value)) points.push({ label, order, value });
    }
  }
  points.sort(
    type === 'bar'
      ? (a, b) => compare(b.value, a.value)
      : (a, b) =>
          a.order !== null && b.order !== null
            ? compare(a.order, b.order)
            : a.label.localeCompare(b.label, undefined, { numeric: true })
  );
  return {
    points: points.slice(0, MAX_POINTS[type]).map(({ label, value }) => ({ label, value })),
    totalPoints: points.length
  };
}

/** The axis always has 0, so the size of a bar is honest. Only for drawing, so rounding is fine. */
export function chartRange(points: ChartPoint[]): { min: number; max: number } {
  const values = [0, ...points.map((p) => Number(p.value)).filter(Number.isFinite)];
  const min = lowest(values);
  const max = highest(values);
  return min === max ? { min: 0, max: 1 } : { min, max };
}
