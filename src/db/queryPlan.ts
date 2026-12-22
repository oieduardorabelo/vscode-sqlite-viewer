/** One row of EXPLAIN QUERY PLAN. */
export interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

export type PlanStepKind =
  | 'fullScan'
  | 'autoIndex'
  | 'indexScan'
  | 'virtual'
  | 'search'
  | 'sort'
  | 'other';

export interface PlanStep {
  kind: PlanStepKind;
  detail: string;
  children: PlanStep[];
}

export interface QueryPlan {
  steps: PlanStep[];
  /** Tables that are read completely, by the name in the query. */
  fullScans: string[];
}

export const PLAN_STEP_KINDS: Record<PlanStepKind, { label: string; hint: string; isSlow: boolean }> = {
  fullScan: {
    label: 'Full scan',
    hint: 'Reads every row of the table. For a large table, an index on the columns in WHERE or JOIN can help.',
    isSlow: true
  },
  autoIndex: {
    label: 'Temporary index',
    hint: 'Reads every row to build an index only for this query. A real index on these columns can help.',
    isSlow: true
  },
  indexScan: {
    label: 'Index scan',
    hint: 'Reads the whole index, often to get rows in order or because it has all needed columns.',
    isSlow: false
  },
  virtual: {
    label: 'Virtual table',
    hint: 'The virtual table itself decides how to read rows. This can be all rows.',
    isSlow: false
  },
  search: { label: 'Search', hint: 'Goes to the matching rows with an index or key.', isSlow: false },
  sort: { label: 'Sort', hint: 'Collects rows in a temporary B-tree to sort or group them.', isSlow: false },
  other: { label: 'Step', hint: '', isSlow: false }
};

export function parseQueryPlan(rows: PlanRow[]): QueryPlan {
  const temporaryName = (row: PlanRow) => /^(?:CO-ROUTINE|MATERIALIZE) (.+)$/.exec(row.detail)?.[1];
  const rowById = new Map(rows.map((row) => [row.id, row]));
  // Subqueries and WITH have steps of their own, so reading their result is not a table scan
  const temporary = new Set(rows.map(temporaryName));
  const isTemporary = (name: string, row: PlanRow): boolean => {
    if (!temporary.has(name)) return false;
    // Inside "MATERIALIZE x", x is a real table, except when a recursive table reads itself
    for (let at = rowById.get(row.parent); at; at = rowById.get(at.parent)) {
      if (at.detail === 'RECURSIVE STEP') return true;
      if (temporaryName(at) === name) return false;
    }
    return true;
  };
  const fullScans: string[] = [];
  const kindOf = (row: PlanRow): PlanStepKind => {
    const { detail } = row;
    if (detail.startsWith('USE TEMP B-TREE')) return 'sort';
    if (detail.startsWith('SEARCH ')) return / USING AUTOMATIC /.test(detail) ? 'autoIndex' : 'search';
    if (!detail.startsWith('SCAN ') || /CONSTANT ROWS?$/.test(detail)) return 'other';
    if (detail.includes(' VIRTUAL TABLE ')) return 'virtual';
    if (/ USING (?:COVERING )?INDEX /.test(detail)) return 'indexScan';
    const name = detail.slice('SCAN '.length).replace(/ (?:LEFT|RIGHT|FULL)-JOIN$/, '');
    if (isTemporary(name, row) || /^\((?:subquery|join)-\d+\)$/.test(name)) return 'other';
    fullScans.push(name);
    return 'fullScan';
  };

  const steps: PlanStep[] = [];
  const byId = new Map<number, PlanStep>();
  for (const row of rows) {
    const step: PlanStep = { kind: kindOf(row), detail: row.detail, children: [] };
    byId.set(row.id, step);
    (byId.get(row.parent)?.children ?? steps).push(step);
  }
  return { steps, fullScans };
}
