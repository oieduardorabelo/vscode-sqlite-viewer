/** One row of EXPLAIN QUERY PLAN. */
export interface PlanRow {
  id: number;
  parent: number;
  detail: string;
}

export type PlanStepKind = 'fullScan' | 'autoIndex' | 'indexScan' | 'search' | 'sort' | 'other';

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
  search: { label: 'Search', hint: 'Goes to the matching rows with an index or key.', isSlow: false },
  sort: { label: 'Sort', hint: 'Collects rows in a temporary B-tree to sort or group them.', isSlow: false },
  other: { label: 'Step', hint: '', isSlow: false }
};

export function parseQueryPlan(rows: PlanRow[]): QueryPlan {
  // Subqueries and WITH have steps of their own, so reading their result is not a table scan
  const temporary = new Set(
    rows.map((r) => /^(?:CO-ROUTINE|MATERIALIZE) (.+)$/.exec(r.detail)?.[1]).filter((n) => n !== undefined)
  );
  const fullScans: string[] = [];
  const kindOf = (detail: string): PlanStepKind => {
    if (detail.startsWith('USE TEMP B-TREE')) return 'sort';
    if (detail.startsWith('SEARCH ')) return / USING AUTOMATIC /.test(detail) ? 'autoIndex' : 'search';
    if (!detail.startsWith('SCAN ') || /CONSTANT ROWS?$| VIRTUAL TABLE /.test(detail)) return 'other';
    if (/ USING (?:COVERING )?INDEX /.test(detail)) return 'indexScan';
    const name = detail.slice('SCAN '.length).replace(/ (?:LEFT|RIGHT|FULL)-JOIN$/, '');
    if (temporary.has(name) || /^\((?:subquery|join)-\d+\)$/.test(name)) return 'other';
    fullScans.push(name);
    return 'fullScan';
  };

  const steps: PlanStep[] = [];
  const byId = new Map<number, PlanStep>();
  for (const { id, parent, detail } of rows) {
    const step: PlanStep = { kind: kindOf(detail), detail, children: [] };
    byId.set(id, step);
    (byId.get(parent)?.children ?? steps).push(step);
  }
  return { steps, fullScans };
}
