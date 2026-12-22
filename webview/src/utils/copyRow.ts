import type { ForeignKeyJump } from '@shared/db/foreignKeys';
import type { CellDetailRequest, CellValue } from '@shared/db/types';
import { isTruncatedTextCell } from '@shared/db/types';
import { host } from '../vscode';
import { cellToPlainString } from './format';

type TableCellRequest = Extract<CellDetailRequest, { source: 'table' }>;

export interface GridRow {
  columns: string[];
  values: CellValue[];
  request: Omit<TableCellRequest, 'column'>;
}

interface LoadedCell {
  value: CellValue;
  cut: boolean;
}

/** Grid cells hold only a preview of long text, so load the full text before copy. */
async function loadCell(row: GridRow, colIndex: number): Promise<LoadedCell> {
  const value = row.values[colIndex];
  if (!isTruncatedTextCell(value)) return { value, cut: false };
  const detail = await host.getCellDetail({ ...row.request, column: row.columns[colIndex] });
  return { value: detail.text ?? '', cut: detail.truncated };
}

/** Replaces grid previews with the full key text, so the jump finds the exact row. */
export async function loadJump(jump: ForeignKeyJump, row: GridRow): Promise<ForeignKeyJump> {
  const match = await Promise.all(
    jump.match.map(async (m) => {
      if (!m.isPreview) return m;
      const { value, cut } = await loadCell(row, row.columns.indexOf(m.fromColumn));
      if (cut || typeof value !== 'string') throw new Error(`${m.fromColumn} is too long to match.`);
      return { ...m, value, isPreview: false };
    })
  );
  return { ...jump, match };
}

function copy(text: string, label: string, cells: LoadedCell[]): void {
  const cut = cells.some((c) => c.cut);
  host.copyText(text, cut ? `${label} (very long text was cut)` : label);
}

export async function copyCell(row: GridRow, colIndex: number): Promise<void> {
  const cell = await loadCell(row, colIndex);
  copy(cellToPlainString(cell.value), row.columns[colIndex], [cell]);
}

export type RowCopyFormat = 'json' | 'markdown';

const escapeMarkdown = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r\n?|\n/g, ' ');

const ROW_FORMATS: Record<
  RowCopyFormat,
  { label: string; format: (columns: string[], values: CellValue[]) => string }
> = {
  json: {
    label: 'row as JSON',
    format: (columns, values) =>
      JSON.stringify(
        Object.fromEntries(
          columns.map((col, i) => {
            const v = values[i];
            return [col, v !== null && typeof v === 'object' ? cellToPlainString(v) : v];
          })
        ),
        null,
        2
      )
  },
  markdown: {
    label: 'row as Markdown',
    format: (columns, values) =>
      [
        columns.map(escapeMarkdown),
        columns.map(() => '---'),
        values.map((v) => escapeMarkdown(cellToPlainString(v)))
      ]
        .map((cells) => `| ${cells.join(' | ')} |`)
        .join('\n')
  }
};

export async function copyRow(row: GridRow, format: RowCopyFormat): Promise<void> {
  const cells = await Promise.all(row.columns.map((_, i) => loadCell(row, i)));
  const spec = ROW_FORMATS[format];
  copy(spec.format(row.columns, cells.map((c) => c.value)), spec.label, cells);
}
