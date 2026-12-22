import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TableInfo } from '../src/db/types';
import { buildChartSeries, chartRange } from '../webview/src/utils/chartSeries';
import { formatCount, formatExact, formatNumber } from '../webview/src/utils/format';
import { moveInGrid } from '../webview/src/utils/gridKeys';
import { applySavedPositions, computeErLayout, separateCards } from '../webview/src/utils/layout';

const table = (name: string, parents: string[] = []) =>
  ({ name, columns: [{}, {}], foreignKeys: parents.map((toTable) => ({ toTable })) }) as unknown as TableInfo;

describe('saved ER layout', () => {
  const tables = [table('users'), table('orders', ['users']), table('logs')];
  const automatic = computeErLayout(tables, false);

  it('keeps saved places, and puts new tables below them', () => {
    const saved = { users: { x: 500, y: 10 }, orders: { x: -40, y: 300 }, dropped: { x: 1, y: 1 } };
    const result = applySavedPositions(automatic, saved);
    assert.deepEqual(Object.keys(result).sort(), ['logs', 'orders', 'users']);
    assert.deepEqual([result.users.x, result.users.y], [500, 10]);
    assert.ok(result.logs.y >= result.orders.y + result.orders.height);
  });

  it('has no covered cards after compact cards grow', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => table(n));
    const compact = computeErLayout(names, true);
    const grown = separateCards(applySavedPositions(computeErLayout(names, false), compact));
    const cards = Object.values(grown);
    for (const [i, a] of cards.entries())
      for (const b of cards.slice(i + 1))
        assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height);
    assert.deepEqual(separateCards(grown), grown, 'cards with enough space stay');
  });

  it('uses the automatic layout when nothing is saved', () => {
    assert.equal(applySavedPositions(automatic, {}), automatic);
    // A table with a name of Object.prototype is not "saved"
    const odd = computeErLayout([table('constructor')], false);
    assert.equal(applySavedPositions(odd, {}), odd);
    const both = computeErLayout([table('constructor'), table('users')], false);
    const placed = applySavedPositions(both, { users: { x: 0, y: 0 } });
    assert.deepEqual(Object.keys(placed).sort(), ['constructor', 'users']);
  });
});

