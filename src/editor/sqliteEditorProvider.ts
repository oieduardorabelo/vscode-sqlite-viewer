import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CANCELLED, DbClient, type DbSource } from '../db/dbClient';
import { EXPORT_FORMATS } from '../db/exportFormats';
import { safeFileName } from '../db/sqlUtils';
import type {
  ColumnStats,
  ExportFormat,
  ExportRequest,
  QueryHistoryEntry,
  TableStatsResponse,
  ViewerConfig
} from '../db/types';
import type {
  ExtensionToWebviewMessage,
  ResponsePayload,
  SaveResult,
  WebviewToExtensionMessage
} from '../protocol/messages';

const MAX_HISTORY_ITEMS = 50;

/** Files over this size do not fit in WASM memory. */
const MAX_FILE_BYTES = 2 * 1024 ** 3 - 1;

class SqliteDocument implements vscode.CustomDocument {
  /** Size and time of the file when it was read. */
  loadedVersion = '';

  constructor(
    readonly uri: vscode.Uri,
    readonly db: DbClient
  ) {}

  dispose(): void {
    this.db.dispose();
  }
}

export class SqliteEditorProvider implements vscode.CustomReadonlyEditorProvider<SqliteDocument> {
  public static readonly viewType = 'sqliteViewer.database';

  constructor(private readonly context: vscode.ExtensionContext) {}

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

  private async confirmFileSize(uri: vscode.Uri): Promise<void> {
    const { size } = await vscode.workspace.fs.stat(uri);
    const name = path.basename(uri.path);
    const sizeMb = size / (1024 * 1024);
    if (size > MAX_FILE_BYTES) {
      throw new Error(`${name} is ${sizeMb.toFixed(0)} MB. Files of 2 GB or more are not supported.`);
    }

    const maxFileSizeMb = vscode.workspace
      .getConfiguration('sqliteViewer')
      .get<number>('maxFileSizeMb', 500);
    if (sizeMb <= maxFileSizeMb) return;
    const choice = await vscode.window.showWarningMessage(
      `${name} is ${sizeMb.toFixed(0)} MB. The whole file is loaded into memory, so this can be slow.`,
      'Load Anyway',
      'Cancel'
    );
    if (choice !== 'Load Anyway') {
      throw new Error(
        `Cancelled loading ${name} (${sizeMb.toFixed(0)} MB). Change sqliteViewer.maxFileSizeMb to raise the limit of this warning.`
      );
    }
  }

  private async fileVersion(uri: vscode.Uri): Promise<string> {
    const { size, mtime } = await vscode.workspace.fs.stat(uri);
    return `${size}:${mtime}`;
  }

  private async readDatabase(document: SqliteDocument): Promise<DbSource> {
    const { uri } = document;
    document.loadedVersion = await this.fileVersion(uri);
    const walSizeBytes = await vscode.workspace.fs
      .stat(uri.with({ path: `${uri.path}-wal` }))
      .then((stat) => stat.size, () => 0);
    const bytes = await vscode.workspace.fs.readFile(uri);
    return {
      bytes,
      context: {
        fileName: path.basename(uri.path),
        fileSizeBytes: bytes.byteLength,
        hasWalFile: walSizeBytes > 0,
        walSizeBytes
      }
    };
  }

