import type { QueryPlan } from '../db/queryPlan';
import type {
  CellDetailRequest,
  CellDetailResponse,
  ErLayout,
  ExportFormat,
  ExportRequest,
  QueryHistoryEntry,
  QueryResponse,
  RowsRequest,
  RowsResponse,
  SchemaSnapshot,
  TableStatsResponse,
  ViewerConfig
} from '../db/types';

export interface SaveResult {
  saved: boolean;
  path?: string;
}

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'reload' }
  | { type: 'getSchema'; requestId: string; forceRefresh?: boolean }
  | { type: 'getRows'; requestId: string; payload: RowsRequest }
  | { type: 'runQuery'; requestId: string; sql: string; maxRows?: number }
  | { type: 'getQueryPlan'; requestId: string; sql: string }
  | { type: 'getTableStats'; requestId: string; table: string }
  | { type: 'getCellDetail'; requestId: string; payload: CellDetailRequest }
  | { type: 'export'; requestId: string; request: ExportRequest; format: ExportFormat }
  | { type: 'cancel' }
  | { type: 'exportSvg'; requestId: string; fileName: string; svgContent: string }
  | { type: 'saveQueryHistory'; history: QueryHistoryEntry[] }
  | { type: 'saveErLayout'; layout: ErLayout }
  | { type: 'copyText'; text: string; label?: string };

export type ExtensionToWebviewMessage =
  | {
      type: 'init';
      schema: SchemaSnapshot;
      config: ViewerConfig;
      queryHistory: QueryHistoryEntry[];
      erLayout: ErLayout | null;
    }
  | { type: 'fileChanged' }
  | { type: 'loadError'; message: string }
  | { type: 'response'; requestId: string; ok: true; data: ResponsePayload }
  | { type: 'response'; requestId: string; ok: false; error: string };

export type ResponsePayload =
  | SchemaSnapshot
  | RowsResponse
  | QueryResponse
  | QueryPlan
  | TableStatsResponse
  | CellDetailResponse
  | SaveResult;
