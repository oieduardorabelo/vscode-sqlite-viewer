import { escapeIdent } from './sqlUtils';
import type { SchemaSnapshot } from './types';

// All keywords of SQLite. A name in this list needs quotes.
const SQLITE_KEYWORDS = new Set(
  `ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY
  CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE
  CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH
  ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL
  GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER INSERT INSTEAD
  INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL
  NULLS OF OFFSET ON OR ORDER OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE
  RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS
  SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE
  USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT`.split(/\s+/)
);

/** Keywords that help in a read-only query, most used first. */
const SUGGESTED_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'CROSS JOIN', 'ON', 'AND', 'OR', 'NOT', 'IN',
  'IS NULL', 'IS NOT NULL', 'LIKE', 'BETWEEN', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'AS', 'ASC',
  'DESC', 'DISTINCT', 'WITH', 'RECURSIVE', 'UNION ALL', 'UNION', 'INTERSECT', 'EXCEPT', 'CASE', 'WHEN', 'THEN',
  'ELSE', 'END', 'EXISTS', 'USING', 'GLOB', 'COLLATE NOCASE', 'OVER', 'PARTITION BY', 'VALUES', 'EXPLAIN QUERY PLAN',
  'PRAGMA', 'NULL'
];

const FUNCTIONS = [
  'count', 'sum', 'avg', 'min', 'max', 'total', 'group_concat', 'coalesce', 'ifnull', 'nullif', 'iif', 'cast',
  'length', 'lower', 'upper', 'trim', 'substr', 'replace', 'instr', 'printf', 'round', 'abs', 'random', 'typeof',
  'hex', 'quote', 'date', 'time', 'datetime', 'julianday', 'strftime', 'unixepoch', 'json_extract', 'json_each',
  'json_array_length', 'row_number', 'rank', 'dense_rank', 'lag', 'lead'
];

export type CompletionKind = 'column' | 'source' | 'table' | 'view' | 'function' | 'keyword';

/** Order in the list, for names that match equally well. */
const KIND_ORDER: Record<CompletionKind, number> = {
  column: 0,
  source: 1,
  table: 2,
  view: 2,
  function: 3,
  keyword: 4
};

export interface CompletionItem {
  kind: CompletionKind;
  label: string;
  /** Text that replaces the word at the cursor. */
  insert: string;
  detail: string;
}

export interface Completion {
  from: number;
  to: number;
  items: CompletionItem[];
}

type TokenKind = 'word' | 'quoted' | 'string' | 'comment' | 'symbol';

interface Token {
  kind: TokenKind;
  /** Name without quotes for "quoted", else the text as typed. */
  text: string;
  start: number;
  end: number;
  closed: boolean;
}

/** Tokens inside ( ), as one item of the level above. */
interface Group {
  kind: 'group';
  items: Node[];
  start: number;
  end: number;
}

type Node = Token | Group;

interface Column {
  name: string;
  detail: string;
}

interface Source {
  /** Alias, or the table name without one. */
  name: string;
  /** Table behind the alias. */
  table?: string;
  columns: Column[];
}

interface NamedSource extends Source {
  kind: 'table' | 'view' | 'source';
}

const CLOSING_QUOTE: Record<string, string> = { '"': '"', '`': '`', '[': ']', "'": "'" };
const MAX_ITEMS = 50;
const MAX_DEPTH = 100;
/** Limit of SQLite for one table or result. */
const MAX_COLUMNS = 2000;

