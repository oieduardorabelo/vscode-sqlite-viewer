import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import initSqlJs from 'sql.js';
import { mergeDatabaseFiles, readDatabaseFiles, type DatabaseFileReader, type MergedDatabase } from '../src/db/sidecarFiles';

const SELECT_ALL = 'SELECT id, v FROM t ORDER BY id';

const readerOf = (file: string): DatabaseFileReader => ({
  read: async (suffix) =>
    fs.existsSync(file + suffix) ? new Uint8Array(fs.readFileSync(file + suffix)) : null,
  version: async () => String(fs.statSync(file).mtimeMs),
  exists: async (absolutePath) => fs.existsSync(absolutePath)
});

/** Copies the files while a writer has them open, like a crash would leave them. */
describe('mergeDatabaseFiles gives the same rows as SQLite', () => {
  let dir: string;
  let writer: DatabaseSync;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-'));
  });
  afterEach(() => {
    writer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const start = (journalMode: 'wal' | 'delete', pageSize = 4096) => {
    writer = new DatabaseSync(path.join(dir, 'live.db'));
    writer.exec(`
      PRAGMA page_size = ${pageSize}; PRAGMA journal_mode = ${journalMode}; PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);`);
  };
  const insert = (count: number, text: string) =>
    writer.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
      INSERT INTO t (v) SELECT '${text}' || i || hex(zeroblob(200)) FROM n;`);

  const compare = async (cut = 0): Promise<MergedDatabase & { rows: unknown[][] }> => {
    const read = (suffix: string) => {
      const file = path.join(dir, `live.db${suffix}`);
      return fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null;
    };
    const wal = read('-wal');
    const files = { main: read('')!, wal: wal && wal.slice(0, wal.length - cut), journal: read('-journal') };
    const copy = path.join(dir, 'copy.db');
    for (const suffix of ['', '-wal', '-journal', '-shm']) fs.rmSync(copy + suffix, { force: true });
    fs.writeFileSync(copy, files.main);
    if (files.wal) fs.writeFileSync(`${copy}-wal`, files.wal);
    if (files.journal) fs.writeFileSync(`${copy}-journal`, files.journal);

    const merged = mergeDatabaseFiles(files);
    const SQL = await initSqlJs();
    const ours = new SQL.Database(merged.bytes);
    const rows = (ours.exec(SELECT_ALL)[0]?.values ?? []) as unknown[][];
    assert.equal(ours.exec('PRAGMA integrity_check')[0].values[0][0], 'ok');
    ours.close();

    const sqlite = new DatabaseSync(copy);
    const expected = sqlite.prepare(SELECT_ALL).all().map((r) => [r.id, r.v]);
    sqlite.close();
    assert.deepEqual(rows, expected);
    return { ...merged, rows };
  };

  for (const pageSize of [512, 4096, 65536]) {
    it(`reads new, changed and deleted rows, with pages of ${pageSize}`, async () => {
      start('wal', pageSize);
      insert(300, 'a');
      writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      insert(300, 'b');
      writer.exec(`UPDATE t SET v = 'changed' WHERE id % 7 = 0; DELETE FROM t WHERE id % 5 = 0;`);
      const { rows, walPages, isWalMode } = await compare();
      assert.equal(rows.length, 480);
      assert.ok(walPages > 0);
      assert.equal(isWalMode, true);
    });
  }

  it('ignores a transaction that is not committed', async () => {
    start('wal');
    insert(50, 'a');
    // A tiny cache writes pages to the file before the commit
    writer.exec('PRAGMA cache_size = 1; BEGIN;');
    insert(500, 'b');
    assert.equal((await compare()).rows.length, 50);
  });

  it('ignores a broken end of the file', async () => {
    start('wal');
    insert(50, 'a');
    insert(50, 'b');
    assert.equal((await compare(1000)).rows.length, 50);
  });

  it('ignores old frames after the file starts again', async () => {
    start('wal');
    insert(500, 'a');
    writer.exec('PRAGMA wal_checkpoint(RESTART)');
    writer.exec(`UPDATE t SET v = 'new' WHERE id = 1`);
    const { rows, walPages } = await compare();
    assert.equal(rows[0][1], 'new');
    assert.ok(walPages < 5);
  });

  it('works when the database gets smaller', async () => {
    start('wal');
    insert(500, 'a');
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE); DELETE FROM t WHERE id > 10; VACUUM;');
    assert.equal((await compare()).rows.length, 10);
  });

  it('works when all changes are already in the main file', async () => {
    start('wal');
    insert(50, 'a');
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const { rows, walPages } = await compare();
    assert.equal(rows.length, 50);
    assert.equal(walPages, 0);
  });

  it('never mixes old and new files while a writer works', async () => {
    start('wal');
    writer.exec('PRAGMA wal_autocheckpoint = 5; CREATE TABLE pair (a INTEGER, b INTEGER); INSERT INTO pair VALUES (0, 0);');
    insert(200, 'a');
    const file = path.join(dir, 'live.db');
    const SQL = await initSqlJs();
    let n = 0;
    // Writes between every two reads, which also moves pages from -wal to the main file
    const write = () => {
      for (let i = 0; i < 3; i++) {
        n++;
        writer.exec(`BEGIN; UPDATE pair SET a = ${n}, b = ${n}; UPDATE t SET v = v || '${n}' WHERE id % 50 = ${n % 50}; COMMIT;`);
      }
    };
    let good = 0;
    for (let round = 0; round < 20; round++) {
      let writes = round;
      const files = await readDatabaseFiles({
        ...readerOf(file),
        read: async (suffix) => {
          if (writes-- > 0) write();
          return readerOf(file).read(suffix);
        }
      }).catch(() => null);
      if (!files) continue;
      good++;
      const db = new SQL.Database(mergeDatabaseFiles(files).bytes);
      assert.equal(db.exec('PRAGMA integrity_check')[0].values[0][0], 'ok');
      const [[a, b]] = db.exec('SELECT a, b FROM pair')[0].values;
      assert.equal(a, b);
      db.close();
    }
    assert.ok(good > 10, `only ${good} good reads`);
  });

  it('keeps a transaction over many files when its super-journal is gone', async () => {
    start('delete');
    insert(300, 'a');
    writer.exec('PRAGMA cache_size = 1; BEGIN;');
    insert(300, 'b');
    const file = path.join(dir, 'copy.db');
    fs.copyFileSync(path.join(dir, 'live.db'), file);
    const journal = new Uint8Array(fs.readFileSync(path.join(dir, 'live.db-journal')));
    const superJournal = path.join(dir, 'super-mj123');
    const name = new TextEncoder().encode(superJournal);
    const tail = Buffer.alloc(16);
    tail.writeUInt32BE(name.length, 0);
    tail.writeUInt32BE(name.reduce((a, b) => a + b, 0), 4);
    tail.set(journal.subarray(0, 8), 8);
    fs.writeFileSync(`${file}-journal`, Buffer.concat([journal, Buffer.alloc(4), name, tail]));

    assert.equal((await readDatabaseFiles(readerOf(file))).journal, null);
    fs.writeFileSync(superJournal, `${file}-journal\0`);
    assert.ok((await readDatabaseFiles(readerOf(file))).journal);
  });

  it('survives damaged files', () => {
    start('wal');
    insert(50, 'a');
    const main = new Uint8Array(fs.readFileSync(path.join(dir, 'live.db')));
    const wal = new Uint8Array(fs.readFileSync(path.join(dir, 'live.db-wal')));
    const journal = new Uint8Array(4096);
    journal.set([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7, 0, 0, 0, 1, 0, 0, 0, 0, 0x7f, 0xff, 0xff, 0xff, 0, 0, 2, 0, 0, 0, 16, 0]);
    assert.equal(mergeDatabaseFiles({ main: main.slice(), wal: null, journal }).bytes.length, main.length);
    for (let i = 0; i < wal.length; i += 97) {
      const damaged = wal.slice();
      damaged[i] ^= 0xff;
      try {
        mergeDatabaseFiles({ main: main.slice(), wal: damaged, journal: null });
      } catch (err) {
        assert.match(String(err), /not supported/);
      }
    }
  });

  for (const pageSize of [512, 4096]) {
    it(`takes back an unfinished transaction in rollback mode, with pages of ${pageSize}`, async () => {
      start('delete', pageSize);
      insert(300, 'a');
      writer.exec('PRAGMA cache_size = 1; BEGIN;');
      writer.exec(`UPDATE t SET v = 'x' || v;`);
      insert(300, 'b');
      const main = fs.readFileSync(path.join(dir, 'live.db'));
      const { rows, bytes } = await compare();
      assert.equal(rows.length, 300);
      assert.ok(!Buffer.from(bytes).equals(main), 'the test must change the main file');
    });
  }
});
