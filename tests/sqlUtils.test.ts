import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSelectSql,
  buildWhereClause,
  detectMimeFromBytes,
  escapeIdent,
  formatCsv,
  formatJson,
  safeFileName,
  splitSqlStatements,
  stripSqlCommentsAndLiterals,
  validateReadOnlySql
} from '../src/db/sqlUtils';

describe('sqlUtils', () => {
  it('escapes identifiers safely with doubled quotes', () => {
    assert.equal(escapeIdent('users'), '"users"');
    assert.equal(escapeIdent('my "weird" table'), '"my ""weird"" table"');
  });

  it('strips SQL comments and string literals without losing boundaries', () => {
    const raw = `
      -- DROP TABLE users;
      SELECT 'DELETE FROM orders' AS msg, "drop" /* INSERT INTO x */ FROM items;
    `;
    const stripped = stripSqlCommentsAndLiterals(raw);
    assert.equal(stripped.includes('DROP'), false);
    assert.equal(stripped.includes('DELETE'), false);
    assert.equal(stripped.includes('INSERT'), false);
    assert.equal(stripped.includes('SELECT'), true);
    assert.equal(stripped.includes('FROM items'), true);
  });

  it('splits statements while respecting semicolons in strings and comments', () => {
    const stmts = splitSqlStatements(`
      SELECT 'a;b;c' AS x; -- trailing; comment
      /* block ; comment */
      SELECT 2;
    `);
    assert.equal(stmts.length, 2);
    assert.equal(stmts[0], "SELECT 'a;b;c' AS x");
    assert.match(stmts[1], /SELECT 2$/);
  });

  it('allows valid read-only SQL queries', () => {
    assert.equal(validateReadOnlySql('SELECT * FROM users LIMIT 10;').ok, true);
    assert.equal(validateReadOnlySql("SELECT 'DROP TABLE users' AS note;").ok, true);
    assert.equal(validateReadOnlySql('WITH cte AS (SELECT 1 AS n) SELECT * FROM cte;').ok, true);
    assert.equal(validateReadOnlySql('PRAGMA table_info("users");').ok, true);
    assert.equal(validateReadOnlySql('EXPLAIN QUERY PLAN SELECT * FROM users;').ok, true);
    assert.equal(validateReadOnlySql('VALUES (1, 2), (3, 4);').ok, true);
  });

  it('blocks mutating SQL statements and unsafe PRAGMAs', () => {
    assert.equal(validateReadOnlySql('INSERT INTO users VALUES (1);').ok, false);
    assert.equal(validateReadOnlySql('UPDATE users SET name = "x";').ok, false);
    assert.equal(validateReadOnlySql('DELETE FROM users;').ok, false);
    assert.equal(validateReadOnlySql('DROP TABLE users;').ok, false);
    assert.equal(validateReadOnlySql('CREATE TABLE t (id INT);').ok, false);
    assert.equal(validateReadOnlySql('ALTER TABLE users ADD COLUMN age INT;').ok, false);
    assert.equal(validateReadOnlySql('VACUUM;').ok, false);
    assert.equal(validateReadOnlySql('PRAGMA foreign_keys = OFF;').ok, false);
    assert.equal(validateReadOnlySql('PRAGMA wal_checkpoint(FULL);').ok, false);
    assert.equal(
      validateReadOnlySql('WITH x AS (SELECT 1) DELETE FROM users WHERE id IN (SELECT 1);').ok,
      false
    );
    assert.equal(validateReadOnlySql('SELECT 1; DROP TABLE users;').ok, false);
    assert.equal(validateReadOnlySql('EXPLAIN DELETE FROM users;').ok, false);
  });

  it('builds parameterized WHERE clauses safely', () => {
    const res = buildWhereClause(['name', 'price'], '50%', [
      { id: '1', column: 'price', op: 'gte', value: '19.99' },
      { id: '2', column: 'nonexistent', op: 'equals', value: 'hack' },
      { id: '3', column: 'name', op: 'is_not_null', value: '' }
    ]);
    assert.match(res.sql, /^WHERE /);
    assert.equal(res.sql.includes('nonexistent'), false);
    assert.equal(res.sql.includes('"price" >= ?'), true);
    assert.equal(res.sql.includes('"name" IS NOT NULL'), true);
    assert.deepEqual(res.params, ['%50\\%%', '%50\\%%', 19.99]);
  });

  it('detects common MIME types from binary magic bytes', () => {
    assert.equal(
      detectMimeFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      'image/png'
    );
    assert.equal(detectMimeFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(detectMimeFromBytes(new TextEncoder().encode('<svg viewBox="0 0 10 10"/>')), 'image/svg+xml');
    assert.equal(detectMimeFromBytes(new Uint8Array([0x01, 0x02, 0x03])), undefined);
  });

  it('formats CSV (RFC 4180) and JSON cleanly', () => {
    const csv = formatCsv(
      ['id', 'note', 'raw'],
      [
        [1, 'hello, "world"', new Uint8Array([0xab, 0xcd])],
        [2, null, 'plain']
      ]
    );
    assert.equal(csv, 'id,note,raw\r\n1,"hello, ""world""",x\'ABCD\'\r\n2,,plain');

    const json = JSON.parse(
      formatJson(['id', 'raw'], [[1, new Uint8Array([0x01, 0x02])]], false)
    );
    assert.equal(json.length, 1);
    assert.equal(json[0].id, 1);
    assert.equal(json[0].raw.__blob, true);
    assert.equal(json[0].raw.byteLength, 2);
  });

  it('sanitizes export filenames', () => {
    assert.equal(safeFileName('my table/2026:v1'), 'my_table_2026_v1');
  });

  it('inlines values into SELECT without touching "?" in identifiers or values', () => {
    assert.equal(
      buildSelectSql('t?', ['ok?', 'n'], {
        filters: [
          { id: '1', column: 'ok?', op: 'equals', value: "it's ?" },
          { id: '2', column: 'n', op: 'gt', value: '5' }
        ]
      }),
      `SELECT *\nFROM "t?"\nWHERE "ok?" = 'it''s ?' AND "n" > 5\nLIMIT 100;`
    );
  });
});