describe('chart data', () => {
  const rows = [['a', -5], ['a', 3], ['b', null], ['b', ''], ['c', 0.004]] as (string | number | null)[][];
  const series = (aggregate: 'count' | 'sum' | 'avg' | 'min' | 'max') =>
    buildChartSeries(rows, { type: 'bar', aggregate, x: 0, y: 1 }).points.map((p) => [p.label, p.value]);

  it('has no value for a group without numbers, and does not round small ones', () => {
    assert.deepEqual(series('avg'), [['c', 0.004], ['a', -1]]);
    assert.deepEqual(series('min'), [['c', 0.004], ['a', -5]]);
    assert.deepEqual(series('count'), [['a', 2], ['b', 2], ['c', 1]]);
  });

  it('keeps values apart that look the same', () => {
    const blob = (hash: string) => ({ kind: 'blob' as const, byteLength: 99, hexPreview: '01', hash });
    const text = (hash: string) => ({ kind: 'text_truncated' as const, preview: 'same', totalLength: 3000, hash });
    const cells = [null, '(NULL)', blob('a1'), blob('b2'), blob('b2'), text('c3'), text('d4')];
    const { points } = buildChartSeries(cells.map((c) => [c]), { type: 'bar', aggregate: 'count', x: 0, y: 0 });
    assert.deepEqual(points.map((p) => p.value), [2, 1, 1, 1, 1, 1]);
    assert.equal(new Set(points.map((p) => p.label)).size, 5, 'only NULL and its text have the same label');
  });

  it('keeps all digits of large integers', () => {
    const big = (digits: string) => ({ kind: 'bigint' as const, digits });
    const cells = [['a', big('9007199254740993')], ['a', '9007199254740995'], ['a', 1]] as [string, never][];
    const value = (aggregate: 'sum' | 'min' | 'max') =>
      buildChartSeries(cells, { type: 'bar', aggregate, x: 0, y: 1 }).points[0].value;
    assert.equal(value('sum'), 18014398509481989n);
    assert.equal(value('max'), 9007199254740995n);
    assert.equal(value('min'), 1);
    const third = [['a', big('9007199254740993')], ['a', 0], ['a', 0]] as [string, never][];
    assert.equal(buildChartSeries(third, { type: 'bar', aggregate: 'avg', x: 0, y: 1 }).points[0].value, 3002399751580331);
    assert.equal(formatNumber(value('max')), 9007199254740995n.toLocaleString());

    const near = ['9007199254740993', '9007199254740995', '9007199254740995'].map((d) => [big(d)]);
    assert.deepEqual(buildChartSeries(near, { type: 'histogram', aggregate: 'count', x: 0, y: 0 }).points, [
      { label: '9007199254740993', value: 1 },
      { label: '9007199254740994', value: 0 },
      { label: '9007199254740995', value: 2 }
    ]);
  });

  it('does not lose small parts of a sum, or digits of an average', () => {
    const value = (cells: unknown[], aggregate: 'sum' | 'avg') =>
      buildChartSeries(cells.map((c) => ['a', c]) as [string, never][], { type: 'bar', aggregate, x: 0, y: 1 }).points[0].value;
    const big = (digits: string) => ({ kind: 'bigint', digits });
    assert.equal(value([big('9007199254740992'), 0.5, 0.5, 0.5, 0.5], 'sum'), 9007199254740994n);
    assert.equal(value([big('9007199254740993'), big('9007199254740993')], 'avg'), 9007199254740993n);
    assert.equal(value([big('9007199254740993'), big('9007199254740994')], 'avg'), 9007199254740994);
    assert.equal(value([big('-9007199254740993'), big('-9007199254740994')], 'avg'), -9007199254740994);
    assert.equal(value([1e308, 1e307, 1], 'avg'), 1.1e308 / 3);
    assert.equal(value([1, 2], 'avg'), 1.5);
    const edge = [big('-9007199254740993'), 0.5].map((c) => [c]) as never[][];
    const { points } = buildChartSeries(edge, { type: 'histogram', aggregate: 'count', x: 0, y: 0 });
    assert.deepEqual([points[0].value, points.at(-1)?.value], [1, 1]);
  });

  it('does not read text such as 0x10 as a number', () => {
    const rows = [['a', '0x10'], ['a', ' 2.5 '], ['a', '1e1'], ['a', 'x']];
    const huge = buildChartSeries([[0], ['1'.repeat(400)], ['9'.repeat(30)]], { type: 'histogram', aggregate: 'count', x: 0, y: 0 });
    assert.equal(huge.points.reduce((n, p) => n + Number(p.value), 0), 2, 'Infinity has no bin');
    const mixed = [['a', { kind: 'bigint' as const, digits: '9007199254740993' }], ['a', { kind: 'bigint' as const, digits: '-9007199254740992' }], ['a', 0.5]] as [string, never][];
    assert.equal(buildChartSeries(mixed, { type: 'bar', aggregate: 'sum', x: 0, y: 1 }).points[0].value, 1.5);
    assert.equal(buildChartSeries(rows, { type: 'bar', aggregate: 'sum', x: 0, y: 1 }).points[0].value, 12.5);
  });

  it('sorts a line by number', () => {
    const { points } = buildChartSeries([[-2], [5], [-10]], { type: 'line', aggregate: 'count', x: 0, y: 0 });
    assert.deepEqual(points.map((p) => p.label), ['-10', '-2', '5']);
  });

  it('has 0 in the range, also for negative values', () => {
    assert.deepEqual(chartRange([{ label: 'a', value: -5 }, { label: 'b', value: -2 }]), { min: -5, max: 0 });
    assert.deepEqual(chartRange([{ label: 'a', value: 0.004 }]), { min: 0, max: 0.004 });
    assert.deepEqual(chartRange([]), { min: 0, max: 1 });
  });

  it('says when it does not show all groups', () => {
    const many = Array.from({ length: 30 }, (_, i) => [`k${i}`, i]);
    const result = buildChartSeries(many, { type: 'bar', aggregate: 'sum', x: 0, y: 1 });
    assert.deepEqual([result.points.length, result.totalPoints], [20, 30]);
  });

  it('has different labels for bins of small numbers', () => {
    const small = Array.from({ length: 30 }, (_, i) => [0.01 + i / 10000]);
    const { points } = buildChartSeries(small, { type: 'histogram', aggregate: 'count', x: 0, y: 0 });
    assert.equal(new Set(points.map((p) => p.label)).size, points.length);
    assert.equal(points.reduce((n, p) => n + Number(p.value), 0), 30);
  });
});

describe('numbers as text', () => {
  it('does not show a small number as 0', () => {
    assert.equal(formatNumber(0.00001234), 0.00001234.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
    assert.notEqual(formatNumber(-0.00001), '0');
    assert.equal(formatNumber(0), (0).toLocaleString());
    const exact = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 10 });
    for (const n of [1.00001, 0.123456789, 5411.76]) assert.equal(formatExact(n), exact(n));
    assert.equal(formatExact(0.1 + 0.2), exact(0.3));
  });
  it('has the right plural', () => {
    assert.deepEqual([0, 1, 2].map((n) => formatCount(n, 'row')), [`${(0).toLocaleString()} rows`, `${(1).toLocaleString()} row`, `${(2).toLocaleString()} rows`]);
  });
});

describe('moveInGrid', () => {
  const press = (key: string, active: { row: number; col: number } | null, ctrlKey = false) =>
    moveInGrid({ key, ctrlKey, metaKey: false, altKey: false, shiftKey: false }, active, { rows: 3, cols: 4 });

  it('moves, and stops at the edges', () => {
    assert.deepEqual(press('ArrowDown', null), { row: 0, col: 0 });
    assert.deepEqual(press('ArrowDown', { row: 2, col: 1 }), { row: 2, col: 1 });
    assert.deepEqual(press('ArrowRight', { row: 1, col: 1 }), { row: 1, col: 2 });
    assert.deepEqual(press('End', { row: 1, col: 1 }), { row: 1, col: 3 });
    assert.deepEqual(press('End', { row: 1, col: 1 }, true), { row: 2, col: 3 });
    assert.deepEqual(press('Home', { row: 1, col: 1 }, true), { row: 0, col: 0 });
    assert.deepEqual(press('End', null, true), { row: 2, col: 3 });
    assert.equal(press('x', { row: 1, col: 1 }), null);
  });
});
