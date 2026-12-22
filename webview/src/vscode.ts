import type { QueryPlan } from '@shared/db/queryPlan';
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
  TableStatsResponse
} from '@shared/db/types';
import type {
  ExtensionToWebviewMessage,
  SaveResult,
  WebviewToExtensionMessage
} from '@shared/protocol/messages';

interface VsCodeApi {
  postMessage(message: WebviewToExtensionMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

type PendingRequest = {
  type: WebviewToExtensionMessage['type'];
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
};

class HostBridge {
  private readonly api: VsCodeApi | null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly listeners = new Set<(msg: ExtensionToWebviewMessage) => void>();
  private readonly busyListeners = new Set<() => void>();
  private counter = 0;

  constructor() {
    this.api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
    window.addEventListener('message', (event: MessageEvent<ExtensionToWebviewMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'response') {
        const entry = this.pending.get(msg.requestId);
        if (entry) {
          this.pending.delete(msg.requestId);
          this.busyListeners.forEach((notify) => notify());
          if (msg.ok) {
            entry.resolve(msg.data);
          } else {
            entry.reject(new Error(msg.error));
          }
        }
        return;
      }
      for (const listener of this.listeners) {
        listener(msg);
      }
    });
  }

  subscribe(listener: (msg: ExtensionToWebviewMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeBusy = (listener: () => void): (() => void) => {
    this.busyListeners.add(listener);
    return () => this.busyListeners.delete(listener);
  };

  hasPending = (): boolean => this.pending.size > 0;

  /** Exports have their own progress message with a Cancel button. */
  isBusy = (): boolean =>
    [...this.pending.values()].some(({ type }) => type !== 'export' && type !== 'exportSvg');

  post(msg: WebviewToExtensionMessage): void {
    this.api?.postMessage(msg);
  }

  private request<T>(build: (requestId: string) => WebviewToExtensionMessage): Promise<T> {
    if (!this.api) {
      return Promise.reject(new Error('VS Code webview API is not available in this context.'));
    }
    const requestId = `req_${++this.counter}_${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      const message = build(requestId);
      this.pending.set(requestId, {
        type: message.type,
        resolve: (data) => resolve(data as T),
        reject
      });
      this.busyListeners.forEach((notify) => notify());
      this.api!.postMessage(message);
    });
  }

  ready(): void {
    this.post({ type: 'ready' });
  }

  reload(): void {
    this.post({ type: 'reload' });
  }

  copyText(text: string, label?: string): void {
    this.post({ type: 'copyText', text, label });
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  saveQueryHistory(history: QueryHistoryEntry[]): void {
    this.post({ type: 'saveQueryHistory', history });
  }

  saveErLayout(layout: ErLayout): void {
    this.post({ type: 'saveErLayout', layout });
  }

  getSchema(forceRefresh = false): Promise<SchemaSnapshot> {
    return this.request<SchemaSnapshot>((requestId) => ({
      type: 'getSchema',
      requestId,
      forceRefresh
    }));
  }

  getRows(payload: RowsRequest): Promise<RowsResponse> {
    return this.request<RowsResponse>((requestId) => ({
      type: 'getRows',
      requestId,
      payload
    }));
  }

  runQuery(sql: string, maxRows?: number): Promise<QueryResponse> {
    return this.request<QueryResponse>((requestId) => ({
      type: 'runQuery',
      requestId,
      sql,
      maxRows
    }));
  }

  getQueryPlan(sql: string): Promise<QueryPlan> {
    return this.request((requestId) => ({ type: 'getQueryPlan', requestId, sql }));
  }

  getTableStats(table: string): Promise<TableStatsResponse> {
    return this.request<TableStatsResponse>((requestId) => ({
      type: 'getTableStats',
      requestId,
      table
    }));
  }

  getCellDetail(payload: CellDetailRequest): Promise<CellDetailResponse> {
    return this.request<CellDetailResponse>((requestId) => ({
      type: 'getCellDetail',
      requestId,
      payload
    }));
  }

  /** Stops everything that runs on the database, and opens it again. */
  cancel(): void {
    this.post({ type: 'cancel' });
  }

  exportData(request: ExportRequest, format: ExportFormat): Promise<SaveResult> {
    return this.request((requestId) => ({ type: 'export', requestId, request, format }));
  }

  exportSvg(fileName: string, svgContent: string): Promise<SaveResult> {
    return this.request((requestId) => ({
      type: 'exportSvg',
      requestId,
      fileName,
      svgContent
    }));
  }
}

export const host = new HostBridge();
