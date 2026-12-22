import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { SqliteService } from '../db/sqliteService';
import { safeFileName } from '../db/sqlUtils';
import type { QueryHistoryEntry, ViewerConfig } from '../db/types';
import type {
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage
} from '../protocol/messages';

const MAX_HISTORY_ITEMS = 50;

class SqliteDocument implements vscode.CustomDocument {
  readonly uri: vscode.Uri;
  readonly service: SqliteService;
  private readonly onDisposeCallback: () => void;

  constructor(uri: vscode.Uri, service: SqliteService, onDisposeCallback: () => void) {
    this.uri = uri;
    this.service = service;
    this.onDisposeCallback = onDisposeCallback;
  }

  dispose(): void {
    this.service.dispose();
    this.onDisposeCallback();
  }
}

export class SqliteEditorProvider implements vscode.CustomReadonlyEditorProvider<SqliteDocument> {
  public static readonly viewType = 'sqliteViewer.database';

  private wasmBinary: Uint8Array | null = null;

  constructor(private readonly context: vscode.ExtensionContext) {}

  private async getWasmBinary(): Promise<Uint8Array> {
    if (this.wasmBinary) return this.wasmBinary;
    const wasmUri = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'sql-wasm.wasm');
    this.wasmBinary = await vscode.workspace.fs.readFile(wasmUri);
    return this.wasmBinary;
  }

  private getConfig(): ViewerConfig {
    const cfg = vscode.workspace.getConfiguration('sqliteViewer');
    return {
      defaultPageSize: cfg.get<number>('defaultPageSize', 100),
      maxQueryRows: cfg.get<number>('maxQueryRows', 5000)
    };
  }

  private historyKey(uri: vscode.Uri): string {
    return `sqliteViewer.history.${uri.toString()}`;
  }

  private getQueryHistory(uri: vscode.Uri): QueryHistoryEntry[] {
    return this.context.workspaceState.get<QueryHistoryEntry[]>(this.historyKey(uri), []);
  }

  private async saveQueryHistory(uri: vscode.Uri, history: QueryHistoryEntry[]): Promise<void> {
    const trimmed = history.slice(0, MAX_HISTORY_ITEMS);
    await this.context.workspaceState.update(this.historyKey(uri), trimmed);
  }

  private async loadDatabaseIntoService(uri: vscode.Uri, service: SqliteService): Promise<void> {
    const stat = await vscode.workspace.fs.stat(uri);
    const maxFileSizeMb = vscode.workspace
      .getConfiguration('sqliteViewer')
      .get<number>('maxFileSizeMb', 150);
    const fileSizeMb = stat.size / (1024 * 1024);

    if (fileSizeMb > maxFileSizeMb) {
      const choice = await vscode.window.showWarningMessage(
        `${path.basename(uri.fsPath)} is ${fileSizeMb.toFixed(1)} MB (above the ${maxFileSizeMb} MB warning threshold). Loading it into WASM memory may be slow.`,
        'Load Anyway',
        'Cancel'
      );
      if (choice !== 'Load Anyway') {
        throw new Error(
          `Cancelled loading ${path.basename(uri.fsPath)} (${fileSizeMb.toFixed(1)} MB). Adjust sqliteViewer.maxFileSizeMb to raise this threshold.`
        );
      }
    }

    let hasWalFile = false;
    let walSizeBytes = 0;
    try {
      const walUri = uri.with({ path: `${uri.path}-wal` });
      const walStat = await vscode.workspace.fs.stat(walUri);
      if (walStat.size > 0) {
        hasWalFile = true;
        walSizeBytes = walStat.size;
      }
    } catch {
      // No WAL sidecar present
    }

    const [bytes, wasm] = await Promise.all([
      vscode.workspace.fs.readFile(uri),
      this.getWasmBinary()
    ]);

    await service.open(
      bytes,
      {
        fileName: path.basename(uri.fsPath || uri.path),
        fileSizeBytes: stat.size,
        hasWalFile,
        walSizeBytes
      },
      wasm
    );
  }

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): Promise<SqliteDocument> {
    const service = new SqliteService();
    return new SqliteDocument(uri, service, () => {
      // cleanup hook if needed later
    });
  }

  async resolveCustomEditor(
    document: SqliteDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    const webviewRoot = vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview');
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [webviewRoot]
    };

    webviewPanel.webview.html = this.buildWebviewHtml(webviewPanel.webview, webviewRoot);

    const post = (message: ExtensionToWebviewMessage): void => {
      void webviewPanel.webview.postMessage(message);
    };

    const loadAndInit = async (): Promise<void> => {
      try {
        await this.loadDatabaseIntoService(document.uri, document.service);
        const schema = document.service.getSchema(true);
        post({
          type: 'init',
          schema,
          config: this.getConfig(),
          queryHistory: this.getQueryHistory(document.uri)
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        post({ type: 'loadError', message });
      }
    };

    // Watch for on-disk changes (notify user to reload)
    const dir = vscode.Uri.joinPath(document.uri, '..');
    const baseName = path.basename(document.uri.fsPath || document.uri.path);
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(dir, baseName)
    );
    let changeTimer: NodeJS.Timeout | undefined;
    const notifyChanged = () => {
      if (changeTimer) clearTimeout(changeTimer);
      changeTimer = setTimeout(() => {
        post({ type: 'fileChanged' });
      }, 300);
    };
    const watchSubs = [
      watcher.onDidChange(notifyChanged),
      watcher.onDidCreate(notifyChanged)
    ];

    const messageSub = webviewPanel.webview.onDidReceiveMessage(
      async (msg: WebviewToExtensionMessage) => {
        switch (msg.type) {
          case 'ready':
          case 'reload':
            await loadAndInit();
            return;

          case 'saveQueryHistory':
            await this.saveQueryHistory(document.uri, msg.history);
            return;

          case 'copyText':
            await vscode.env.clipboard.writeText(msg.text);
            if (msg.label) {
              void vscode.window.setStatusBarMessage(`SQLite Viewer: Copied ${msg.label}`, 2500);
            }
            return;

          case 'getSchema':
            try {
              const schema = document.service.getSchema(msg.forceRefresh);
              post({ type: 'response', requestId: msg.requestId, ok: true, data: schema });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'getRows':
            try {
              const data = document.service.getRows(msg.payload);
              post({ type: 'response', requestId: msg.requestId, ok: true, data });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'runQuery':
            try {
              const maxRows = msg.maxRows ?? this.getConfig().maxQueryRows;
              const data = document.service.executeQuery(msg.sql, maxRows);
              post({ type: 'response', requestId: msg.requestId, ok: true, data });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'getTableStats':
            try {
              const data = document.service.getTableStats(msg.table);
              post({ type: 'response', requestId: msg.requestId, ok: true, data });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'getCellDetail':
            try {
              const data = document.service.getCellDetail(msg.payload);
              post({ type: 'response', requestId: msg.requestId, ok: true, data });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'exportTable':
            try {
              const content = document.service.exportTable(msg.table, msg.format, {
                sort: msg.sort,
                search: msg.search,
                filters: msg.filters
              });
              const defaultName = `${safeFileName(msg.table)}.${msg.format}`;
              const savedPath = await this.saveExportFile(document.uri, defaultName, content, msg.format);
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: true,
                data: { saved: Boolean(savedPath), path: savedPath }
              });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'exportQuery':
            try {
              const content = document.service.exportQuery(msg.sql, msg.format);
              const defaultName = `query_result.${msg.format}`;
              const savedPath = await this.saveExportFile(document.uri, defaultName, content, msg.format);
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: true,
                data: { saved: Boolean(savedPath), path: savedPath }
              });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;

          case 'exportSvg':
            try {
              const defaultName = `${safeFileName(msg.fileName)}.svg`;
              const savedPath = await this.saveExportFile(
                document.uri,
                defaultName,
                msg.svgContent,
                'svg'
              );
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: true,
                data: { saved: Boolean(savedPath), path: savedPath }
              });
            } catch (err) {
              post({
                type: 'response',
                requestId: msg.requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              });
            }
            return;
        }
      }
    );

    webviewPanel.onDidDispose(() => {
      if (changeTimer) clearTimeout(changeTimer);
      watcher.dispose();
      for (const s of watchSubs) s.dispose();
      messageSub.dispose();
    });
  }

  private async saveExportFile(
    dbUri: vscode.Uri,
    defaultName: string,
    content: string,
    ext: 'csv' | 'json' | 'svg'
  ): Promise<string | undefined> {
    const defaultUri = vscode.Uri.joinPath(dbUri, '..', defaultName);
    const filterMap: Record<'csv' | 'json' | 'svg', Record<string, string[]>> = {
      csv: { 'CSV Files': ['csv'] },
      json: { 'JSON Files': ['json'] },
      svg: { 'SVG Images': ['svg'] }
    };

    const target = await vscode.window.showSaveDialog({
      defaultUri,
      filters: filterMap[ext],
      saveLabel: `Export ${ext.toUpperCase()}`
    });
    if (!target) return undefined;

    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(content));
    void vscode.window.showInformationMessage(`Exported to ${path.basename(target.fsPath || target.path)}`);
    return target.fsPath || target.path;
  }

  private buildWebviewHtml(webview: vscode.Webview, webviewRoot: vscode.Uri): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(webviewRoot, 'assets', 'index.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(webviewRoot, 'assets', 'index.css')
    );

    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`
    ].join('; ');

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${styleUri}" />
    <title>SQLite Viewer</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }
}
