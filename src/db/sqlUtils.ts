import type { CellValue, FilterRule, SortSpec } from './types';

export function escapeIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Strips SQL comments (-- line, /* block *\/) and string/quoted-identifier literals
 * while replacing them with whitespace so keyword inspection never triggers on
 * comments, table/column names, or string values.
 */
export function stripSqlCommentsAndLiterals(sql: string): string {
  const out: string[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // Line comment: --
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') {
        i++;
      }
      out.push(' ');
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) {
        i++;
      }
      i += 2;
      out.push(' ');
      continue;
    }

    // Single-quoted string literal (handles '' escapes)
    if (ch === "'") {
      i++;
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      out.push(" '' ");
      continue;
    }

    // Double-quoted identifier (handles "" escapes)
    if (ch === '"') {
      i++;
      while (i < len) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      out.push(' _IDENT_ ');
      continue;
    }

    // Backtick-quoted identifier
    if (ch === '`') {
      i++;
      while (i < len) {
        if (sql[i] === '`' && sql[i + 1] === '`') {
          i += 2;
          continue;
        }
        if (sql[i] === '`') {
          i++;
          break;
        }
        i++;
      }
      out.push(' _IDENT_ ');
      continue;
    }

    // Bracket-quoted identifier [name]
    if (ch === '[') {
      i++;
      while (i < len && sql[i] !== ']') {
        i++;
      }
      if (i < len) i++;
      out.push(' _IDENT_ ');
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < len) {
        if (sql[i] === quote && sql[i + 1] === quote) {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '[') {
      i++;
      while (i < len && sql[i] !== ']') i++;
      i++;
      continue;
    }
    if (ch === ';') {
      const chunk = sql.slice(start, i).trim();
      if (chunk.length > 0) {
        statements.push(chunk);
      }
      start = i + 1;
    }
    i++;
  }

  const tail = sql.slice(start).trim();
  if (tail.length > 0) {
    statements.push(tail);
  }
  return statements;
}

const ALLOWED_LEADING_KEYWORDS = new Set(['SELECT', 'WITH', 'EXPLAIN', 'VALUES', 'PRAGMA']);

const BLOCKED_MUTATING_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'DROP',
  'ALTER',
  'CREATE',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'REINDEX',
  'ANALYZE',
  'BEGIN',
  'COMMIT',
  'END',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE'
]);

const BLOCKED_PRAGMAS = new Set([
  'WRITABLE_SCHEMA',
  'WAL_CHECKPOINT',
  'OPTIMIZE',
  'SHRINK_MEMORY',
  'INCREMENTAL_VACUUM',
  'ANALYSIS_LIMIT',
  'CASE_SENSITIVE_LIKE',
  'TRUSTED_SCHEMA'
]);

export type ReadOnlyValidationResult =
  | { ok: true; statementCount: number; lastStatement: string }
  | { ok: false; error: string; blockedKeyword?: string };

export function validateReadOnlySql(sql: string): ReadOnlyValidationResult {
  const statements = splitSqlStatements(sql);
  if (statements.length === 0) {
    return { ok: false, error: 'Enter a read-only SQL query (SELECT, WITH, EXPLAIN, or PRAGMA).' };
  }

  const nonEmptyCleaned: string[] = [];

  for (const stmt of statements) {
    const cleaned = stripSqlCommentsAndLiterals(stmt).trim();
    if (!cleaned) continue;
    nonEmptyCleaned.push(cleaned);

    const firstTokenMatch = cleaned.match(/^([A-Za-z_]+)/);
    const firstWord = firstTokenMatch ? firstTokenMatch[1].toUpperCase() : '';

    if (!ALLOWED_LEADING_KEYWORDS.has(firstWord)) {
      return {
        ok: false,
        error: `Read-only mode blocks "${firstWord || 'unknown'}" statements. Only SELECT, WITH, EXPLAIN, VALUES, and read-only PRAGMA queries are allowed.`,
        blockedKeyword: firstWord
      };
    }

    if (firstWord === 'PRAGMA') {
      if (cleaned.includes('=')) {
        return {
          ok: false,
          error: 'Read-only mode blocks PRAGMA assignments (use PRAGMA name; to inspect values).',
          blockedKeyword: 'PRAGMA'
        };
      }
      const pragmaNameMatch = cleaned.match(/^PRAGMA\s+(?:[A-Za-z_]+\s*\.\s*)?([A-Za-z_]+)/i);
      const pragmaName = pragmaNameMatch ? pragmaNameMatch[1].toUpperCase() : '';
      if (BLOCKED_PRAGMAS.has(pragmaName)) {
        return {
          ok: false,
          error: `Read-only mode blocks PRAGMA ${pragmaName}.`,
          blockedKeyword: `PRAGMA ${pragmaName}`
        };
      }
    }

    if (firstWord === 'WITH') {
      // A CTE can precede INSERT/UPDATE/DELETE/REPLACE; block any mutating statement keyword
      // inside a WITH query (safe because literals & quoted identifiers are already stripped).
      const words = cleaned.toUpperCase().match(/\b[A-Z_]+\b/g) ?? [];
      for (const word of words) {
        if (BLOCKED_MUTATING_KEYWORDS.has(word)) {
          return {
            ok: false,
            error: `Read-only mode blocks "${word}" inside CTE queries.`,
            blockedKeyword: word
          };
        }
      }
    }

    if (firstWord === 'EXPLAIN') {
      const rest = cleaned.replace(/^EXPLAIN(?:\s+QUERY\s+PLAN)?\s+/i, '');
      const innerMatch = rest.match(/^([A-Za-z_]+)/);
      const innerWord = innerMatch ? innerMatch[1].toUpperCase() : '';
      if (innerWord && BLOCKED_MUTATING_KEYWORDS.has(innerWord)) {
        return {
          ok: false,
          error: `Read-only mode blocks EXPLAIN of "${innerWord}" statements.`,
          blockedKeyword: innerWord
        };
      }
    }
  }

  if (nonEmptyCleaned.length === 0) {
    return { ok: false, error: 'Enter a read-only SQL query (SELECT, WITH, EXPLAIN, or PRAGMA).' };
  }

  return {
    ok: true,
    statementCount: nonEmptyCleaned.length,
    lastStatement: statements[statements.length - 1]
  };
}