function tokenize(sql: string, offset = 0): Token[] {
  const tokens: Token[] = [];
  const pattern = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\p{L}\p{N}_$]+|[^\s]/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sql))) {
    const start = match.index;
    let text = match[0];
    let kind: TokenKind = 'symbol';
    let closed = true;
    const quote = CLOSING_QUOTE[text[0]];
    if (quote) {
      let end = start + 1;
      let name = '';
      closed = false;
      while (end < sql.length && !closed) {
        if (sql[end] !== quote) name += sql[end++];
        else if (quote !== ']' && sql[end + 1] === quote) {
          name += quote;
          end += 2;
        } else {
          closed = true;
          end++;
        }
      }
      pattern.lastIndex = end;
      kind = quote === "'" ? 'string' : 'quoted';
      text = name;
    } else if (/^(--|\/\*)/.test(text)) {
      kind = 'comment';
      closed = text.startsWith('/*') && text.length >= 4 && text.endsWith('*/');
    } else if (/^[\p{L}\p{N}_$]/u.test(text)) {
      kind = 'word';
    }
    tokens.push({ kind, text, start: start + offset, end: pattern.lastIndex + offset, closed });
  }
  return tokens;
}

/** Tokens of the SQL around the cursor, and the name that is typed there. */
function readAtCursor(sql: string, cursor: number) {
  const all = tokenize(sql);
  const current = all.find((t) => t.start < cursor && cursor <= t.end);
  const result = (tokens: Token[], from: number, to: number, typed: string, quoted: boolean) => ({
    tokens: tokens.filter((t) => t.kind !== 'comment'),
    from,
    to,
    typed,
    quoted
  });
  if (!current || current.kind === 'symbol') return result(all, cursor, cursor, '', false);

  const inside = cursor < current.end || !current.closed;
  if (current.kind === 'comment' || current.kind === 'string') {
    return inside ? null : result(all, cursor, cursor, '', false);
  }
  if (current.kind === 'word') {
    if (/^\p{N}/u.test(current.text)) return null;
    const typed = sql.slice(current.start, cursor);
    return result(all.filter((t) => t !== current), current.start, current.end, typed, false);
  }
  if (!inside) return null;

  // The closing quote may belong to a later name, as in: SELECT "na| FROM "my table"
  const rest = sql.slice(cursor, current.end);
  const isOwnQuote =
    current.closed &&
    !/[\n,;()=]/.test(rest) &&
    !rest.split(/[^A-Za-z]+/).some((word) => SQLITE_KEYWORDS.has(word.toUpperCase()));
  const to = isOwnQuote ? current.end : cursor;
  const before = all.filter((t) => t.end <= current.start);
  return result(
    [...before, ...tokenize(sql.slice(to), to)],
    current.start,
    to,
    sql.slice(current.start + 1, cursor),
    true
  );
}

/** Every level of ( ) around the cursor in its statement, outer first. Null when it is too deep. */
function parseStatement(tokens: Token[], cursor: number): Node[][] | null {
  const isEnd = (t: Token) => t.kind === 'symbol' && t.text === ';';
  const first = tokens.findLastIndex((t) => isEnd(t) && t.end <= cursor) + 1;
  const last = tokens.findIndex((t) => isEnd(t) && t.start >= cursor);
  const statement = tokens.slice(first, last < 0 ? undefined : last);

  const root: Node[] = [];
  const open: Group[] = [];
  let path: Node[][] | null = null;
  const levels = () => [root, ...open.map((g) => g.items)];
  for (const token of statement) {
    if (token.start >= cursor) path ??= levels();
    const level = open.at(-1)?.items ?? root;
    if (token.kind === 'symbol' && token.text === '(') {
      const group: Group = { kind: 'group', items: [], start: token.start, end: Infinity };
      if (open.length === MAX_DEPTH) return null;
      level.push(group);
      open.push(group);
    } else if (token.kind === 'symbol' && token.text === ')') {
      const group = open.pop();
      if (group) group.end = token.end;
    } else {
      level.push(token);
    }
  }
  return path ?? levels();
}

const isWord = (node: Node | undefined, ...words: string[]) =>
  node?.kind === 'word' && words.includes(node.text.toUpperCase());
const isSymbol = (node: Node | undefined, text: string) =>
  node?.kind === 'symbol' && node.text === text;
const isName = (node: Node | undefined): node is Token =>
  node?.kind === 'quoted' ||
  (node?.kind === 'word' &&
    !/^\p{N}/u.test(node.text) &&
    !SQLITE_KEYWORDS.has(node.text.toUpperCase()));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Each SELECT of "a UNION b" has its own tables. */
