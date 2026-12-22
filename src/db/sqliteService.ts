import { createHash } from 'node:crypto';
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue, type Statement } from 'sql.js';
import {
  buildWhereClause,
  bytesToBase64,
  bytesToHex,
  bytesToHexDump,
  detectMimeFromBytes,
  escapeIdent,
  splitSqlStatements,
  uniqueNames,
  validateReadOnlySql
} from './sqlUtils';
import { mergeDatabaseFiles, type DatabaseFiles } from './sidecarFiles';
import { parseQueryPlan, type QueryPlan } from './queryPlan';
import { EXPORT_FORMATS, sqlLiteral, type ExportSource } from './exportFormats';
import { distance, isWhole, planBins, simplify, type Numeric } from './histogram';
import { resolveForeignKeyTargets } from './foreignKeys';
import type {
  BigIntCell,
  CellDetailRequest,
  CellDetailResponse,
  CellValue,
  ColumnInfo,
  ColumnStats,
  DbMetadata,
  ExportFormat,
  ExportRequest,
  FilterRule,
  ForeignKeyInfo,
  IndexInfo,
  NumericHistogramBin,
  QueryResponse,
  RawValue,
  RowsRequest,
  RowsResponse,
  SchemaSnapshot,
  SortSpec,
  TableInfo,
  TopValueItem,
  TriggerInfo
} from './types';

export const MAX_GRID_TEXT_LENGTH = 2000;
export const MAX_BLOB_PREVIEW_BYTES = 32; // Fits UUID and SHA-256 keys
export const MAX_BLOB_INSPECT_BYTES = 1024 * 1024; // 1 MB
export const MAX_TEXT_INSPECT_BYTES = 512 * 1024; // 512k chars


/** The default decoder of sql.js removes a byte order mark at the start of a text. */
class ExactTextDecoder extends TextDecoder {
  constructor(label?: string) {
    super(label, { ignoreBOM: true });
  }
}

let cachedSqlModule: SqlJsStatic | null = null;

async function getSqlModule(wasmBinary?: Uint8Array): Promise<SqlJsStatic> {
  if (cachedSqlModule) return cachedSqlModule;
  const options = wasmBinary ? { wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) as ArrayBuffer } : undefined;
  const DefaultDecoder = globalThis.TextDecoder;
  globalThis.TextDecoder = ExactTextDecoder;
  try {
    cachedSqlModule = await initSqlJs(options);
  } finally {
    globalThis.TextDecoder = DefaultDecoder;
  }
  return cachedSqlModule;
}

/** Integers come as bigint, so they are not mixed up with reals. */
function readTypedRow(stmt: Statement): RawValue[] {
  // The type package does not know the config argument yet
  const typed = stmt as unknown as { get(params: null, config: { useBigInt: true }): RawValue[] };
  return typed.get(null, { useBigInt: true });
}

/** Integers come as number, and as bigint only when a number would round them. */
function readRow(stmt: Statement): RawValue[] {
  return readTypedRow(stmt).map((value) => {
    if (typeof value !== 'bigint') return value;
    const num = Number(value);
    return Number.isSafeInteger(num) ? num : value;
  });
}

const hashOf = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex').slice(0, 32);