export function buildWhereClause(
  validColumns: string[],
  search?: string,
  filters?: FilterRule[]
): { sql: string; params: (string | number)[] } {
  const columnSet = new Set(validColumns);
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (search && search.trim().length > 0 && validColumns.length > 0) {
    const pattern = `%${escapeLikePattern(search.trim())}%`;
    const orParts = validColumns.map((col) => `CAST(${escapeIdent(col)} AS TEXT) LIKE ? ESCAPE '\\'`);
    clauses.push(`(${orParts.join(' OR ')})`);
    for (let i = 0; i < validColumns.length; i++) {
      params.push(pattern);
    }
  }

  if (filters && filters.length > 0) {
    for (const rule of filters) {
      if (!columnSet.has(rule.column)) continue;
      const ident = escapeIdent(rule.column);

      switch (rule.op) {
        case 'is_null':
          clauses.push(`${ident} IS NULL`);
          break;
        case 'is_not_null':
          clauses.push(`${ident} IS NOT NULL`);
          break;
        case 'contains':
          if (rule.value === '') continue;
          clauses.push(`CAST(${ident} AS TEXT) LIKE ? ESCAPE '\\'`);
          params.push(`%${escapeLikePattern(rule.value)}%`);
          break;
        case 'equals': {
          const parsed = canonicalNumber(rule.value);
          if (parsed !== null) {
            clauses.push(`(${ident} = ? OR CAST(${ident} AS TEXT) = ?)`);
            params.push(parsed, rule.value);
          } else if (isBlobLiteral(rule.value) || isBigInteger(rule.value)) {
            clauses.push(`(${ident} = ? OR ${ident} = ${rule.value})`);
            params.push(rule.value);
          } else {
            clauses.push(`${ident} = ?`);
            params.push(rule.value);
          }
          break;
        }
        case 'not_equals': {
          const parsed = canonicalNumber(rule.value);
          if (parsed !== null) {
            clauses.push(`(${ident} IS NULL OR (${ident} != ? AND CAST(${ident} AS TEXT) != ?))`);
            params.push(parsed, rule.value);
          } else if (isBlobLiteral(rule.value) || isBigInteger(rule.value)) {
            clauses.push(`(${ident} IS NULL OR (${ident} != ? AND ${ident} != ${rule.value}))`);
            params.push(rule.value);
          } else {
            clauses.push(`(${ident} IS NULL OR ${ident} != ?)`);
            params.push(rule.value);
          }
          break;
        }
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte': {
          const sqlOp =
            rule.op === 'gt' ? '>' : rule.op === 'gte' ? '>=' : rule.op === 'lt' ? '<' : '<=';
          if (isBigInteger(rule.value)) {
            clauses.push(`${ident} ${sqlOp} ${rule.value}`);
            break;
          }
          const parsed = maybeNumber(rule.value);
          clauses.push(`${ident} ${sqlOp} ?`);
          params.push(parsed !== null ? parsed : rule.value);
          break;
        }
      }
    }
  }

  return {
    sql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params
  };
}

