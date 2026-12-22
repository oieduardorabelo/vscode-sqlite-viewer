import type {
  CellDetailRequest,
  CellDetailResponse,
  ExportFormat,
  FilterRule,
  QueryHistoryEntry,
  QueryResponse,
  RowsRequest,
  RowsResponse,
  SchemaSnapshot,
  SortSpec,
  TableStatsResponse,
  ViewerConfig
} from '../db/types';

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'reload' }
  | { type: 'getSchema'; requestId: string; forceRefresh?: boolean }
  | { type: 'getRows'; requestId: string; payload: RowsRequest }
  | { type: 'runQuery'; requestId: string; sql: string; maxRows?: number }
  | { type: 'getTableStats'; requestId: string; table: string }
  | { type: 'getCellDetail'; requestId: string; payload: CellDetailRequest }
  | {
      type: 'exportTable';
      requestId: string;
      table: string;
      format: ExportFormat;
      sort?: SortSpec | null;
      search?: string;
      filters?: FilterRule[];
    }
  | { type: 'exportQuery'; requestId: string; sql: string; format: ExportFormat }
  | { type: 'exportSvg'; requestId: string; fileName: string; svgContent: string }
  | { type: 'saveQueryHistory'; history: QueryHistoryEntry[] }
  | { type: 'copyText'; text: string; label?: string };

export type ExtensionToWebviewMessage =
  | {
      type: 'init';
      schema: SchemaSnapshot;
      config: ViewerConfig;
      queryHistory: QueryHistoryEntry[];
    }
  | { type: 'fileChanged' }
  | { type: 'loadError'; message: string }
  | { type: 'response'; requestId: string; ok: true; data: ResponsePayload }
  | { type: 'response'; requestId: string; ok: false; error: string };

export type ResponsePayload =
  | SchemaSnapshot
  | RowsResponse
  | QueryResponse
  | TableStatsResponse
  | CellDetailResponse
  | { saved: boolean; path?: string };
