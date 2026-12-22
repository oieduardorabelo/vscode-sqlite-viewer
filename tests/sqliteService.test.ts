import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import initSqlJs from 'sql.js';
import type { PlanStep } from '../src/db/queryPlan';
import { SqliteService } from '../src/db/sqliteService';
import { getForeignKeyJump } from '../src/db/foreignKeys';
import { buildSelectSql, buildWhereClause } from '../src/db/sqlUtils';
import { isBlobCell, isTruncatedTextCell, type CellValue, type ExportFormat, type ExportRequest } from '../src/db/types';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAK0lEQVR4nGNg+M8ABYwMDAwMjIyMjAwMDIyMjIyMDAYGDAYGDAYGAwAAAP//AwBGqQERAAAAAElFTkSuQmCC',
  'base64'
);

async function openSql(sql: string): Promise<SqliteService> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run(sql);
  const bytes = db.export();
  db.close();
  const service = new SqliteService();
  await service.open({ main: bytes, wal: null, journal: null }, 'test.sqlite');
  return service;
}

function exportText(service: SqliteService, request: ExportRequest, format: ExportFormat): string {
  return [...service.exportChunks(request, format)].join('');
}

async function createTestDbBytes(): Promise<Uint8Array> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE authors (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );
    CREATE TABLE books (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      author_id INTEGER NOT NULL REFERENCES authors(id),
      price REAL,
      pages INTEGER,
      summary TEXT,
      cover BLOB
    );
    CREATE TABLE kv_store (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX idx_books_author ON books(author_id);
    CREATE VIEW book_catalog AS
      SELECT b.id, b.title, a.name AS author, b.price
      FROM books b JOIN authors a ON a.id = b.author_id;
    CREATE TRIGGER trg_kv_noop AFTER INSERT ON kv_store BEGIN SELECT 1; END;
  `);

  db.run(`INSERT INTO authors (id, name) VALUES (1, 'Ada'), (2, 'Grace'), (3, 'Alan');`);
  const longText = 'Lorem ipsum '.repeat(260); // > 2000 chars
  const stmt = db.prepare(
    `INSERT INTO books (id, title, author_id, price, pages, summary, cover) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run([1, 'Alpha Notes', 1, 10, 100, longText, TINY_PNG]);
  stmt.run([2, 'Beta Systems', 1, 20, 200, 'Short summary', null]);
  stmt.run([3, 'Gamma Logic', 2, 30, 300, null, new Uint8Array([1, 2, 3, 4])]);
  stmt.run([4, 'Delta Code', 3, 40, 400, '{"topic":"compilers"}', null]);
  stmt.run([5, 'Epsilon DB', 2, null, 500, 'SQLite deep dive', null]);
  stmt.free();

  db.run(`INSERT INTO kv_store VALUES ('mode', 'readonly'), ('version', '1');`);

  const bytes = db.export();
  db.close();
  return bytes;
}