  async openCustomDocument(uri: vscode.Uri): Promise<SqliteDocument> {
    return new SqliteDocument(uri, new DbClient(path.join(__dirname, 'dbWorker.js')));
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

    let closed = false;
    const post = (message: ExtensionToWebviewMessage): void => {
      if (closed) return;
      void webviewPanel.webview.postMessage(message);
    };

    let loadRun = 0;
    const loadAndInit = async (): Promise<void> => {
      const run = ++loadRun;
      try {
        await this.confirmFileSize(document.uri);
        await document.db.open(() => this.readDatabase(document));
        const schema = await document.db.call('getSchema');
        if (run !== loadRun) return;
        post({
          type: 'init',
          schema,
          config: this.getConfig(),
          queryHistory: this.getQueryHistory(document.uri)
        });
      } catch (err) {
        if (run !== loadRun) return;
        const message = err instanceof Error ? err.message : String(err);
        post({ type: 'loadError', message });
      }
    };

    let statsRun = 0;
    /** Opens the file again, so when it changed, the webview must get the new schema and rows too. */
    const cancel = async (): Promise<void> => {
      statsRun++;
      const version = await this.fileVersion(document.uri).catch(() => '');
      if (version !== document.loadedVersion) return loadAndInit();
      await document.db.cancel().catch(() => {});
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

    const respond = async (
      requestId: string,
      run: () => ResponsePayload | Promise<ResponsePayload>
    ): Promise<void> => {
      try {
        post({ type: 'response', requestId, ok: true, data: await run() });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        post({ type: 'response', requestId, ok: false, error });
      }
    };

    // One column per call, so rows and queries do not wait for all columns
    const getTableStats = async (table: string): Promise<TableStatsResponse> => {
      const run = ++statsRun;
      const start = performance.now();
      const { tables, views } = await document.db.call('getSchema');
      const info = [...tables, ...views].find((t) => t.name === table);
      const columns: ColumnStats[] = [];
      for (const column of info?.columns ?? []) {
        if (run !== statsRun) throw new Error('A newer request replaced this one.');
        columns.push(await document.db.call('getColumnStats', table, column.name));
      }
      return {
        table,
        totalRows: columns[0]?.totalRows ?? 0,
        columns,
        executionMs: Math.round((performance.now() - start) * 100) / 100
      };
    };

    const messageSub = webviewPanel.webview.onDidReceiveMessage(
      async (msg: WebviewToExtensionMessage) => {
        const { db } = document;
        switch (msg.type) {
          case 'ready':
          case 'reload':
            return loadAndInit();

          case 'cancel':
            return cancel();

          case 'saveQueryHistory':
            return this.saveQueryHistory(document.uri, msg.history);

          case 'copyText':
            await vscode.env.clipboard.writeText(msg.text);
            if (msg.label) {
              void vscode.window.setStatusBarMessage(`SQLite Viewer: Copied ${msg.label}`, 2500);
            }
            return;

          case 'getSchema':
            return respond(msg.requestId, () => db.call('getSchema', msg.forceRefresh));

          case 'getRows':
            return respond(msg.requestId, () => db.call('getRows', msg.payload));

          case 'runQuery':
            return respond(msg.requestId, () =>
              db.call('executeQuery', msg.sql, msg.maxRows ?? this.getConfig().maxQueryRows)
            );

          case 'getTableStats':
            return respond(msg.requestId, () => getTableStats(msg.table));

          case 'getCellDetail':
            return respond(msg.requestId, () => db.call('getCellDetail', msg.payload));

          case 'export':
            return respond(msg.requestId, () => this.exportData(document, msg.request, msg.format, cancel));

          case 'exportSvg':
            return respond(msg.requestId, () =>
              this.saveFile(document.uri, msg.fileName, 'svg', 'SVG Images', (target) =>
                vscode.workspace.fs.writeFile(target, new TextEncoder().encode(msg.svgContent))
              )
            );
        }
      }
    );

    webviewPanel.onDidDispose(() => {
      closed = true;
      if (changeTimer) clearTimeout(changeTimer);
      watcher.dispose();
      for (const s of watchSubs) s.dispose();
      messageSub.dispose();
    });
  }

  private exportData(
    document: SqliteDocument,
    request: ExportRequest,
    format: ExportFormat,
    cancel: () => Promise<void>
  ): Promise<SaveResult> {
    const { fileFilter } = EXPORT_FORMATS[format];
    const name = request.source === 'table' ? request.table : 'query_result';
    return this.saveFile(document.uri, name, format, fileFilter, (target) =>
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Exporting ${path.basename(target.path)}…`,
          cancellable: true
        },
        async (_progress, token) => {
          token.onCancellationRequested(() => void cancel());
          const throwIfCancelled = () => {
            if (token.isCancellationRequested) throw new Error(CANCELLED);
          };
          // The worker writes a private temp file, so a failed export never leaves a half file
          const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sqlite-viewer-'));
          try {
            throwIfCancelled();
            const file = path.join(dir, 'export');
            await document.db.call('exportToFile', request, format, file);
            throwIfCancelled();
            await vscode.workspace.fs.copy(vscode.Uri.file(file), target, { overwrite: true });
          } finally {
            // Windows keeps the file locked until the stopped worker is gone
            await fs
              .rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
              .catch(() => {});
          }
        }
      )
    );
  }

  private async saveFile(
    dbUri: vscode.Uri,
    name: string,
    extension: string,
    fileFilter: string,
    write: (target: vscode.Uri) => Thenable<void>
  ): Promise<SaveResult> {
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(dbUri, '..', `${safeFileName(name)}.${extension}`),
      filters: { [fileFilter]: [extension] },
      saveLabel: 'Export'
    });
    if (!target) return { saved: false };
    const fileName = path.basename(target.path);
    try {
      await write(target);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message !== CANCELLED) {
        void vscode.window.showErrorMessage(`Could not export ${fileName}: ${message}`);
      }
      return { saved: false };
    }
    void vscode.window.showInformationMessage(`Exported to ${fileName}`);
    return { saved: true, path: target.fsPath || target.path };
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
