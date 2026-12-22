import { blobLiteral, bytesToBase64 } from './sqlUtils';
import type { ExportFormat, RawValue } from './types';

interface ExportFormatSpec {
  label: string;
  fileFilter: string;
  begin: (columns: string[]) => string;
  /** Text of one row, with the separator from the row before it. */
  row: (columns: string[], values: RawValue[], index: number) => string;
  end: (rowCount: number) => string;
}

function csvField(value: RawValue): string {
  if (value === null) return '';
  const text =
    value instanceof Uint8Array ? blobLiteral(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function jsonValue(value: RawValue): unknown {
  if (value instanceof Uint8Array) {
    return { __blob: true, byteLength: value.byteLength, base64: bytesToBase64(value) };
  }
  // JSON readers round integers over 2^53, so keep all digits as text
  return typeof value === 'bigint' ? value.toString() : value;
}

export const EXPORT_FORMATS: Record<ExportFormat, ExportFormatSpec> = {
  csv: {
    label: 'CSV',
    fileFilter: 'CSV Files',
    begin: (columns) => columns.map(csvField).join(','),
    row: (_columns, values) => `\r\n${values.map(csvField).join(',')}`,
    end: () => ''
  },
  json: {
    label: 'JSON',
    fileFilter: 'JSON Files',
    begin: () => '[',
    row: (columns, values, index) => {
      const object = Object.fromEntries(columns.map((c, i) => [c, jsonValue(values[i])]));
      // As a list of one, without its [ and ], so the indent is right
      return `${index === 0 ? '' : ','}${JSON.stringify([object], null, 2).slice(1, -2)}`;
    },
    end: (rowCount) => (rowCount === 0 ? ']' : '\n]')
  }
};
