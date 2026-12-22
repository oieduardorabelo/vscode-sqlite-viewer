import type { BigIntCell, CellValue } from '@shared/db/types';
import { isBigIntCell, isBlobCell, isTruncatedTextCell } from '@shared/db/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** After a reload, work that took longer than this does not run again by itself. */
export const AUTO_RERUN_MAX_MS = 1000;

export function formatNumber(n: number | bigint | null | undefined): string {
  if (typeof n === 'bigint') return n.toLocaleString();
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  // 0.00001 is not 0
  const isSmall = n !== 0 && Math.abs(n) < 0.1;
  return n.toLocaleString(undefined, isSmall ? { maximumSignificantDigits: 4 } : { maximumFractionDigits: 4 });
}

/** All digits that matter, but without noise such as 0.30000000000000004. */
export function formatExact(n: number | bigint): string {
  if (typeof n === 'bigint' || Number.isInteger(n) || !Number.isFinite(n)) return formatNumber(n);
  if (Math.abs(n) < 1) return n.toLocaleString(undefined, { maximumSignificantDigits: 15 });
  const wholeDigits = Math.floor(Math.log10(Math.abs(n))) + 1;
  return n.toLocaleString(undefined, { maximumFractionDigits: Math.max(1, 15 - wholeDigits) });
}

/** "1 row", "2 rows" */
export function formatCount(n: number, noun: string): string {
  return `${formatNumber(n)} ${noun}${n === 1 ? '' : 's'}`;
}

export function looksLikeJson(value: string): boolean {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function tryPrettyJson(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return null;
  }
}

export function looksLikeUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim());
}

export function cellToPlainString(cell: CellValue): string {
  if (cell === null) return 'NULL';
  if (typeof cell === 'number') return String(cell);
  if (typeof cell === 'string') return cell;
  if (isBigIntCell(cell)) return cell.digits;
  if (isBlobCell(cell)) return `[BLOB ${formatBytes(cell.byteLength)}]`;
  if (isTruncatedTextCell(cell)) return cell.preview;
  return '';
}

export function formatNumericCell(cell: NumericCell): string {
  return formatExact(isBigIntCell(cell) ? BigInt(cell.digits) : cell);
}

export function compareNumericCells(a: NumericCell, b: NumericCell): number {
  // JavaScript compares a bigint with a number without rounding
  const [x, y] = [a, b].map((cell) => (isBigIntCell(cell) ? BigInt(cell.digits) : cell));
  return x < y ? -1 : x > y ? 1 : 0;
}

export type NumericCell = number | BigIntCell;

export function isNumericCell(cell: CellValue): cell is NumericCell {
  return typeof cell === 'number' || isBigIntCell(cell);
}

/**
 * Number for charts, or null for NULL and text that is not a number.
 * An integer that a JavaScript number would round comes as bigint.
 */
export function cellToNumber(cell: CellValue): number | bigint | null {
  if (cell === null || isBlobCell(cell) || isTruncatedTextCell(cell)) return null;
  if (isBigIntCell(cell)) return BigInt(cell.digits);
  if (typeof cell === 'number') return Number.isNaN(cell) ? null : cell;
  const text = cell.trim();
  // Number() also takes texts such as 0x10, which SQLite does not
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return null;
  const num = Number(text);
  if (!/^[+-]?\d+$/.test(text) || Number.isSafeInteger(num)) return num;
  // Like SQLite: over 64 bits it is a real number
  const integer = BigInt(text);
  return BigInt.asIntN(64, integer) === integer ? integer : num;
}

export function shortType(type: string): string {
  const clean = (type || 'ANY').toUpperCase().trim();
  if (clean.includes('INT')) return 'INT';
  if (clean.includes('CHAR') || clean.includes('CLOB') || clean.includes('TEXT')) return 'TEXT';
  if (clean.includes('BLOB')) return 'BLOB';
  if (clean.includes('REAL') || clean.includes('FLOA') || clean.includes('DOUB')) return 'REAL';
  if (clean.includes('BOOL')) return 'BOOL';
  if (clean.includes('DATE') || clean.includes('TIME')) return 'TIME';
  if (clean.includes('DEC') || clean.includes('NUM')) return 'NUM';
  return clean.slice(0, 6);
}

export function formatSqlBasic(sql: string): string {
  const keywords = [
    'SELECT',
    'FROM',
    'WHERE',
    'LEFT JOIN',
    'RIGHT JOIN',
    'INNER JOIN',
    'FULL JOIN',
    'CROSS JOIN',
    'JOIN',
    'GROUP BY',
    'ORDER BY',
    'HAVING',
    'LIMIT',
    'OFFSET',
    'UNION ALL',
    'UNION',
    'ON',
    'AND',
    'OR'
  ];
  let formatted = sql.trim().replace(/\s+/g, ' ');
  for (const kw of keywords) {
    const regex = new RegExp(`\\b${kw}\\b`, 'gi');
    formatted = formatted.replace(regex, (match) => {
      const upper = match.toUpperCase();
      if (upper === 'AND' || upper === 'OR') return `\n  ${upper}`;
      if (upper === 'ON') return `\n  ${upper}`;
      return `\n${upper}`;
    });
  }
  return formatted.trim();
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(timestamp).toLocaleDateString();
}
