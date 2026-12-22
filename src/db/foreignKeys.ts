import { cellToFilterValue } from './sqlUtils';
import { isTruncatedTextCell, type CellValue, type ForeignKeyInfo, type TableInfo } from './types';

export interface ForeignKeyMatch {
  fromColumn: string;
  column: string;
  value: string;
  /** Long text: value is only the grid preview, load the full text before use. */
  isPreview: boolean;
}

export interface ForeignKeyJump {
  table: string;
  match: ForeignKeyMatch[];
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
      const cell = row[columns.indexOf(part.fromColumn)] ?? null;
      const isPreview = isTruncatedTextCell(cell);
      const value = isPreview ? cell.preview : cellToFilterValue(cell);
      if (!part.targetExists || value === null) break;
      match.push({ fromColumn: part.fromColumn, column: part.toColumn, value, isPreview });
    }
    if (match.length === parts.length) return { table: parts[0].toTable, match };
  }
  return null;
}

const shorten = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

export function describeForeignKeyJump(jump: ForeignKeyJump): string {
  return `${jump.table} (${jump.match.map((m) => `${m.column} = ${shorten(m.value)}`).join(', ')})`;
}
