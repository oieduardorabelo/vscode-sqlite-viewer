import type { CellValue, ForeignKeyInfo, TableInfo } from './types';

export interface ForeignKeyJump {
  table: string;
  match: { column: string; value: string }[];
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * PRAGMA foreign_key_list returns names as typed in the DDL, and no target column
 * for `REFERENCES parent`. Map both to the real parent table and column names.
 */
export function resolveForeignKeyTargets(tables: TableInfo[]): void {
  for (const table of tables) {
    for (const fk of table.foreignKeys) {
      const parent = tables.find((t) => sameName(t.name, fk.toTable));
      const column = parent?.columns.find((c) =>
        fk.toColumn ? sameName(c.name, fk.toColumn) : c.pk === fk.seq + 1
      );
      if (parent) fk.toTable = parent.name;
      if (column) fk.toColumn = column.name;
      fk.targetExists = Boolean(column);
    }
  }
}

/** Finds the parent row for a cell. Composite keys match on all their columns. */
export function getForeignKeyJump(
  foreignKeys: ForeignKeyInfo[],
  columns: string[],
  row: CellValue[],
  column: string
): ForeignKeyJump | null {
  const ids = new Set(foreignKeys.filter((fk) => fk.fromColumn === column).map((fk) => fk.id));
  for (const id of ids) {
    const parts = foreignKeys.filter((fk) => fk.id === id);
    const match: ForeignKeyJump['match'] = [];
    for (const part of parts) {
      const value = row[columns.indexOf(part.fromColumn)];
      if (!part.targetExists || (typeof value !== 'number' && typeof value !== 'string')) break;
      match.push({ column: part.toColumn, value: String(value) });
    }
    if (match.length === parts.length) return { table: parts[0].toTable, match };
  }
  return null;
}

export function describeForeignKeyJump(jump: ForeignKeyJump): string {
  return `${jump.table} (${jump.match.map((m) => `${m.column} = ${m.value}`).join(', ')})`;
}