function splitCompound(level: Node[]): Node[][] {
  const parts: Node[][] = [[]];
  for (const node of level) {
    if (isWord(node, 'UNION', 'INTERSECT', 'EXCEPT')) parts.push([]);
    else parts.at(-1)!.push(node);
  }
  return parts;
}

function partAt(level: Node[], cursor: number): Node[] {
  const parts = splitCompound(level);
  return parts.findLast((part) => part.length > 0 && part[0].start < cursor) ?? parts[0];
}

/** Tables made by WITH, added to the known ones. */
function readWith(level: Node[], known: NamedSource[]): NamedSource[] {
  if (!isWord(level[0], 'WITH')) return known;
  let result = known;
  for (let i = isWord(level[1], 'RECURSIVE') ? 2 : 1; isName(level[i]); i++) {
    const name = (level[i++] as Token).text;
    let names: string[] | null = null;
    const next = level[i];
    if (next?.kind === 'group') {
      names = next.items.filter(isName).map((n) => n.text);
      i++;
    }
    while (isWord(level[i], 'AS', 'NOT', 'MATERIALIZED')) i++;
    const body = level[i];
    const columns = names?.map((column) => ({ name: column, detail: name })) ?? [];
    // Known before its body is read, because a recursive table uses itself
    const source: NamedSource = { name, kind: 'source', columns };
    result = [source, ...result];
    if (!names && body?.kind === 'group') {
      source.columns = outputColumns(body.items, result).map((c) => ({ ...c, detail: name }));
    }
    if (!isSymbol(level[i + 1], ',')) break;
    i++;
  }
  return result;
}

