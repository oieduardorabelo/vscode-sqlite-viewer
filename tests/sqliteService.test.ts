import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';
import { SqliteService } from '../src/db/sqliteService';
import { getForeignKeyJump } from '../src/db/foreignKeys';
import { buildSelectSql, buildWhereClause } from '../src/db/sqlUtils';
import { isBlobCell, isTruncatedTextCell, type CellValue } from '../src/db/types';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAK0lEQVR4nGNg+M8ABYwMDAwMjIyMjAwMDIyMjIyMDAYGDAYGDAYGAwAAAP//AwBGqQERAAAAAElFTkSuQmCC',
  'base64'
);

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
    await service.open(bytes, {
      fileName: 'test.sqlite',
      fileSizeBytes: bytes.byteLength,
      hasWalFile: true,
      walSizeBytes: 4096
    });
  });

  after(() => {
    service.dispose();
  });

  it('introspects schema tables, views, indexes, triggers, FKs, and metadata', () => {
    const schema = service.getSchema();
    assert.equal(schema.metadata.fileName, 'test.sqlite');
    assert.equal(schema.metadata.hasWalFile, true);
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
    const stats = service.getTableStats('books');
    assert.equal(stats.totalRows, 5);

    const price = stats.columns.find((c) => c.name === 'price')!;
    assert.equal(price.inferredKind, 'numeric');
    assert.equal(price.nullCount, 1);
    assert.equal(price.nonNullCount, 4);
    assert.equal(price.numeric?.min, 10);
    assert.equal(price.numeric?.max, 40);
    assert.equal(price.numeric?.avg, 25);
    assert.equal(price.numeric?.median, 25);
    assert.equal(price.numeric?.sum, 100);
    assert.ok((price.numeric?.histogram.length ?? 0) >= 4);

    const pages = stats.columns.find((c) => c.name === 'pages')!;
    assert.equal(pages.numeric?.median, 300);

    const title = stats.columns.find((c) => c.name === 'title')!;
    assert.equal(title.inferredKind, 'text');
    assert.equal(title.distinctCount, 5);
    assert.ok((title.topValues.length ?? 0) === 5);
  });

  it('exports tables and queries to CSV and JSON', () => {
    const csv = service.exportTable('kv_store', 'csv', {
      sort: { column: 'k', direction: 'asc' }
    });
    assert.equal(csv, 'k,v\r\nmode,readonly\r\nversion,1');

    const json = JSON.parse(
      service.exportQuery('SELECT id, title FROM books ORDER BY id LIMIT 2;', 'json')
    );
    assert.equal(json.length, 2);
    assert.equal(json[0].title, 'Alpha Notes');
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
    await svc.open(bytes, { fileName: 'fk.sqlite', fileSizeBytes: bytes.byteLength });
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
    await svc.open(bytes, { fileName: 't.sqlite', fileSizeBytes: bytes.byteLength });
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
    await svc.open(bytes, { fileName: 'b.sqlite', fileSizeBytes: bytes.byteLength });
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
