import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs, { type Database } from 'sql.js';
import { completeSql, type Completion } from '../src/db/sqlComplete';
import { SqliteService } from '../src/db/sqliteService';
import type { SchemaSnapshot } from '../src/db/types';

const DDL = `
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, "group" TEXT);
  CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL);
  CREATE TABLE "order items" (id INTEGER, order_id INTEGER, "unit price" REAL, "say ""hi""" TEXT);
  CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 10;
`;

describe('completeSql', () => {
  let schema: SchemaSnapshot;
  let db: Database;
  before(async () => {
    const SQL = await initSqlJs();
    db = new SQL.Database();
    db.run(DDL);
    const service = new SqliteService();
    await service.open({ main: db.export(), wal: null, journal: null }, 'x');
    schema = service.getSchema();
    service.dispose();
  });
  after(() => db.close());

  /** "|" is the cursor. */
  const complete = (text: string, asked = false): Completion | null =>
    completeSql(text.replace('|', ''), text.indexOf('|'), schema, asked);
  const labels = (text: string, asked = false) => complete(text, asked)?.items.map((i) => i.label) ?? null;
  const accept = (text: string, label: string): string => {
    const result = complete(text, true);
    const item = result?.items.find((i) => i.label === label);
    assert.ok(result && item, `"${label}" is not suggested for: ${text}. Got ${result?.items.map((i) => i.label)}`);
    const sql = text.replace('|', '');
    return sql.slice(0, result.from) + item.insert + sql.slice(result.to);
  };

  it('writes SQL that SQLite accepts', () => {
    const cases: [text: string, label: string, expected: string | null][] = [
      ['SELECT o.to| FROM orders o', 'total', 'SELECT o.total FROM orders o'],
      ['SELECT o.| FROM orders AS o', 'total', 'SELECT o.total FROM orders AS o'],
      ['SELECT * FROM cust|', 'customers', 'SELECT * FROM customers'],
      ['SELECT * FROM ord|', 'order items', 'SELECT * FROM "order items"'],
      ['SELECT * FROM "ord|', 'order items', 'SELECT * FROM "order items"'],
      ['SELECT * FROM "ord|"', 'order items', 'SELECT * FROM "order items"'],
      ['SELECT * FROM [ord|', 'order items', 'SELECT * FROM "order items"'],
      ['SELECT gr| FROM customers', 'group', 'SELECT "group" FROM customers'],
      ['SELECT i.uni| FROM "order items" i', 'unit price', 'SELECT i."unit price" FROM "order items" i'],
      ['SELECT "uni| FROM "order items"', 'unit price', 'SELECT "unit price" FROM "order items"'],
      ['SELECT say| FROM "order items"', 'say "hi"', 'SELECT "say ""hi""" FROM "order items"'],
      ['SELECT "order items".uni| FROM "order items"', 'unit price', 'SELECT "order items"."unit price" FROM "order items"'],
      ['SELECT * FROM orders o JOIN customers c ON c.i| = o.customer_id', 'id', 'SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id'],
      ['SELECT * FROM orders, cust|', 'customers', 'SELECT * FROM orders, customers'],
      ['SELECT tot|al FROM orders', 'total', 'SELECT total FROM orders'],
      ['SELECT * FROM main.big|', 'big_orders', 'SELECT * FROM main.big_orders'],
      ['SELECT b.to| FROM big_orders b', 'total', 'SELECT b.total FROM big_orders b'],
      ['SELECT * FROM orders WHERE customer_id IN (SELECT na| FROM customers)', 'name', 'SELECT * FROM orders WHERE customer_id IN (SELECT name FROM customers)'],
      ['SELECT (SELECT max(o.to|) FROM orders o WHERE o.customer_id = c.id) FROM customers c', 'total', 'SELECT (SELECT max(o.total) FROM orders o WHERE o.customer_id = c.id) FROM customers c'],
      ['WITH big AS (SELECT id AS big_id, total FROM orders) SELECT big| FROM big', 'big_id', 'WITH big AS (SELECT id AS big_id, total FROM orders) SELECT big_id FROM big'],
      ['WITH big AS (SELECT * FROM orders) SELECT b.cu| FROM big b', 'customer_id', 'WITH big AS (SELECT * FROM orders) SELECT b.customer_id FROM big b'],
      ['WITH n(nr) AS (SELECT 1) SELECT * FROM n WHERE n|', 'nr', 'WITH n(nr) AS (SELECT 1) SELECT * FROM n WHERE nr'],
      ['SELECT s.t| FROM (SELECT sum(total) AS t_sum FROM orders) s', 't_sum', 'SELECT s.t_sum FROM (SELECT sum(total) AS t_sum FROM orders) s'],
      ['SELECT name FROM customers UNION SELECT to| FROM orders', 'total', 'SELECT name FROM customers UNION SELECT total FROM orders'],
      ['SELECT "unit| price" FROM "order items"', 'unit price', 'SELECT "unit price" FROM "order items"'],
      ['SELECT cou|(*) FROM orders', 'count', 'SELECT count(*) FROM orders'],
      ['WITH orders AS (SELECT name FROM customers) SELECT o.to| FROM main.orders o', 'total', 'WITH orders AS (SELECT name FROM customers) SELECT o.total FROM main.orders o'],
      ['SELECT s.t| FROM (SELECT count(*) total2, o.total FROM orders o) s', 'total2', 'SELECT s.total2 FROM (SELECT count(*) total2, o.total FROM orders o) s'],
      ['SELECT * FROM orders o wh|', 'where', null],
      ['SELECT 1; SELECT to| FROM orders; SELECT name FROM customers', 'total', 'SELECT 1; SELECT total FROM orders; SELECT name FROM customers']
    ];
    for (const [text, label, expected] of cases) {
      const sql = accept(text, label);
      if (expected === null) continue;
      assert.equal(sql, expected);
      assert.doesNotThrow(() => db.exec(expected), expected);
    }
  });

  it('adds the table name when two tables have the column', () => {
    const text = 'SELECT i| FROM orders o JOIN customers c ON c.id = o.customer_id';
    const inserts = complete(text)!.items.filter((i) => i.label === 'id').map((i) => i.insert);
    assert.deepEqual(inserts, ['o.id', 'c.id']);
  });

  it('puts columns of the query first, and only shows tables after FROM', () => {
    assert.equal(labels('SELECT * FROM orders WHERE t|')![0], 'total');
    assert.ok(!labels('SELECT * FROM orders WHERE n|')!.includes('name'));
    assert.deepEqual(labels('SELECT * FROM |', true), ['customers', 'order items', 'orders', 'big_orders']);
    assert.deepEqual(labels('SELECT o.| FROM orders o'), ['id', 'customer_id', 'total']);
  });

  it('writes keywords in the case that you type', () => {
    assert.ok(labels('sel|')!.includes('select'));
    assert.ok(labels('SEL|')!.includes('SELECT'));
    assert.ok(labels('SELECT * FROM orders WHERE total IS N|')!.includes('NOT'));
  });

  it('stays closed when it can not help', () => {
    for (const text of [
      '|',
      'SELECT |',
      "SELECT 'to|' FROM orders",
      "SELECT 'to|",
      'SELECT 1 -- to|',
      'SELECT /* to| */ 1',
      'SELECT 12| FROM orders',
      'SELECT total AS to| FROM orders',
      'SELECT total| FROM orders',
      'SELECT "total"| FROM orders',
      'SELECT zzz.| FROM orders',
      'SELECT orders.to| FROM orders o',
      'SELECT s.to| FROM (SELECT id + total FROM orders) s',
      'SELECT * FROM orders o|',
      'SELECT * FROM orders o WHERE EXISTS (SELECT 1 FROM customers o WHERE customer_|)',
      'SELECT xyzxyz| FROM orders'
    ]) {
      assert.equal(complete(text), null, text);
    }
  });

  it('stays fast on large schemas and long SQL', () => {
    const fast = (name: string, sql: string, use = schema) => {
      const start = performance.now();
      completeSql(sql.replace('|', ''), sql.indexOf('|'), use);
      const ms = performance.now() - start;
      // Real time is under 20 ms, but a busy CI machine can stop for a second. The slow versions took minutes
      assert.ok(ms < 10_000, `${name}: ${ms} ms`);
    };
    const tables = Array.from({ length: 5000 }, (_, i) => ({ ...schema.tables[0], name: `t${i}` }));
    fast('tables', 'SELECT * FROM t|', { ...schema, tables });
    fast('strings', `SELECT ${"'a',".repeat(50_000)}s|`);
    fast('nesting', `SELECT ${'('.repeat(50_000)}s|`);
    const doubles = Array.from({ length: 40 }, (_, i) => `c${i + 1} AS (SELECT *, * FROM c${i})`);
    fast('columns', `WITH c0 AS (SELECT * FROM orders), ${doubles.join(', ')} SELECT x.| FROM c40 x`);
  });

  it('never fails on unfinished SQL', () => {
    const sql = `WITH a(x) AS (SELECT "na FROM [ord), b AS ( SELECT * FROM orders o JOIN ("order items" i) ON (o.) ; ' -- "`;
    for (let end = 0; end <= sql.length; end++) {
      for (const cursor of [0, Math.floor(end / 2), end]) completeSql(sql.slice(0, end), cursor, schema, true);
    }
  });
});