describe('SqliteService integration', () => {
  const service = new SqliteService();

  before(async () => {
    const bytes = await createTestDbBytes();
    await service.open({ main: bytes, wal: null, journal: null }, 'test.sqlite');
  });

  after(() => {
    service.dispose();
  });

  it('introspects schema tables, views, indexes, triggers, FKs, and metadata', () => {
    const schema = service.getSchema();
    assert.equal(schema.metadata.fileName, 'test.sqlite');
    assert.equal(schema.metadata.walPages, 0);
    assert.equal(schema.metadata.tableCount, 3);
    assert.equal(schema.metadata.viewCount, 1);
    assert.equal(schema.metadata.indexCount, 1);
    assert.equal(schema.metadata.triggerCount, 1);

    const books = schema.tables.find((t) => t.name === 'books')!;
    assert.equal(books.rowCount, 5);
    assert.equal(books.foreignKeys.length, 1);
    assert.equal(books.foreignKeys[0].toTable, 'authors');
    assert.equal(books.columns.find((c) => c.name === 'author_id')?.isForeignKey, true);

    const kv = schema.tables.find((t) => t.name === 'kv_store')!;
    assert.equal(kv.withoutRowId, true);
    assert.equal(kv.rowCount, 2);
  });

  it('paginates, sorts, searches, and filters rows accurately', () => {
    const page1 = service.getRows({
      table: 'books',
      page: 1,
      pageSize: 2,
      sort: { column: 'pages', direction: 'desc' }
    });
    assert.equal(page1.totalRows, 5);
    assert.equal(page1.rows.length, 2);
    assert.equal(page1.rows[0][1], 'Epsilon DB');
    assert.equal(page1.rows[1][1], 'Delta Code');

    const filtered = service.getRows({
      table: 'books',
      page: 1,
      pageSize: 10,
      filters: [
        { id: 'f1', column: 'price', op: 'gte', value: '20' },
        { id: 'f2', column: 'summary', op: 'is_not_null', value: '' }
      ]
    });
    assert.equal(filtered.filteredRows, 2);

    const searched = service.getRows({
      table: 'books',
      page: 1,
      pageSize: 10,
      search: 'Gamma'
    });
    assert.equal(searched.filteredRows, 1);
    assert.equal(searched.rows[0][1], 'Gamma Logic');
  });

  it('truncates long text & wraps BLOBs in grid rows, then loads full values on demand', () => {
    const res = service.getRows({
      table: 'books',
      page: 1,
      pageSize: 5,
      sort: { column: 'id', direction: 'asc' }
    });

    const summaryCell = res.rows[0][5];
    assert.equal(isTruncatedTextCell(summaryCell), true);
    if (isTruncatedTextCell(summaryCell)) {
      assert.ok(summaryCell.totalLength > 2000);
    }

    const coverCell = res.rows[0][6];
    assert.equal(isBlobCell(coverCell), true);
    if (isBlobCell(coverCell)) {
      assert.equal(coverCell.mime, 'image/png');
      assert.equal(coverCell.byteLength, TINY_PNG.byteLength);
    }

    const fullText = service.getCellDetail({
      source: 'table',
      table: 'books',
      column: 'summary',
      rowOffset: 0,
      sort: { column: 'id', direction: 'asc' }
    });
    assert.equal(fullText.kind, 'text');
    assert.ok((fullText.text?.length ?? 0) > 2000);

    const fullBlob = service.getCellDetail({
      source: 'table',
      table: 'books',
      column: 'cover',
      rowOffset: 0,
      sort: { column: 'id', direction: 'asc' }
    });
    assert.equal(fullBlob.kind, 'blob');
    assert.equal(fullBlob.mime, 'image/png');
    assert.ok(fullBlob.base64 && fullBlob.base64.length > 0);
    assert.ok(fullBlob.hex && fullBlob.hex.includes('89 50 4E 47'));
  });

  it('executes read-only SQL queries and rejects mutating queries', () => {
    const ok = service.executeQuery('SELECT title, author FROM book_catalog ORDER BY id LIMIT 2;');
    assert.equal(ok.rowCount, 2);
    assert.deepEqual(ok.columns, ['title', 'author']);
    assert.deepEqual(ok.rows[0], ['Alpha Notes', 'Ada']);

    assert.throws(() => service.executeQuery('DELETE FROM books;'), /Read-only mode blocks/);
    assert.throws(() => service.executeQuery('DROP TABLE authors;'), /Read-only mode blocks/);
  });

  it('computes column stats including median, nulls, distinct, and histograms', () => {
    const price = service.getColumnStats('books', 'price');
    assert.equal(price.totalRows, 5);
    assert.equal(price.inferredKind, 'numeric');
    assert.equal(price.nullCount, 1);
    assert.equal(price.nonNullCount, 4);
    assert.equal(price.numeric?.min, 10);
    assert.equal(price.numeric?.max, 40);
    assert.equal(price.numeric?.avg, 25);
    assert.equal(price.numeric?.median, 25);
    assert.equal(price.numeric?.sum, 100);
    assert.ok((price.numeric?.histogram.length ?? 0) >= 4);

    const pages = service.getColumnStats('books', 'pages');
    assert.equal(pages.numeric?.median, 300);

    const title = service.getColumnStats('books', 'title');
    assert.equal(title.inferredKind, 'text');
    assert.equal(title.distinctCount, 5);
    assert.ok((title.topValues.length ?? 0) === 5);
  });

  it('exports tables and queries to CSV and JSON', () => {
    const csv = exportText(
      service,
      { source: 'table', table: 'kv_store', sort: { column: 'k', direction: 'asc' } },
      'csv'
    );
    assert.equal(csv, 'k,v\r\nmode,readonly\r\nversion,1');

    const special = `SELECT 'hello, "world"' AS note, x'ABCD' AS raw, NULL AS empty`;
    assert.equal(
      exportText(service, { source: 'query', sql: special }, 'csv'),
      'note,raw,empty\r\n"hello, ""world""",x\'ABCD\','
    );
    const [row] = JSON.parse(exportText(service, { source: 'query', sql: special }, 'json'));
    assert.deepEqual(row, {
      note: 'hello, "world"',
      raw: { __blob: true, byteLength: 2, base64: 'q80=' },
      empty: null
    });

    const none = { source: 'query', sql: 'SELECT id FROM books WHERE 0' } as const;
    assert.deepEqual(JSON.parse(exportText(service, none, 'json')), []);
  });

  it('exports every row of a query, and both columns with the same name', () => {
    const many = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60000)
      SELECT i FROM n`;
    assert.equal(exportText(service, { source: 'query', sql: many }, 'csv').split('\r\n').length, 60001);

    const join = 'SELECT a.id, b.id FROM authors a JOIN books b ON b.id = 5 WHERE a.id = 2';
    assert.deepEqual(JSON.parse(exportText(service, { source: 'query', sql: join }, 'json')), [
      { id: 2, id_2: 5 }
    ]);
    assert.deepEqual(service.executeQuery(join).columns, ['id', 'id_2']);
  });

  it('loads the full value of the same row that the grid shows', async () => {
    // An index on "v" makes SQLite read "SELECT v" in index order, not in table order
    const db = await openSql(`
      CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);
      CREATE INDEX t_v ON t(v);
      INSERT INTO t (v) VALUES ('z'), ('a'), ('m');
    `);
    const { rows } = db.getRows({ table: 't', page: 1, pageSize: 10 });
    rows.forEach((row, rowIndex) => {
      const detail = db.getCellDetail({ source: 'table', table: 't', column: 'v', rowOffset: rowIndex });
      assert.equal(detail.text, row[1]);
    });
    db.dispose();
  });

  it('keeps all digits of large integers', async () => {
    const db = await openSql(`
      CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER);
      INSERT INTO t (v) VALUES (9007199254740993), (-9223372036854775808), (7);
    `);
    const { rows } = db.getRows({ table: 't', page: 1, pageSize: 10 });
    assert.deepEqual(rows.map((r) => r[1]), [
      { kind: 'bigint', digits: '9007199254740993' },
      { kind: 'bigint', digits: '-9223372036854775808' },
      7
    ]);
    const found = db.getRows({
      table: 't',
      page: 1,
      pageSize: 10,
      filters: [{ column: 'v', id: 'f', op: 'equals', value: '9007199254740993' }]
    });
    assert.equal(found.filteredRows, 1);
    const { numeric } = db.getColumnStats('t', 'v');
    assert.deepEqual(numeric?.max, { kind: 'bigint', digits: '9007199254740993' });
    assert.match(exportText(db, { source: 'table', table: 't' }, 'csv'), /9007199254740993/);
    db.dispose();
  });

  it('has stats when the integer sum is too large for SQLite', async () => {
    const db = await openSql(`
      CREATE TABLE t (v INTEGER);
      INSERT INTO t VALUES (9223372036854775807), (9223372036854775807);
    `);
    assert.equal(db.getColumnStats('t', 'v').numeric!.sum, 18446744073709551614);
    db.dispose();
  });

  it('filters text with leading zeros exactly', async () => {
    const db = await openSql(`
      CREATE TABLE t (v TEXT);
      INSERT INTO t VALUES ('09007199254740993'), ('9007199254740993');
    `);
    for (const value of ['09007199254740993', '9007199254740993']) {
      const res = db.getRows({
        table: 't',
        page: 1,
        pageSize: 10,
        filters: [{ id: 'f', column: 'v', op: 'equals', value }]
      });
      assert.deepEqual(res.rows, [[value]]);
    }
    db.dispose();
  });

  it('exports text with unusual line breaks to JSON unchanged', () => {
    const sql = "SELECT 'a' || char(8232) || 'b' || char(10) || 'c' AS v UNION ALL SELECT 'd'";
    assert.deepEqual(JSON.parse(exportText(service, { source: 'query', sql }, 'json')), [
      { v: 'a\u2028b\nc' },
      { v: 'd' }
    ]);
  });

  it('exports SQL that gives the same table back', async () => {
    const setup = `
      CREATE TABLE "odd ""name""" (
        id INTEGER PRIMARY KEY, i INTEGER, r REAL, t TEXT, b BLOB, anything,
        twice INTEGER GENERATED ALWAYS AS (i * 2) STORED
      );
      INSERT INTO "odd ""name""" (i, r, t, b, anything) VALUES
        (9223372036854775807, 10.0, 'it''s; -- ok' || char(10) || 'line "2"', x'00FF', 10.0),
        (-9223372036854775808, 0.1, '001', x'', 10),
        (NULL, 1.7976931348623157e308, '', NULL, '10'),
        (0, 9e999, 'zażółć 🎉', x'41', -9e999),
        (-5, 5e-324, NULL, NULL, 1e21),
        (1, -0.30000000000000004, char(65, 0, 39, 0), NULL, x'10');
      CREATE UNIQUE INDEX "i x" ON "odd ""name""\" (id, t);
      CREATE VIEW v AS SELECT id, t AS "a b" FROM "odd ""name""";
    `;
    const db = await openSql(setup);
    const original = new DatabaseSync(':memory:');
    original.exec(setup);
    const dump = (from: DatabaseSync, table: string, columns: string[]) =>
      from.prepare(`SELECT ${columns.map((c, i) => `typeof(${c}) AS t${i}, quote(${c}) AS q${i}, hex(${c}) AS h${i}`).join(', ')} FROM ${table} ORDER BY id`).all();

    const imported = new DatabaseSync(':memory:');
    const exported = exportText(db, { source: 'table', table: 'odd "name"' }, 'sql');
    imported.exec(exported);
    // Again into the same database: tables exist, rows with the same key do not repeat
    assert.throws(() => imported.exec(exported), /UNIQUE/);
    imported.exec('ROLLBACK');
    const columns = ['id', 'i', 'r', 't', 'b', 'anything', 'twice'];
    const name = '"odd ""name"""';
    assert.deepEqual(dump(imported, name, columns), dump(original, name, columns));
    const ddl = (from: DatabaseSync) => from.prepare(`SELECT sql FROM sqlite_master WHERE type <> 'view'`).all();
    assert.deepEqual(ddl(imported), ddl(original));

    imported.exec(exportText(db, { source: 'table', table: 'v' }, 'sql'));
    assert.deepEqual(dump(imported, 'v', ['id', '"a b"']), dump(original, 'v', ['id', '"a b"']));
    imported.exec(exportText(db, { source: 'query', sql: 'SELECT id, r AS id, anything FROM "odd ""name"""' }, 'sql'));
    assert.deepEqual(
      dump(imported, 'query_result', ['id', 'id_2', 'anything']),
      dump(original, name, ['id', 'r', 'anything'])
    );
    db.dispose();
    original.close();
    imported.close();
  });

  it('has the same stats as SQLite, without rounding', async () => {
    const db = await openSql(`
      CREATE TABLE n (small REAL, big INTEGER, inf REAL, huge INTEGER);
      INSERT INTO n VALUES (0.00001, 9007199254740993, 9e999, 9223372036854775807),
        (0.00002, 9007199254740995, 1.0, 9223372036854775807), (0.00003, 9007199254740997, 2.0, 1);
    `);
    const [small, big, inf, huge] = ['small', 'big', 'inf', 'huge'].map((c) => db.getColumnStats('n', c).numeric!);
    const digits = (d: string) => ({ kind: 'bigint', digits: d });
    assert.deepEqual([small.min, small.median, small.max], [0.00001, 0.00002, 0.00003]);
    assert.ok(Math.abs(small.avg - 0.00002) < 1e-15 && Math.abs(Number(small.sum) - 0.00006) < 1e-15);
    assert.equal(new Set(small.histogram.map((b) => b.label)).size, small.histogram.length);
    assert.deepEqual([big.min, big.median, big.max], ['9007199254740993', '9007199254740995', '9007199254740997'].map(digits));
    assert.deepEqual(big.histogram.map((b) => [b.label, b.count]).filter(([, n]) => n), [['9007199254740993', 1], ['9007199254740995', 1], ['9007199254740997', 1]]);
    assert.equal(huge.histogram.reduce((n, b) => n + b.count, 0), 3);
    assert.deepEqual(big.sum, digits('27021597764222985'));
    assert.deepEqual([inf.max, inf.sum, inf.median, inf.histogram], [Infinity, Infinity, 2, []]);
    const mixed = await openSql('CREATE TABLE m (v, r); INSERT INTO m VALUES (-9007199254740991, 999999999999999.9), (9007199254740993, 999999999999999.9);');
    assert.equal(mixed.getColumnStats('m', 'v').numeric!.median, 1);
    assert.equal(mixed.getColumnStats('m', 'r').numeric!.max, 999999999999999.9);
    mixed.dispose();
    // More than 64 bits: the nearest real number, like TOTAL()
    assert.equal(huge.sum, 18446744073709551615);
    db.dispose();
  });

  it('exports the rowid of a full-text table', async () => {
    const db = await openSql(`
      CREATE VIRTUAL TABLE notes USING /* x */ fts4(rowid, body);
      INSERT INTO notes (docid, rowid, body) VALUES (42, 1, 'first'), (7, 2, 'second');
    `);
    const imported = new DatabaseSync(':memory:');
    imported.exec(exportText(db, { source: 'table', table: 'notes' }, 'sql'));
    assert.deepEqual(
      imported.prepare("SELECT docid AS id FROM notes WHERE notes MATCH 'first'").all().map((r) => r.id),
      [42]
    );
    imported.close();
    db.dispose();
  });

  it('finds full-text tables with comment marks in the name', async () => {
    for (const name of ['docs--en', 'a /* b', "it's", 'x USING rtree']) {
      const db = await openSql(`
        CREATE VIRTUAL TABLE "${name}" USING"fts4"(body);
        INSERT INTO "${name}" (docid, body) VALUES (42, 'first');
      `);
      const sql = exportText(db, { source: 'table', table: name }, 'sql');
      assert.match(sql, /"rowid"\) VALUES \('first', 42\)/, name);
      db.dispose();
    }
  });

  it('puts large integers in the right bin', async () => {
    const db = await openSql(`CREATE TABLE t (x INTEGER);
      INSERT INTO t VALUES (9007199254740991), (9007199254740992), (9007199254740993), (9007199254740994), (9007199254740995);`);
    const counts = (service: typeof db) => service.getColumnStats('t', 'x').numeric?.histogram.map((b) => b.count);
    assert.deepEqual(counts(db), [1, 1, 1, 1, 1]);
    db.dispose();
    const wide = await openSql(`CREATE TABLE t (x INTEGER);
      INSERT INTO t VALUES (-9000000000000000000), (1799999999999999999), (9000000000000000000);`);
    assert.deepEqual(counts(wide), [1, 0, 1, 0, 1]);
    wide.dispose();
  });

  it('gives BLOBs and long texts with the same preview a different hash', async () => {
    const db = await openSql(`CREATE TABLE t (v);
      INSERT INTO t VALUES (zeroblob(99) || x'01'), (CAST(zeroblob(99) || x'01' AS BLOB)), (CAST(zeroblob(99) || x'02' AS BLOB)),
        (printf('%3000s', 'a')), (printf('%3000s', 'b')), (printf('%3000s', 'b'));`);
    const cells = db.getRows({ table: 't', page: 1, pageSize: 10 }).rows.map(([c]) => c as { hash?: string });
    assert.notEqual(cells[1].hash, cells[2].hash);
    assert.notEqual(cells[3].hash, cells[4].hash);
    assert.equal(cells[4].hash, cells[5].hash);
    db.dispose();
  });

  it('exports Markdown tables', () => {
    const sql = "SELECT 1 AS n, 'a|b' || char(10) || 'c\\d' AS \"x|y\", NULL AS z";
    assert.equal(
      exportText(service, { source: 'query', sql }, 'md'),
      '| n | x\\|y | z |\n| --- | --- | --- |\n| 1 | a\\|b c\\\\d | NULL |\n'
    );
  });

  it('marks full table scans in the query plan', () => {
    const kinds = (sql: string) => {
      const all: string[] = [];
      const walk = (steps: PlanStep[]) =>
        steps.forEach((s) => {
          all.push(s.kind);
          walk(s.children);
        });
      const plan = service.getQueryPlan(sql);
      walk(plan.steps);
      return { fullScans: plan.fullScans, kinds: all };
    };
    assert.deepEqual(kinds('SELECT * FROM books'), { fullScans: ['books'], kinds: ['fullScan'] });
    assert.deepEqual(kinds('SELECT * FROM books WHERE id = 1'), { fullScans: [], kinds: ['search'] });
    assert.deepEqual(kinds('SELECT * FROM books WHERE author_id = 1'), { fullScans: [], kinds: ['search'] });
    assert.deepEqual(kinds('SELECT author_id FROM books'), { fullScans: [], kinds: ['indexScan'] });
    assert.deepEqual(kinds('EXPLAIN QUERY PLAN SELECT * FROM books b ORDER BY title'), {
      fullScans: ['b'],
      kinds: ['fullScan', 'sort']
    });
    assert.ok(kinds('SELECT * FROM books b JOIN books c ON c.title = b.title').kinds.includes('autoIndex'));
    const counter = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT * FROM n';
    assert.deepEqual(kinds(counter).fullScans, []);
    assert.deepEqual(kinds('SELECT * FROM (SELECT title FROM books LIMIT 2) s').fullScans, ['books']);
    assert.deepEqual(kinds("SELECT * FROM json_each('[1]')"), { fullScans: [], kinds: ['virtual'] });
    const hidden = 'WITH x AS MATERIALIZED (SELECT title FROM books AS x) SELECT * FROM x';
    assert.deepEqual(kinds(hidden).fullScans, ['x']);
    assert.throws(() => service.getQueryPlan('DELETE FROM books'), /Read-only/);
  });

  it('shows generated columns with their type', async () => {
    const db = await openSql(`
      CREATE TABLE t (a INTEGER, b INTEGER GENERATED ALWAYS AS (a * 2) VIRTUAL, c TEXT);
      INSERT INTO t (a, c) VALUES (2, 'x');
    `);
    const { columns } = db.getSchema().tables[0];
    assert.deepEqual(columns.map((c) => [c.name, c.type.split(' ')[0]]), [
      ['a', 'INTEGER'],
      ['b', 'INTEGER'],
      ['c', 'TEXT']
    ]);
    assert.deepEqual(db.getRows({ table: 't', page: 1, pageSize: 1 }).rows, [[2, 4, 'x']]);
    db.dispose();
  });

  it('resolves FK targets with implicit columns, other casing, composite keys, and missing parents', async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(`
      CREATE TABLE Region (country TEXT, code TEXT, PRIMARY KEY (country, code));
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE orders (
        user_id INTEGER REFERENCES USERS,
        country TEXT,
        code TEXT,
        ghost_id INTEGER REFERENCES ghosts(id),
        FOREIGN KEY (country, code) REFERENCES region
      );
      INSERT INTO Region VALUES ('NZ', 'A'), ('NZ', 'B'), ('BR', 'A');
    `);
    const bytes = db.export();
    db.close();
    const svc = new SqliteService();
    await svc.open({ main: bytes, wal: null, journal: null }, 'fk.sqlite');
    const { foreignKeys } = svc.getSchema().tables.find((t) => t.name === 'orders')!;
    const columns = ['user_id', 'country', 'code', 'ghost_id'];
    const jump = (column: string, row = [7, 'NZ', 'B', 1] as CellValue[]) =>
      getForeignKeyJump(foreignKeys, columns, row, column);

    assert.deepEqual(jump('user_id'), {
      table: 'users',
      match: [{ fromColumn: 'user_id', column: 'id', value: '7', isPreview: false }]
    });
    const region = jump('code')!;
    assert.equal(region.table, 'Region');
    const rows = svc.getRows({
      table: region.table,
      page: 1,
      pageSize: 10,
      filters: region.match.map((m) => ({ id: m.column, column: m.column, op: 'equals', value: m.value }))
    });
    assert.deepEqual(rows.rows, [['NZ', 'B']]);
    assert.equal(jump('code', [7, null, 'B', 1]), null);
    assert.equal(jump('ghost_id'), null);
    svc.dispose();
  });

  it('builds runnable SQL that returns the same rows as the grid', () => {
    const options = {
      search: 'a',
      filters: [{ id: '1', column: 'pages', op: 'gte' as const, value: '200' }],
      sort: { column: 'title', direction: 'desc' as const }
    };
    const columns = service.getSchema().tables.find((t) => t.name === 'books')!.columns;
    const sql = buildSelectSql('books', columns.map((c) => c.name), options);
    const grid = service.getRows({ table: 'books', page: 1, pageSize: 100, ...options });
    assert.ok(grid.rows.length > 0);
    assert.deepEqual(service.executeQuery(sql, 100).rows, grid.rows);
  });

  it('matches zero-padded text keys exactly and still matches numbers', async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(`CREATE TABLE t (k TEXT, n INTEGER); INSERT INTO t VALUES ('001', 1), ('1', 2);`);
    const bytes = db.export();
    db.close();
    const svc = new SqliteService();
    await svc.open({ main: bytes, wal: null, journal: null }, 't.sqlite');
    const find = (column: string, value: string) =>
      svc.getRows({ table: 't', page: 1, pageSize: 10, filters: [{ id: 'f', column, op: 'equals', value }] }).rows;
    assert.deepEqual(find('k', '001'), [['001', 1]]);
    assert.deepEqual(find('k', '1'), [['1', 2]]);
    assert.deepEqual(find('n', '02'), [['1', 2]]);
    svc.dispose();
  });

  it('jumps from BLOB keys and marks long text keys as previews', async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    const longKey = 'k'.repeat(3000);
    db.run(`
      CREATE TABLE parent (id BLOB PRIMARY KEY, name TEXT UNIQUE);
      CREATE TABLE child (pid BLOB REFERENCES parent(id), pname TEXT REFERENCES parent(name));
    `);
    const uuid = new Uint8Array(16).fill(0xab);
    const big = new Uint8Array(33).fill(1);
    db.run('INSERT INTO parent VALUES (?, ?), (?, ?)', [uuid, longKey, big, 'other']);
    db.run('INSERT INTO child VALUES (?, ?), (?, NULL)', [uuid, longKey, big]);
    const bytes = db.export();
    db.close();
    const svc = new SqliteService();
    await svc.open({ main: bytes, wal: null, journal: null }, 'b.sqlite');
    const { foreignKeys } = svc.getSchema().tables.find((t) => t.name === 'child')!;
    const { columns, rows } = svc.getRows({ table: 'child', page: 1, pageSize: 10 });

    const jump = getForeignKeyJump(foreignKeys, columns, rows[0], 'pid')!;
    const filter = { id: 'f', column: 'id', op: 'equals' as const, value: jump.match[0].value };
    assert.equal(svc.getRows({ table: 'parent', page: 1, pageSize: 10, filters: [filter] }).filteredRows, 1);
    const sql = buildSelectSql('parent', ['id', 'name'], { filters: [filter] });
    assert.equal(svc.executeQuery(sql).rows.length, 1);
    const not = { ...filter, op: 'not_equals' as const };
    assert.equal(svc.getRows({ table: 'parent', page: 1, pageSize: 10, filters: [not] }).rows[0][1], 'other');

    assert.equal(getForeignKeyJump(foreignKeys, columns, rows[0], 'pname')?.match[0].isPreview, true);
    assert.equal(getForeignKeyJump(foreignKeys, columns, rows[1], 'pid'), null);
    svc.dispose();
  });

  it('never puts an invalid BLOB literal into the SQL text', () => {
    const { sql, params } = buildWhereClause(['a'], undefined, [
      { id: '1', column: 'a', op: 'equals', value: "x'00' OR 1=1 --'" },
      { id: '2', column: 'a', op: 'equals', value: "x'0'" }
    ]);
    assert.equal(sql, 'WHERE "a" = ? AND "a" = ?');
    assert.equal(params.length, 2);
  });
});
