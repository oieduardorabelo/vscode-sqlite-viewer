export interface BlobCell {
  kind: 'blob';
  byteLength: number;
  hexPreview: string;
  /** Of the full value, so equal previews can be told apart. */
  hash: string;
  mime?: string;
}

export interface TextCellTruncated {
  kind: 'text_truncated';
  preview: string;
  totalLength: number;
  /** Of the full value, so equal previews can be told apart. */
  hash: string;
}

/** Integer over 2^53, which a JavaScript number would round. */
export interface BigIntCell {
  kind: 'bigint';
  digits: string;
}

export type CellValue = null | number | string | BlobCell | TextCellTruncated | BigIntCell;

/** Full value as read from SQLite. bigint is only used when a number would round it. */
export type RawValue = null | number | bigint | string | Uint8Array;

export function isBigIntCell(value: CellValue): value is BigIntCell {
  return typeof value === 'object' && value !== null && value.kind === 'bigint';
}

export function isBlobCell(value: CellValue): value is BlobCell {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'blob';
}

export function isTruncatedTextCell(value: CellValue): value is TextCellTruncated {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'text_truncated'
  );
}

export interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  pk: number;
  isForeignKey: boolean;
  isGenerated: boolean;
}

export interface ForeignKeyInfo {
  id: number;
  seq: number;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  targetExists: boolean;
  onUpdate: string;
  onDelete: string;
}

export interface IndexInfo {
  name: string;
  tableName: string;
  unique: boolean;
  sql: string | null;
  columns: string[];
}

export interface TriggerInfo {
  name: string;
  tableName: string;
  sql: string | null;
}

export interface TableInfo {
  name: string;
  type: 'table' | 'view';
  rowCount: number | null;
  sql: string | null;
  withoutRowId: boolean;
  isVirtual: boolean;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  indexes: IndexInfo[];
}

export interface DbMetadata {
  fileName: string;
  fileSizeBytes: number;
  sqliteVersion: string;
  pageSize: number;
  pageCount: number;
  encoding: string;
  journalMode: string;
  foreignKeysEnabled: boolean;
  userVersion: number;
  applicationId: number;
  /** Pages with recent changes, read from the -wal file. */
  walPages: number;
  tableCount: number;
  viewCount: number;
  indexCount: number;
  triggerCount: number;
}

export interface SchemaSnapshot {
  metadata: DbMetadata;
  tables: TableInfo[];
  views: TableInfo[];
  indexes: IndexInfo[];
  triggers: TriggerInfo[];
}

export type FilterOperator =
  | 'contains'
  | 'equals'
  | 'not_equals'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'is_null'
  | 'is_not_null';

export interface FilterRule {
  id: string;
  column: string;
  op: FilterOperator;
  value: string;
}

export interface SortSpec {
  column: string;
  direction: 'asc' | 'desc';
}

export interface RowsRequest {
  table: string;
  page: number;
  pageSize: number;
  sort?: SortSpec | null;
  search?: string;
  filters?: FilterRule[];
}

export interface RowsResponse {
  table: string;
  columns: string[];
  columnTypes: string[];
  rows: CellValue[][];
  totalRows: number;
  filteredRows: number;
  page: number;
  pageSize: number;
  executionMs: number;
}

export interface QueryResponse {
  sql: string;
  columns: string[];
  rows: CellValue[][];
  rowCount: number;
  truncated: boolean;
  executionMs: number;
}

export interface NumericHistogramBin {
  label: string;
  min: number | BigIntCell;
  max: number | BigIntCell;
  count: number;
}

export interface TopValueItem {
  value: string;
  count: number;
  pct: number;
}

export interface ColumnStats {
  name: string;
  type: string;
  inferredKind: 'numeric' | 'text' | 'blob' | 'mixed' | 'empty';
  totalRows: number;
  nonNullCount: number;
  nullCount: number;
  nullPct: number;
  distinctCount: number;
  numeric?: {
    min: number | BigIntCell;
    max: number | BigIntCell;
    avg: number;
    median: number | BigIntCell;
    sum: number | BigIntCell;
    histogram: NumericHistogramBin[];
  };
  text?: {
    minLength: number;
    maxLength: number;
    avgLength: number;
  };
  topValues: TopValueItem[];
}

export interface TableStatsResponse {
  table: string;
  totalRows: number;
  columns: ColumnStats[];
  executionMs: number;
}

export type CellDetailRequest =
  | {
      source: 'table';
      table: string;
      column: string;
      rowOffset: number;
      sort?: SortSpec | null;
      search?: string;
      filters?: FilterRule[];
    }
  | {
      source: 'query';
      sql: string;
      columnIndex: number;
      rowIndex: number;
    };

export interface CellDetailResponse {
  kind: 'null' | 'number' | 'bigint' | 'text' | 'blob';
  /** Text, or all digits of a bigint. */
  text?: string;
  number?: number;
  byteLength?: number;
  base64?: string;
  hex?: string;
  mime?: string;
  truncated: boolean;
  totalLength?: number;
}

export type ExportFormat = 'csv' | 'json' | 'sql' | 'md';

export type ExportRequest =
  | {
      source: 'table';
      table: string;
      sort?: SortSpec | null;
      search?: string;
      filters?: FilterRule[];
    }
  | { source: 'query'; sql: string };

export interface QueryHistoryEntry {
  id: string;
  sql: string;
  executedAt: number;
  executionMs: number;
  rowCount: number;
  error?: string;
}

export interface ViewerConfig {
  defaultPageSize: number;
  maxQueryRows: number;
  autoReload: boolean;
}

/** How the user arranged the ER diagram of one file. */
export interface ErLayout {
  /** Only set after the user moves a table. Else the automatic layout is used. */
  positions: Record<string, { x: number; y: number }>;
  compact: boolean;
  showViews: boolean;
}
