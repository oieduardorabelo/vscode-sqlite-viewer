import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TableInfo } from '../src/db/types';
import { buildChartSeries, chartRange } from '../webview/src/utils/chartSeries';
import { formatCount, formatNumber } from '../webview/src/utils/format';
import { moveInGrid } from '../webview/src/utils/gridKeys';
import { applySavedPositions, computeErLayout } from '../webview/src/utils/layout';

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
    const blob = { kind: 'blob' as const, byteLength: 99, hexPreview: '01' };
    const { points, skippedRows } = buildChartSeries([[null], ['(NULL)'], [blob], [blob]], {
      type: 'bar', aggregate: 'count', x: 0, y: 0
    });
    assert.deepEqual(points.map((p) => p.value), [1, 1]);
    assert.equal(skippedRows, 2);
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
    assert.equal(points.reduce((n, p) => n + p.value, 0), 30);
  });
});

describe('numbers as text', () => {
  it('does not show a small number as 0', () => {
    assert.equal(formatNumber(0.00001234), 0.00001234.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
    assert.notEqual(formatNumber(-0.00001), '0');
    assert.equal(formatNumber(0), '0');
  });
  it('has the right plural', () => {
    assert.deepEqual([0, 1, 2].map((n) => formatCount(n, 'row')), ['0 rows', '1 row', '2 rows']);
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