const FROM_END = ['WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'WINDOW', 'SELECT', 'VALUES', 'RETURNING'];

/** Tables and subqueries in FROM and JOIN of one SELECT, by alias. */
function readSources(select: Node[], known: NamedSource[]): Source[] {
  const sources: Source[] = [];
  let inFrom = false;
  let expectSource = false;
  for (let i = 0; i < select.length; i++) {
    const node = select[i];
    if (isWord(node, 'FROM', 'JOIN')) {
      inFrom = expectSource = true;
      continue;
    }
    if (isWord(node, ...FROM_END)) inFrom = expectSource = false;
    if (inFrom && isSymbol(node, ',')) expectSource = true;
    if (!expectSource || !(node.kind === 'group' || isName(node))) continue;

    expectSource = false;
    let name = '';
    let table: string | undefined;
    let columns: Column[] = [];
    if (node.kind === 'group') {
      if (isWord(node.items[0], 'SELECT', 'WITH', 'VALUES')) columns = outputColumns(node.items, known);
      else sources.push(...readSources([{ ...node, kind: 'word', text: 'FROM', closed: true }, ...node.items], known));
    } else {
      let target: Token = node;
      let candidates = known;
      if (isSymbol(select[i + 1], '.')) {
        const qualified = select[i + 2];
        // The cursor is after "main."
        if (!isName(qualified)) continue;
        target = qualified;
        candidates = known.filter((k) => k.kind !== 'source');
        i += 2;
      }
      name = table = target.text;
      columns = candidates.find((k) => same(k.name, name))?.columns ?? [];
    }
    if (isWord(select[i + 1], 'AS')) i++;
    const alias = select[i + 1];
    if (isName(alias)) {
      name = alias.text;
      i++;
    }
    if (name || columns.length > 0) sources.push({ name, table, columns });
  }
  return sources;
}

/** True for "name", "t.name", "expr AS name" and "expr name", but not for "a + name". */
function isOutputName(item: Node[]): boolean {
  const previous = item.at(-2);
  if (!previous || isSymbol(previous, '.')) return item.length <= 3;
  if (previous.kind !== 'word') return previous.kind !== 'symbol';
  const isKeyword = SQLITE_KEYWORDS.has(previous.text.toUpperCase());
  return !isKeyword || isWord(previous, 'AS', 'END', 'NULL');
}

/** Column names that a SELECT returns, when they can be known without running it. */
function outputColumns(level: Node[], outer: NamedSource[]): Column[] {
  const known = readWith(level, outer);
  const select = splitCompound(level)[0];
  const start = select.findIndex((n) => isWord(n, 'SELECT'));
  if (start < 0) return [];
  const sources = readSources(select.slice(start), known);
  const fromIndex = select.findIndex((n, i) => i > start && isWord(n, 'FROM', ...FROM_END));
  const list = select.slice(start + 1, fromIndex < 0 ? undefined : fromIndex);

  const columns: Column[] = [];
  let item: Node[] = [];
  const finish = () => {
    const last = item.at(-1);
    if (isSymbol(last, '*') && item.length <= 3) {
      const owner = item.length === 3 ? item[0] : null;
      for (const s of sources) if (!isName(owner ?? undefined) || same(s.name, (owner as Token).text)) columns.push(...s.columns);
    } else if (isName(last) && isOutputName(item)) {
      columns.push({ name: last.text, detail: '' });
    }
    item = [];
  };
  for (const node of list) {
    if (columns.length > MAX_COLUMNS) return columns.slice(0, MAX_COLUMNS);
    if (isSymbol(node, ',')) finish();
    else if (!(item.length === 0 && isWord(node, 'DISTINCT', 'ALL'))) item.push(node);
  }
  finish();
  return columns;
}

export function quoteIdentIfNeeded(name: string): string {
  const isPlain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !SQLITE_KEYWORDS.has(name.toUpperCase());
  return isPlain ? name : escapeIdent(name);
}

/** 0 is the best match, null is no match. */
function matchRank(item: CompletionItem, typed: string): number | null {
  const label = item.label.toLowerCase();
  const text = typed.toLowerCase();
  if (label === text) return 0;
  if (label.startsWith(text)) return 1;
  const isShared = item.kind === 'keyword' || item.kind === 'function';
  return !isShared && text.length >= 2 && label.includes(text) ? 2 : null;
}

/**
 * Suggestions for the word at the cursor, or null when there is nothing useful.
 * "asked" is true when the user asked for them, so an empty word is fine.
 */
export function completeSql(
  sql: string,
  cursor: number,
  schema: Pick<SchemaSnapshot, 'tables' | 'views'>,
  asked = false
): Completion | null {
  const at = readAtCursor(sql, cursor);
  if (!at) return null;
  const path = parseStatement(at.tokens, at.from);
  if (!path) return null;
  const level = path.at(-1)!;
  const before = level.filter((n) => n.end <= at.from);
  const previous = before.at(-1);
  const afterDot = isSymbol(previous, '.');
  if (!at.typed && !at.quoted && !afterDot && !asked) return null;
  if (isWord(previous, 'AS', 'WITH', 'RECURSIVE')) return null;

  const quote = at.quoted ? escapeIdent : quoteIdentIfNeeded;
  const objects: NamedSource[] = [...schema.tables, ...schema.views].map((o) => ({
    name: o.name,
    kind: o.type === 'view' ? 'view' : 'table',
    columns: o.columns.map((c) => ({ name: c.name, detail: c.type }))
  }));
  // Inner names hide outer names
  const known = path.reduce((found, items) => readWith(items, found), objects);
  const usedNames = new Set<string>();
  const sources = path
    .map((items) => readSources(partAt(items, at.from), known))
    .reverse()
    .flat()
    .filter(({ name }) => !name || isNew(usedNames, name.toLowerCase()));

  const columnItems = (source: Source, prefix = ''): CompletionItem[] =>
    source.columns.map((c) => ({
      kind: 'column',
      label: c.name,
      insert: prefix + quote(c.name),
      detail: [source.name, c.detail].filter(Boolean).join(' · ')
    }));
  const objectItems = (): CompletionItem[] => {
    const names = new Set<string>();
    return known
      .filter((o) => isNew(names, o.name.toLowerCase()))
      .map((o) => ({
        kind: o.kind,
        label: o.name,
        insert: quote(o.name),
        detail: o.kind === 'source' ? 'WITH' : o.kind
      }));
  };
  const keywordItems = (): CompletionItem[] => {
    const isLower = at.typed !== '' && at.typed === at.typed.toLowerCase();
    return SUGGESTED_KEYWORDS.map((word) => {
      const text = isLower ? word.toLowerCase() : word;
      return { kind: 'keyword', label: text, insert: text, detail: '' };
    });
  };

  const clause = partAt(level, at.from).filter((n) => n.end <= at.from);
  let items: CompletionItem[];
  if (afterDot) {
    const owner = before.at(-2);
    if (owner?.kind !== 'word' && owner?.kind !== 'quoted') return null;
    const inScope = sources.find((s) => same(s.name, owner.text));
    // An alias hides the table name
    if (!inScope && sources.some((s) => s.table && same(s.table, owner.text))) return null;
    const source = inScope ?? known.find((k) => same(k.name, owner.text));
    if (source) items = columnItems(source);
    else if (same(owner.text, 'main')) items = objectItems().filter((o) => o.kind !== 'source');
    else return null;
  } else if (expectsTable(clause)) {
    items = objectItems();
  } else if (isName(clause.at(-1)) && expectsTable(clause.slice(0, -1))) {
    // Here the user types an alias, or the next keyword
    if (at.typed.length < 2 && !asked) return null;
    items = keywordItems();
  } else {
    const count = new Map<string, number>();
    for (const s of sources) {
      for (const c of s.columns) {
        const key = c.name.toLowerCase();
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
    // Without a FROM yet, every column is possible
    const owners = sources.length > 0 ? sources : objects;
    items = owners.flatMap((s) =>
      columnItems(s).map((item) =>
        // The same name in two tables is an error in SQLite without the table name
        (count.get(item.label.toLowerCase()) ?? 0) > 1 && s.name
          ? { ...item, insert: `${quoteIdentIfNeeded(s.name)}.${item.insert}` }
          : item
      )
    );
    items.push(
      ...sources
        .filter((s) => s.name)
        .map((s): CompletionItem => ({ kind: 'source', label: s.name, insert: quote(s.name), detail: 'in FROM' }))
    );
    if (sources.length === 0) items.push(...objectItems());
    if (!at.quoted) {
      const paren = sql[at.to] === '(' ? '' : '(';
      items.push(
        ...FUNCTIONS.map((f): CompletionItem => ({ kind: 'function', label: f, insert: f + paren, detail: 'function' })),
        ...keywordItems()
      );
    }
  }

  const seen = new Set<string>();
  const ranked = items
    .map((item, index) => ({ item, index, rank: matchRank(item, at.typed) }))
    .filter((x): x is typeof x & { rank: number } => x.rank !== null)
    .sort((a, b) => a.rank - b.rank || KIND_ORDER[a.item.kind] - KIND_ORDER[b.item.kind] || a.index - b.index)
    .map((x) => x.item)
    .filter((item) => isNew(seen, item.insert))
    .slice(0, MAX_ITEMS);
  if (ranked.length === 0) return null;
  // The word is complete: do not take Enter or Tab from the user
  if (!asked && same(ranked[0].insert, sql.slice(at.from, cursor))) return null;
  return { from: at.from, to: at.to, items: ranked };
}

function isNew(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

/** True after FROM, JOIN, and a comma between tables. */
function expectsTable(before: Node[]): boolean {
  const previous = before.at(-1);
  if (isWord(previous, 'FROM', 'JOIN')) return true;
  if (!isSymbol(previous, ',')) return false;
  const clause = before.findLast((n) => isWord(n, 'FROM', 'JOIN', 'ON', 'USING', 'SELECT', ...FROM_END));
  return isWord(clause, 'FROM', 'JOIN');
}
