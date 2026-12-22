import { blobLiteral, bytesToBase64, escapeIdent, escapeMarkdown } from './sqlUtils';
import type { ExportFormat, RawValue } from './types';

export interface ExportSource {
  /** Table name, or a general name for a query result. */
  name: string;
  columns: { name: string; isGenerated: boolean }[];
  /** CREATE statement of a real table, null for a view or a query. */
  createSql: string | null;
  indexSql: string[];
}

interface ExportFormatSpec {
  label: string;
  fileFilter: string;
  begin: (source: ExportSource) => string;
  /** Text of one row, with the separator from the row before it. */
  row: (source: ExportSource, values: RawValue[], index: number) => string;
  end: (source: ExportSource, rowCount: number) => string;
}

/** Integers come as bigint and reals as number, so no format has to guess the type. */
const plainText = (value: Exclude<RawValue, null>) =>
  value instanceof Uint8Array ? blobLiteral(value) : String(value);

function csvField(value: RawValue): string {
  if (value === null) return '';
  const text = plainText(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function jsonValue(value: RawValue): unknown {
  if (value instanceof Uint8Array) {
    return { __blob: true, byteLength: value.byteLength, base64: bytesToBase64(value) };
  }
  if (typeof value !== 'bigint') return value;
  // JSON readers round integers over 2^53, so keep all digits as text
  return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
}

/** Gives the same value and type back in SQLite. */
export function sqlLiteral(value: RawValue): string {
  if (value === null) return 'NULL';
  if (value instanceof Uint8Array) return blobLiteral(value);
  if (typeof value === 'bigint') {
    // The digits alone are a real number, because SQLite reads the minus sign later
    return value === -(2n ** 63n) ? '(-9223372036854775807 - 1)' : value.toString();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return value > 0 ? '9e999' : '-9e999';
    const text = String(value);
    return /[.e]/.test(text) ? text : `${text}.0`;
  }
  // A zero character would end the SQL text
  const parts = value.split('\0').map((part) => `'${part.replace(/'/g, "''")}'`);
  return parts.length === 1 ? parts[0] : `(${parts.join(' || char(0) || ')})`;
}

/** So the file also works for a database that has the table. */
function ifNotExists(createSql: string): string {
  return createSql.replace(
    /^(CREATE\s+(?:VIRTUAL\s+|UNIQUE\s+)?(?:TABLE|INDEX)\s+)(?:IF\s+NOT\s+EXISTS\s+)?/i,
    '$1IF NOT EXISTS '
  );
}

function createTableSql({ name, columns, createSql }: ExportSource): string {
  if (createSql) return ifNotExists(createSql);
  const names = columns.map((c) => escapeIdent(c.name)).join(', ');
  return `CREATE TABLE IF NOT EXISTS ${escapeIdent(name)} (${names})`;
}

/** SQLite calculates generated columns, and does not accept values for them. */
const storedOnly = <T>(source: ExportSource, items: T[]) =>
  items.filter((_, i) => !source.columns[i].isGenerated);

export const EXPORT_FORMATS: Record<ExportFormat, ExportFormatSpec> = {
  csv: {
    label: 'CSV',
    fileFilter: 'CSV Files',
    begin: ({ columns }) => columns.map((c) => csvField(c.name)).join(','),
    row: (_source, values) => `\r\n${values.map(csvField).join(',')}`,
    end: () => ''
  },
  json: {
    label: 'JSON',
    fileFilter: 'JSON Files',
    begin: () => '[',
    row: ({ columns }, values, index) => {
      const object = Object.fromEntries(columns.map((c, i) => [c.name, jsonValue(values[i])]));
      // As a list of one, without its [ and ], so the indent is right
      return `${index === 0 ? '' : ','}${JSON.stringify([object], null, 2).slice(1, -2)}`;
    },
    end: (_source, rowCount) => (rowCount === 0 ? ']' : '\n]')
  },
  sql: {
    label: 'SQL INSERT',
    fileFilter: 'SQL Files',
    // The same start as ".dump", so the order of tables does not matter for foreign keys
    begin: (source) => `PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n${createTableSql(source)};\n`,
    row: (source, values) => {
      const columns = storedOnly(source, source.columns).map((c) => escapeIdent(c.name));
      const literals = storedOnly(source, values).map(sqlLiteral);
      return `INSERT INTO ${escapeIdent(source.name)} (${columns.join(', ')}) VALUES (${literals.join(', ')});\n`;
    },
    end: ({ indexSql }) => `${indexSql.map((sql) => `${ifNotExists(sql)};\n`).join('')}COMMIT;\n`
  },
  md: {
    label: 'Markdown',
    fileFilter: 'Markdown Files',
    begin: ({ columns }) =>
      `| ${columns.map((c) => escapeMarkdown(c.name)).join(' | ')} |\n|${' --- |'.repeat(columns.length)}`,
    row: (_source, values) =>
      `\n| ${values.map((v) => (v === null ? 'NULL' : escapeMarkdown(plainText(v)))).join(' | ')} |`,
    end: () => '\n'
  }
};