function serializeCell(value: RawValue): CellValue {
  if (value === null) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return { kind: 'bigint', digits: value.toString() };
  if (typeof value === 'string') {
    if (value.length > MAX_GRID_TEXT_LENGTH) {
      return {
        kind: 'text_truncated',
        preview: value.slice(0, MAX_GRID_TEXT_LENGTH),
        totalLength: value.length,
        hash: hashOf(value)
      };
    }
    return value;
  }
  return {
    kind: 'blob',
    byteLength: value.byteLength,
    hexPreview: bytesToHex(value, MAX_BLOB_PREVIEW_BYTES),
    hash: hashOf(value),
    mime: detectMimeFromBytes(value)
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class SqliteService {
  private db: Database | null = null;
  private file = { fileName: '', fileSizeBytes: 0, walPages: 0, isWalMode: false };
  private schemaCache: SchemaSnapshot | null = null;

  async open(files: DatabaseFiles, fileName: string, wasmBinary?: Uint8Array): Promise<void> {
    const SQL = await getSqlModule(wasmBinary);
    this.dispose();
    const { bytes, walPages, isWalMode } = mergeDatabaseFiles(files);
    this.file = { fileName, fileSizeBytes: files.main.length, walPages, isWalMode };
    this.db = new SQL.Database(bytes);
    this.schemaCache = null;
  }

  dispose(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors during disposal
      }
      this.db = null;
    }
    this.schemaCache = null;
  }

  private requireDb(): Database {
    if (!this.db) {
      throw new Error('No SQLite database is currently loaded.');
    }
    return this.db;
  }

  private querySingleValue<T extends SqlValue>(sql: string, params: SqlValue[] = []): T | null {
    const db = this.requireDb();
    const stmt = db.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      if (stmt.step()) {
        const row = stmt.get();
        return (row[0] as T) ?? null;
      }
      return null;
    } finally {
      stmt.free();
    }
  }

  private queryObjects<T extends Record<string, SqlValue>>(
    sql: string,
    params: SqlValue[] = []
  ): T[] {
    const db = this.requireDb();
    const stmt = db.prepare(sql);
    const results: T[] = [];
    try {
      if (params.length > 0) stmt.bind(params);
      while (stmt.step()) {
        results.push(stmt.getAsObject() as T);
      }
      return results;
    } finally {
      stmt.free();
    }
  }

  getSchema(forceRefresh = false): SchemaSnapshot {
    if (this.schemaCache && !forceRefresh) {
      return this.schemaCache;
    }

    const masterRows = this.queryObjects<{
      type: string;
      name: string;
      tbl_name: string;
      sql: string | null;
    }>(`
      SELECT type, name, tbl_name, sql
      FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_%'
      ORDER BY type ASC, name ASC
    `);

    const indexesByTable = new Map<string, IndexInfo[]>();
    const allIndexes: IndexInfo[] = [];

    for (const row of masterRows) {
      if (row.type !== 'index') continue;
      let columns: string[] = [];
      try {
        const infoRows = this.queryObjects<{ name: string | null }>(
          `PRAGMA index_info(${escapeIdent(row.name)})`
        );
        columns = infoRows.map((c) => c.name ?? '').filter(Boolean);
      } catch {
        columns = [];
      }
      const unique =
        typeof row.sql === 'string' && /^\s*CREATE\s+UNIQUE\s+INDEX\b/i.test(row.sql);
      const indexInfo: IndexInfo = {
        name: row.name,
        tableName: row.tbl_name,
        unique,
        sql: row.sql,
        columns
      };
      allIndexes.push(indexInfo);
      const list = indexesByTable.get(row.tbl_name) ?? [];
      list.push(indexInfo);
      indexesByTable.set(row.tbl_name, list);
    }

    const triggers: TriggerInfo[] = masterRows
      .filter((row) => row.type === 'trigger')
      .map((row) => ({
        name: row.name,
        tableName: row.tbl_name,
        sql: row.sql
      }));

    const tables: TableInfo[] = [];
    const views: TableInfo[] = [];

    for (const row of masterRows) {
      if (row.type !== 'table' && row.type !== 'view') continue;
      const isVirtual =
        row.type === 'table' &&
        typeof row.sql === 'string' &&
        /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(row.sql);
      const withoutRowId =
        row.type === 'table' &&
        typeof row.sql === 'string' &&
        /\bWITHOUT\s+ROWID\b/i.test(row.sql);

      const foreignKeys: ForeignKeyInfo[] = [];
      const fkCols = new Set<string>();
      if (row.type === 'table' && !isVirtual) {
        try {
          const fkRows = this.queryObjects<{
            id: number;
            seq: number;
            table: string;
            from: string;
            to: string | null;
            on_update: string;
            on_delete: string;
          }>(`PRAGMA foreign_key_list(${escapeIdent(row.name)})`);
          for (const fk of fkRows) {
            foreignKeys.push({
              id: Number(fk.id),
              seq: Number(fk.seq),
              fromTable: row.name,
              fromColumn: fk.from,
              toTable: fk.table,
              toColumn: fk.to ?? '',
              targetExists: false,
              onUpdate: fk.on_update,
              onDelete: fk.on_delete
            });
            fkCols.add(fk.from);
          }
        } catch {
          // Ignore FK inspection error on unusual tables
        }
      }

      let columns: ColumnInfo[] = [];
      try {
        const colRows = this.queryObjects<{
          cid: number;
          name: string;
          type: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
          hidden: number;
        }>(`PRAGMA table_xinfo(${escapeIdent(row.name)})`);
        // 1 is a hidden column of a virtual table. 2 and 3 are generated columns, which SELECT * returns
        columns = colRows.filter((c) => Number(c.hidden) !== 1).map((c) => ({
          cid: Number(c.cid),
          name: c.name,
          type: c.type || 'ANY',
          notNull: Number(c.notnull) === 1,
          defaultValue: c.dflt_value === null ? null : String(c.dflt_value),
          pk: Number(c.pk),
          isForeignKey: fkCols.has(c.name),
          isGenerated: Number(c.hidden) > 1
        }));
      } catch {
        columns = [];
      }

      let rowCount: number | null = null;
      if (row.type === 'table' && !isVirtual) {
        try {
          const count = this.querySingleValue<number>(`SELECT COUNT(*) FROM ${escapeIdent(row.name)}`);
          rowCount = typeof count === 'number' ? count : Number(count ?? 0);
        } catch {
          rowCount = null;
        }
      }

      const tableInfo: TableInfo = {
        name: row.name,
        type: row.type,
        rowCount,
        sql: row.sql,
        withoutRowId,
        isVirtual,
        columns,
        foreignKeys,
        indexes: indexesByTable.get(row.name) ?? []
      };

      if (row.type === 'table') {
        tables.push(tableInfo);
      } else {
        views.push(tableInfo);
      }
    }

    resolveForeignKeyTargets(tables);

    const sqliteVersion = String(this.querySingleValue<string>('SELECT sqlite_version()') ?? 'unknown');
    const pageSize = Number(this.querySingleValue<number>('PRAGMA page_size') ?? 0);
    const pageCount = Number(this.querySingleValue<number>('PRAGMA page_count') ?? 0);
    const encoding = String(this.querySingleValue<string>('PRAGMA encoding') ?? 'UTF-8');
    const journalMode = this.file.isWalMode
      ? 'wal'
      : String(this.querySingleValue<string>('PRAGMA journal_mode') ?? 'delete');
    const foreignKeysEnabled = Number(this.querySingleValue<number>('PRAGMA foreign_keys') ?? 0) === 1;
    const userVersion = Number(this.querySingleValue<number>('PRAGMA user_version') ?? 0);
    const applicationId = Number(this.querySingleValue<number>('PRAGMA application_id') ?? 0);

    const metadata: DbMetadata = {
      fileName: this.file.fileName,
      fileSizeBytes: this.file.fileSizeBytes,
      sqliteVersion,
      pageSize,
      pageCount,
      encoding,
      journalMode,
      foreignKeysEnabled,
      userVersion,
      applicationId,
      walPages: this.file.walPages,
      tableCount: tables.length,
      viewCount: views.length,
      indexCount: allIndexes.length,
      triggerCount: triggers.length
    };

    this.schemaCache = { metadata, tables, views, indexes: allIndexes, triggers };
    return this.schemaCache;
  }

  private getObjectMeta(name: string): TableInfo {
    const schema = this.getSchema();
    const found =
      schema.tables.find((t) => t.name === name) ?? schema.views.find((v) => v.name === name);
    if (!found) {
      throw new Error(`Table or view "${name}" does not exist.`);
    }
    return found;
  }

  /** All reads of one table view use this same SELECT, so row offsets always mean the same row. */
  private buildTableSelect(
    meta: TableInfo,
    view: { sort?: SortSpec | null; search?: string; filters?: FilterRule[] }
  ) {
    const columnNames = meta.columns.map((c) => c.name);
    const from = `FROM ${escapeIdent(meta.name)}`;
    const where = buildWhereClause(columnNames, view.search, view.filters);
    const orderSql =
      view.sort && columnNames.includes(view.sort.column)
        ? `ORDER BY ${escapeIdent(view.sort.column)} ${view.sort.direction === 'desc' ? 'DESC' : 'ASC'}`
        : '';
    return {
      countSql: where.sql ? `SELECT COUNT(*) ${from} ${where.sql}` : null,
      sql: `SELECT * ${from} ${where.sql} ${orderSql}`,
      params: where.params
    };
  }

  getRows(req: RowsRequest): RowsResponse {
    const start = nowMs();
    const meta = this.getObjectMeta(req.table);
    const tableIdent = escapeIdent(meta.name);
    const columnNames = meta.columns.map((c) => c.name);
    const columnTypes = meta.columns.map((c) => c.type);

    const totalRows =
      meta.rowCount !== null
        ? meta.rowCount
        : Number(this.querySingleValue<number>(`SELECT COUNT(*) FROM ${tableIdent}`) ?? 0);

    const select = this.buildTableSelect(meta, req);
    const filteredRows = select.countSql
      ? Number(this.querySingleValue<number>(select.countSql, select.params) ?? 0)
      : totalRows;

    const pageSize = Math.max(1, Math.min(1000, Math.floor(req.pageSize || 100)));
    const page = Math.max(1, Math.floor(req.page || 1));
    const offset = (page - 1) * pageSize;

    const db = this.requireDb();
    const stmt = db.prepare(`${select.sql} LIMIT ? OFFSET ?`);
    const rows: CellValue[][] = [];
    let outColumns = columnNames;
    try {
      stmt.bind([...select.params, pageSize, offset]);
      outColumns = stmt.getColumnNames();
      while (stmt.step()) {
        rows.push(readRow(stmt).map(serializeCell));
      }
    } finally {
      stmt.free();
    }

    return {
      table: meta.name,
      columns: outColumns,
      columnTypes:
        outColumns.length === columnTypes.length ? columnTypes : outColumns.map(() => 'ANY'),
      rows,
      totalRows,
      filteredRows,
      page,
      pageSize,
      executionMs: Math.round((nowMs() - start) * 100) / 100
    };
  }

  executeQuery(sql: string, maxRows = 5000): QueryResponse {
    const validation = validateReadOnlySql(sql);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    const start = nowMs();
    const db = this.requireDb();
    const statements = splitSqlStatements(sql);
    const cap = Math.max(1, Math.min(50000, Math.floor(maxRows)));

    let columns: string[] = [];
    let rows: CellValue[][] = [];
    let truncated = false;

    for (let sIdx = 0; sIdx < statements.length; sIdx++) {
      const stmtSql = statements[sIdx];
      const isLast = sIdx === statements.length - 1;
      const stmt = db.prepare(stmtSql);
      try {
        if (isLast) {
          columns = uniqueNames(stmt.getColumnNames());
          rows = [];
          truncated = false;
          while (stmt.step()) {
            if (rows.length >= cap) {
              truncated = true;
              break;
            }
            rows.push(readRow(stmt).map(serializeCell));
          }
        } else {
          while (stmt.step()) {
            // Drain intermediate statements
          }
        }
      } finally {
        stmt.free();
      }
    }

    return {
      sql,
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      executionMs: Math.round((nowMs() - start) * 100) / 100
    };
  }

  getCellDetail(req: CellDetailRequest): CellDetailResponse {
    const db = this.requireDb();
    let rawValue: RawValue = null;

    if (req.source === 'table') {
      const meta = this.getObjectMeta(req.table);
      const columnNames = meta.columns.map((c) => c.name);
      if (!columnNames.includes(req.column)) {
        throw new Error(`Column "${req.column}" does not exist on "${req.table}".`);
      }
      const select = this.buildTableSelect(meta, req);
      const stmt = db.prepare(`${select.sql} LIMIT 1 OFFSET ?`);
      try {
        stmt.bind([...select.params, Math.max(0, Math.floor(req.rowOffset))]);
        if (stmt.step()) {
          rawValue = readRow(stmt)[stmt.getColumnNames().indexOf(req.column)] ?? null;
        }
      } finally {
        stmt.free();
      }
    } else {
      const validation = validateReadOnlySql(req.sql);
      if (!validation.ok) throw new Error(validation.error);
      const stmt = db.prepare(validation.lastStatement);
      try {
        let idx = 0;
        while (stmt.step()) {
          if (idx === req.rowIndex) {
            const row = readRow(stmt);
            rawValue = row[req.columnIndex] ?? null;
            break;
          }
          idx++;
        }
      } finally {
        stmt.free();
      }
    }

    if (rawValue === null) {
      return { kind: 'null', truncated: false };
    }
    if (typeof rawValue === 'bigint') {
      return { kind: 'bigint', text: rawValue.toString(), truncated: false };
    }
    if (typeof rawValue === 'number') {
      return { kind: 'number', number: rawValue, truncated: false };
    }
    if (typeof rawValue === 'string') {
      const truncated = rawValue.length > MAX_TEXT_INSPECT_BYTES;
      return {
        kind: 'text',
        text: truncated ? rawValue.slice(0, MAX_TEXT_INSPECT_BYTES) : rawValue,
        truncated,
        totalLength: rawValue.length
      };
    }
    const mime = detectMimeFromBytes(rawValue);
    const isImage = Boolean(mime && mime.startsWith('image/'));
    const truncated = rawValue.byteLength > MAX_BLOB_INSPECT_BYTES;
    const slice = truncated ? rawValue.slice(0, MAX_BLOB_INSPECT_BYTES) : rawValue;
    return {
      kind: 'blob',
      byteLength: rawValue.byteLength,
      hex: bytesToHexDump(rawValue, 16384),
      base64: isImage && rawValue.byteLength <= MAX_BLOB_INSPECT_BYTES ? bytesToBase64(slice) : undefined,
      mime,
      truncated
    };
  }

  getColumnStats(table: string, column: string): ColumnStats {
    const meta = this.getObjectMeta(table);
    const col = meta.columns.find((c) => c.name === column);
    if (!col) throw new Error(`Column "${column}" does not exist on "${table}".`);
    const tableIdent = escapeIdent(meta.name);
    const totalRows =
      meta.rowCount ??
      Number(this.querySingleValue<number>(`SELECT COUNT(*) FROM ${tableIdent}`) ?? 0);
    const colIdent = escapeIdent(col.name);
    const summaryRows = this.queryObjects<{
      non_null: number;
      distinct_cnt: number;
      num_cnt: number;
      txt_cnt: number;
      blob_cnt: number;
    }>(`
      SELECT
        COUNT(${colIdent}) AS non_null,
        COUNT(DISTINCT ${colIdent}) AS distinct_cnt,
        SUM(CASE WHEN typeof(${colIdent}) IN ('integer', 'real') THEN 1 ELSE 0 END) AS num_cnt,
        SUM(CASE WHEN typeof(${colIdent}) = 'text' THEN 1 ELSE 0 END) AS txt_cnt,
        SUM(CASE WHEN typeof(${colIdent}) = 'blob' THEN 1 ELSE 0 END) AS blob_cnt
      FROM ${tableIdent}
    `);

    const summary = summaryRows[0] ?? {
      non_null: 0,
      distinct_cnt: 0,
      num_cnt: 0,
      txt_cnt: 0,
      blob_cnt: 0
    };

    const nonNullCount = Number(summary.non_null ?? 0);
    const nullCount = Math.max(0, totalRows - nonNullCount);
    const nullPct = totalRows > 0 ? Math.round((nullCount / totalRows) * 1000) / 10 : 0;
    const distinctCount = Number(summary.distinct_cnt ?? 0);
    const numCnt = Number(summary.num_cnt ?? 0);
    const txtCnt = Number(summary.txt_cnt ?? 0);
    const blobCnt = Number(summary.blob_cnt ?? 0);

    let inferredKind: ColumnStats['inferredKind'] = 'empty';
    if (nonNullCount > 0) {
      if (numCnt === nonNullCount) inferredKind = 'numeric';
      else if (txtCnt === nonNullCount) inferredKind = 'text';
      else if (blobCnt === nonNullCount) inferredKind = 'blob';
      else inferredKind = 'mixed';
    }

    let numeric: ColumnStats['numeric'] | undefined;
    if (inferredKind === 'numeric' || (numCnt > 0 && numCnt >= nonNullCount * 0.8)) {
      const agg = this.queryObjects<{
        min_val: number | null;
        max_val: number | null;
        avg_val: number | null;
      }>(`
        SELECT
          MIN(${colIdent}) AS min_val,
          MAX(${colIdent}) AS max_val,
          AVG(${colIdent}) AS avg_val
        FROM ${tableIdent}
        WHERE typeof(${colIdent}) IN ('integer', 'real')
      `)[0];

      if (agg && agg.min_val !== null && agg.max_val !== null) {
        const onlyNumbers = `WHERE typeof(${colIdent}) IN ('integer', 'real')`;
        const [min] = this.readNumbers(`SELECT MIN(${colIdent}) FROM ${tableIdent} ${onlyNumbers}`);
        const [max] = this.readNumbers(`SELECT MAX(${colIdent}) FROM ${tableIdent} ${onlyNumbers}`);
        const avg = Number(agg.avg_val ?? NaN);

        const histogram = this.computeHistogram(tableIdent, colIdent, min, max, numCnt);
        numeric = {
          min: toNumberCell(min),
          max: toNumberCell(max),
          avg,
          median: this.exactMedian(tableIdent, colIdent, numCnt),
          sum: this.exactSum(tableIdent, colIdent),
          histogram
        };
      }
    }

    let text: ColumnStats['text'] | undefined;
    if (inferredKind === 'text' || txtCnt > 0) {
      const lenAgg = this.queryObjects<{
        min_len: number | null;
        max_len: number | null;
        avg_len: number | null;
      }>(`
        SELECT
          MIN(LENGTH(${colIdent})) AS min_len,
          MAX(LENGTH(${colIdent})) AS max_len,
          AVG(LENGTH(${colIdent})) AS avg_len
        FROM ${tableIdent}
        WHERE typeof(${colIdent}) = 'text'
      `)[0];
      if (lenAgg && lenAgg.min_len !== null) {
        text = {
          minLength: Number(lenAgg.min_len),
          maxLength: Number(lenAgg.max_len ?? 0),
          avgLength: Number(lenAgg.avg_len ?? 0)
        };
      }
    }

    const topValues: TopValueItem[] = [];
    if (inferredKind !== 'blob' && nonNullCount > 0) {
      // Grouping sorts the whole column in memory, so skip it when every value is different
      const isUnique = distinctCount === nonNullCount;
      const topRows = this.queryObjects<{ val: string | null; cnt: number }>(`
        SELECT CAST(${colIdent} AS TEXT) AS val, ${isUnique ? '1' : 'COUNT(*)'} AS cnt
        FROM ${tableIdent}
        WHERE ${colIdent} IS NOT NULL
        ${isUnique ? '' : `GROUP BY ${colIdent}`}
        ORDER BY cnt DESC, val ASC
        LIMIT 8
      `);
      for (const r of topRows) {
        const cnt = Number(r.cnt ?? 0);
        topValues.push({
          value: (r.val ?? '').slice(0, 80),
          count: cnt,
          pct: nonNullCount > 0 ? Math.round((cnt / nonNullCount) * 1000) / 10 : 0
        });
      }
    }

    return {
      name: col.name,
      type: col.type,
      inferredKind,
      totalRows,
      nonNullCount,
      nullCount,
      nullPct,
      distinctCount,
      numeric,
      text,
      topValues
    };
  }

  /** The values of the first column. bigint only when a number would round it. */
  private readNumbers(sql: string, params: number[] = []): (number | bigint)[] {
    const stmt = this.requireDb().prepare(sql);
    try {
      stmt.bind(params);
      const values: (number | bigint)[] = [];
      while (stmt.step()) {
        const [value] = readRow(stmt);
        values.push(typeof value === 'bigint' ? value : Number(value ?? NaN));
      }
      return values;
    } finally {
      stmt.free();
    }
  }

  private exactNumber(sql: string): number | BigIntCell {
    return toNumberCell(this.readNumbers(sql)[0]);
  }

  private exactSum(tableIdent: string, colIdent: string): number | BigIntCell {
    const from = `FROM ${tableIdent} WHERE typeof(${colIdent}) IN ('integer', 'real')`;
    try {
      return this.exactNumber(`SELECT SUM(${colIdent}) ${from}`);
    } catch (err) {
      // SUM fails for integers over 64 bits, TOTAL gives the nearest real number
      if (!String(err).includes('integer overflow')) throw err;
      return this.exactNumber(`SELECT TOTAL(${colIdent}) ${from}`);
    }
  }

  private exactMedian(tableIdent: string, colIdent: string, count: number): number | BigIntCell {
    const isEven = count % 2 === 0;
    const [a, b = a] = this.readNumbers(
      `SELECT ${colIdent} FROM ${tableIdent} WHERE typeof(${colIdent}) IN ('integer', 'real') ORDER BY ${colIdent} LIMIT ? OFFSET ?`,
      [isEven ? 2 : 1, isEven ? count / 2 - 1 : (count - 1) / 2]
    );
    if (a === b) return toNumberCell(a);
    if (isWhole(a) && isWhole(b)) {
      const sum = BigInt(a) + BigInt(b);
      if (sum % 2n === 0n) return toNumberCell(sum / 2n);
      return Number(sum) / 2;
    }
    return Number(a) / 2 + Number(b) / 2;
  }

  private computeHistogram(
    tableIdent: string,
    colIdent: string,
    min: Numeric,
    max: Numeric,
    count: number
  ): NumericHistogramBin[] {
    // Infinity has no place in a histogram
    if (count === 0 || !Number.isFinite(distance(min, max))) return [];
    if (min === max) {
      return [{ label: formatShortNum(min), min: toNumberCell(min), max: toNumberCell(max), count }];
    }
    const { starts } = planBins(min, max, count, MAX_HISTOGRAM_BINS);

    // Comparing is always exact, but subtracting large integers can overflow and round
    const bin = starts.slice(1).map((start) => `(${colIdent} >= ${sqlLiteral(start)})`).join(' + ');
    const rows = this.queryObjects<{ bin: number; cnt: number }>(`
      SELECT ${bin} AS bin, COUNT(*) AS cnt
      FROM ${tableIdent}
      WHERE typeof(${colIdent}) IN ('integer', 'real')
      GROUP BY 1
    `);
    const counts = new Map(rows.map((row) => [Number(row.bin), Number(row.cnt)]));

    return starts.map((start, i) => ({
      label: formatShortNum(start),
      min: toNumberCell(start),
      max: toNumberCell(starts[i + 1] ?? max),
      count: counts.get(i) ?? 0
    }));
  }

  getQueryPlan(sql: string): QueryPlan {
    const validation = validateReadOnlySql(sql);
    if (!validation.ok) throw new Error(validation.error);
    const query = validation.lastStatement.replace(/^\s*EXPLAIN(\s+QUERY\s+PLAN)?\s/i, '');
    return parseQueryPlan(
      this.queryObjects<{ id: number; parent: number; detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
    );
  }

  *exportChunks(request: ExportRequest, format: ExportFormat): Generator<string> {
    let sql: string;
    let params: (string | number)[] = [];
    let table: TableInfo | null = null;
    if (request.source === 'table') {
      table = this.getObjectMeta(request.table);
      ({ sql, params } = this.buildTableSelect(table, request));
    } else {
      const validation = validateReadOnlySql(request.sql);
      if (!validation.ok) throw new Error(validation.error);
      sql = validation.lastStatement;
    }

    const spec = EXPORT_FORMATS[format];
    // Other tables point to the rowid of a full-text table. For a normal table without
    // INTEGER PRIMARY KEY it is no data: VACUUM can change it, and .dump leaves it out too
    const needsRowid = format === 'sql' && table?.isVirtual === true && isFullTextTable(table.sql ?? '');
    const rowidName = needsRowid ? freeRowidName(table!.columns.map((c) => c.name)) : undefined;
    if (rowidName) sql = sql.replace('SELECT *', `SELECT *, ${rowidName}`);
    const stmt = this.requireDb().prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      const source: ExportSource = {
        name: table?.name ?? 'query_result',
        columns: table
          ? [...table.columns, ...(rowidName ? [{ name: rowidName, isGenerated: false }] : [])]
          : uniqueNames(stmt.getColumnNames()).map((name) => ({ name, isGenerated: false })),
        createSql: table?.type === 'table' ? table.sql : null,
        indexSql: (table?.indexes ?? []).map((index) => index.sql).filter((text) => text !== null)
      };
      yield spec.begin(source);
      let count = 0;
      while (stmt.step()) yield spec.row(source, readTypedRow(stmt), count++);
      yield spec.end(source, count);
    } finally {
      stmt.free();
    }
  }
}

function isFullTextTable(createSql: string): boolean {
  // A quoted name can have comment marks or "USING fts5" in it, so names lose their spaces
  const cleaned = createSql.replace(
    /("(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\])|\/\*[\s\S]*?\*\/|--[^\n]*/g,
    (_match, quoted?: string) => quoted?.replace(/\s/g, '_') ?? ' '
  );
  return /\bUSING\s*["'`[]?fts[345]\b/i.test(cleaned);
}

/** A column with one of these names hides the real rowid. */
function freeRowidName(columns: string[]): string | undefined {
  const taken = new Set(columns.map((c) => c.toLowerCase()));
  return ['rowid', '_rowid_', 'oid'].find((name) => !taken.has(name));
}

function toNumberCell(value: number | bigint): number | BigIntCell {
  const simple = typeof value === 'bigint' ? simplify(value) : value;
  return typeof simple === 'bigint' ? { kind: 'bigint', digits: simple.toString() } : simple;
}

const MAX_HISTOGRAM_BINS = 12;

function formatShortNum(val: Numeric): string {
  if (typeof val === 'bigint') return String(val);
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  if (Number.isInteger(val)) return String(val);
  return Math.abs(val) >= 100 ? val.toFixed(1) : String(Number(val.toPrecision(3)));
}
