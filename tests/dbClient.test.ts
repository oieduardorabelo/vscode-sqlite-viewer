import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { CANCELLED, DbClient, type DbSource } from '../src/db/dbClient';

const ENDLESS = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n';

async function source(): Promise<DbSource> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run(`CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t (v) VALUES ('one'), ('two');`);
  const bytes = db.export();
  db.close();
  return { files: { main: bytes, wal: null, journal: null }, fileName: 't.sqlite' };
}

describe('DbClient', () => {
  let client: DbClient;
  const open = async () => {
    client = new DbClient(process.env.DB_WORKER_PATH!);
    await client.open(source);
  };
  afterEach(() => client.dispose());

  it('answers calls, and passes SQL errors on', async () => {
    await open();
    assert.equal((await client.call('getSchema')).tables[0].name, 't');
    await assert.rejects(client.call('executeQuery', 'SELECT nope FROM t', 10), /no such column/);
    assert.equal((await client.call('executeQuery', 'SELECT * FROM t', 10)).rowCount, 2);
  });

  it('cancels a query that never ends, then works again', async () => {
    await open();
    const endless = assert.rejects(client.call('executeQuery', ENDLESS, 10), { message: CANCELLED });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await client.cancel();
    await endless;
    assert.equal((await client.call('executeQuery', 'SELECT * FROM t', 10)).rowCount, 2);
  });

  it('writes an export to a file', async () => {
    await open();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-client-'));
    const file = path.join(dir, 'out.csv');
    await client.call('exportToFile', { source: 'table', table: 't' }, 'csv', file);
    assert.equal(fs.readFileSync(file, 'utf8'), 'id,v\r\n1,one\r\n2,two');
    fs.rmSync(dir, { recursive: true });
  });

  it('keeps a byte order mark and zero characters in text', async () => {
    await open();
    const { rows } = await client.call('executeQuery', 'SELECT char(65279, 65), char(65, 0, 66)', 10);
    assert.deepEqual(rows, [['\uFEFFA', 'A\0B']]);
  });

  it('rejects calls when no database is open', async () => {
    await open();
    client.dispose();
    await assert.rejects(client.call('getSchema'), /closed/);
    await assert.rejects(client.open(source), /closed/);
    client = new DbClient(process.env.DB_WORKER_PATH!);
    await client.open(() => Promise.reject(new Error('file is gone'))).catch(() => {});
    await assert.rejects(client.call('getSchema'), /file is gone/);
  });
});