/** Builds a runnable SELECT with the same rows as the grid, with values inlined. */
export function buildSelectSql(
  table: string,
  validColumns: string[],
  options: { search?: string; filters?: FilterRule[]; sort?: SortSpec | null } = {}
): string {
  const where = buildWhereClause(validColumns, options.search, options.filters);
  let next = 0;
  // Skip quoted identifiers and strings, they can contain "?"
  const whereSql = where.sql.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\?/g, (token) => {
    if (token !== '?') return token;
    const value = where.params[next++];
    return typeof value === 'number' ? String(value) : `'${value.replace(/'/g, "''")}'`;
  });

  const lines = ['SELECT *', `FROM ${escapeIdent(table)}`];
  if (whereSql) lines.push(whereSql);
  if (options.sort && validColumns.includes(options.sort.column)) {
    lines.push(`ORDER BY ${escapeIdent(options.sort.column)} ${options.sort.direction.toUpperCase()}`);
  }
  lines.push('LIMIT 100;');
  return lines.join('\n');
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * Integer that a JavaScript number would round, so it goes into the SQL text as digits.
 * Not with a leading zero: that is text, and must not match the number.
 */
function isBigInteger(value: string): boolean {
  return /^-?[1-9]\d*$/.test(value) && !Number.isSafeInteger(Number(value));
}

/** Strict check, because the value goes into the SQL text. */
function isBlobLiteral(value: string): boolean {
  return /^x'(?:[0-9a-f]{2})+'$/i.test(value);
}

/** Value for an "equals" filter, or null when the grid cell does not hold the full value. */
export function cellToFilterValue(cell: CellValue): string | null {
  if (typeof cell === 'number' || typeof cell === 'string') return String(cell);
  if (cell?.kind === 'bigint') return cell.digits;
  if (cell?.kind === 'blob') {
    const hex = cell.hexPreview.replace(/ /g, '');
    return hex && hex.length === cell.byteLength * 2 ? `x'${hex}'` : null;
  }
  return null;
}

/** Text like '001' is not the number 1, so equality must not match both. */
function canonicalNumber(value: string): number | null {
  const num = maybeNumber(value);
  return num !== null && String(num) === value.trim() && !isBigInteger(value) ? num : null;
}

function maybeNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function detectMimeFromBytes(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 8) {
    // PNG
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'image/png';
    }
  }
  if (bytes.length >= 3) {
    // JPEG
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    // GIF
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif';
    }
  }
  if (bytes.length >= 12) {
    // WebP: RIFF....WEBP
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  if (bytes.length >= 4) {
    // PDF
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return 'application/pdf';
    }
    // ZIP
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
      return 'application/zip';
    }
  }
  if (bytes.length >= 16) {
    // SQLite header: "SQLite format 3\0"
    const header = String.fromCharCode(...bytes.slice(0, 15));
    if (header === 'SQLite format 3') {
      return 'application/x-sqlite3';
    }
  }
  // Check for SVG text
  if (bytes.length >= 5) {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 128)).trimStart();
    if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
      return 'image/svg+xml';
    }
  }
  return undefined;
}

export function bytesToHex(bytes: Uint8Array, maxBytes = bytes.length): string {
  const limit = Math.min(bytes.length, maxBytes);
  const parts: string[] = [];
  for (let i = 0; i < limit; i++) {
    parts.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
  }
  return parts.join(' ');
}

/** For one cell of a Markdown table. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/[\\`*[\]<|~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
    .replace(/\r\n?|\n/g, ' ');
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase());

export function blobLiteral(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    let part = '';
    for (const byte of bytes.subarray(i, i + 8192)) part += HEX[byte];
    parts.push(part);
  }
  return `x'${parts.join('')}'`;
}

export function bytesToHexDump(bytes: Uint8Array, maxBytes = 16384): string {
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let offset = 0; offset < limit; offset += 16) {
    const addr = offset.toString(16).padStart(8, '0').toUpperCase();
    const hexParts: string[] = [];
    const asciiParts: string[] = [];
    for (let i = 0; i < 16; i++) {
      if (offset + i < limit) {
        const b = bytes[offset + i];
        hexParts.push(b.toString(16).padStart(2, '0').toUpperCase());
        asciiParts.push(b >= 32 && b <= 126 ? String.fromCharCode(b) : '.');
      } else {
        hexParts.push('  ');
        asciiParts.push(' ');
      }
      if (i === 7) hexParts.push('');
    }
    lines.push(`${addr}  ${hexParts.join(' ')}  |${asciiParts.join('')}|`);
  }
  return lines.join('\n');
}

export function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/** Makes repeated result names unique: id, id_2. Objects and sorting need one name per column. */
export function uniqueNames(names: string[]): string[] {
  // For SQLite, "x" and "X" are the same column
  const key = (name: string) => name.toLowerCase();
  const used = new Set(names.map(key));
  const seen = new Set<string>();
  return names.map((name) => {
    let unique = name;
    for (let n = 2; seen.has(key(unique)); n++) {
      const candidate = `${name}_${n}`;
      if (!used.has(key(candidate)) && !seen.has(key(candidate))) unique = candidate;
    }
    seen.add(key(unique));
    return unique;
  });
}

export function safeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'export';
}
