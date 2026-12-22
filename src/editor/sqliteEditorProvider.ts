import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CANCELLED, DbClient, RELOADED, type DbSource } from '../db/dbClient';
import { DATABASE_FILE_SUFFIXES, readDatabaseFiles } from '../db/sidecarFiles';
import { EXPORT_FORMATS } from '../db/exportFormats';
import { safeFileName } from '../db/sqlUtils';
import type {
  ColumnStats,
  ErLayout,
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
const CHECK_INTERVAL_MS = 1500;

/** Files over this size do not fit in WASM memory. */
const MAX_FILE_BYTES = 2 * 1024 ** 3 - 1;

class SqliteDocument implements vscode.CustomDocument {
  /** Version of the files when they were read. */
  loadedVersion = '';
  /** The user said yes to this large file, so a reload does not ask again. */
  isLargeFileAccepted = false;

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
      maxQueryRows: cfg.get<number>('maxQueryRows', 5000),
      autoReload: cfg.get<boolean>('autoReload', true)
    };
  }

  private stateKey(kind: 'history' | 'erLayout', uri: vscode.Uri): string {
    return `sqliteViewer.${kind}.${uri.toString()}`;
  }

  private getQueryHistory(uri: vscode.Uri): QueryHistoryEntry[] {
    return this.context.workspaceState.get<QueryHistoryEntry[]>(this.stateKey('history', uri), []);
  }

  private async saveQueryHistory(uri: vscode.Uri, history: QueryHistoryEntry[]): Promise<void> {
    const trimmed = history.slice(0, MAX_HISTORY_ITEMS);
    await this.context.workspaceState.update(this.stateKey('history', uri), trimmed);
  }

  private async confirmFileSize(document: SqliteDocument): Promise<void> {
    const { uri } = document;
    const { size } = await vscode.workspace.fs.stat(uri);
    const name = path.basename(uri.path);
    const sizeMb = size / (1024 * 1024);
    if (size > MAX_FILE_BYTES) {
      throw new Error(`${name} is ${sizeMb.toFixed(0)} MB. Files of 2 GB or more are not supported.`);
    }

    const maxFileSizeMb = vscode.workspace
      .getConfiguration('sqliteViewer')
      .get<number>('maxFileSizeMb', 500);
    if (sizeMb <= maxFileSizeMb || document.isLargeFileAccepted) return;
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
    document.isLargeFileAccepted = true;
  }

  /** Changes when any of the files changes. Empty when there is no database file. */
  private async fileVersion(
    uri: vscode.Uri,
    suffixes: readonly string[] = DATABASE_FILE_SUFFIXES
  ): Promise<string> {
    const stats = await Promise.all(
      suffixes.map((suffix) =>
        vscode.workspace.fs
          .stat(uri.with({ path: uri.path + suffix }))
          .then(({ size, mtime }) => (size > 0 ? `${size}:${mtime}` : '-'), () => '-')
      )
    );
    return stats[0] === '-' ? '' : stats.join(' ');
  }

  private async readDatabase(document: SqliteDocument): Promise<DbSource> {
    const { uri } = document;
    document.loadedVersion = await this.fileVersion(uri);
    const files = await readDatabaseFiles({
      read: async (suffix) => {
        try {
          return await vscode.workspace.fs.readFile(uri.with({ path: uri.path + suffix }));
        } catch (err) {
          const isMissing = err instanceof vscode.FileSystemError && err.code === 'FileNotFound';
          if (suffix !== '' && isMissing) return null;
          throw err;
        }
      },
      version: () => this.fileVersion(uri, ['']),
      exists: async (absolutePath) =>
        vscode.workspace.fs
          .stat(uri.with({ path: vscode.Uri.file(absolutePath).path }))
          .then(() => true, () => false)
    });
    return { files, fileName: path.basename(uri.path) };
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
    let loadMs = 0;
    let isLoading = false;
    let notifiedVersion = '';
    const loadAndInit = async (reason?: string): Promise<void> => {
      const run = ++loadRun;
      isLoading = true;
      try {
        await this.confirmFileSize(document);
        const start = performance.now();
        await document.db.open(() => this.readDatabase(document), reason);
        const schema = await document.db.call('getSchema');
        if (run !== loadRun) return;
        loadMs = performance.now() - start;
        post({
          type: 'init',
          schema,
          config: this.getConfig(),
          queryHistory: this.getQueryHistory(document.uri),
          erLayout:
            this.context.workspaceState.get<ErLayout>(this.stateKey('erLayout', document.uri)) ?? null
        });
      } catch (err) {
        if (run !== loadRun) return;
        const message = err instanceof Error ? err.message : String(err);
        post({ type: 'loadError', message });
      } finally {
        if (run === loadRun) {
          isLoading = false;
          // The files can change again during the load
          notifiedVersion = '';
        }
      }
    };

    let statsRun = 0;
    /** Opens the file again, so when it changed, the webview must get the new schema and rows too. */
    const cancel = async (): Promise<void> => {
      statsRun++;
      const version = await this.fileVersion(document.uri);
      if (version !== document.loadedVersion) return loadAndInit(CANCELLED);
      await document.db.cancel().catch(() => {});
    };

    // Polling, because file events do not come for remote files, and come late for files that
    // another program keeps open on Windows
    let checkTimer: NodeJS.Timeout | undefined;
    const checkForChanges = async (): Promise<void> => {
      if (webviewPanel.visible && document.loadedVersion !== '' && !isLoading) {
        const version = await this.fileVersion(document.uri);
        if (closed) return;
        if (!isLoading && version !== '' && version !== document.loadedVersion && version !== notifiedVersion) {
          notifiedVersion = version;
          post({ type: 'fileChanged' });
        }
      }
      // A large file must not load again all the time
      checkTimer = setTimeout(checkForChanges, Math.max(CHECK_INTERVAL_MS, loadMs * 10));
    };
    checkTimer = setTimeout(checkForChanges, CHECK_INTERVAL_MS);

    const respond = async (
      requestId: string,
      run: () => ResponsePayload | Promise<ResponsePayload>,
      canRunAgain = true
    ): Promise<void> => {
      try {
        const data = await Promise.resolve()
          .then(run)
          .catch((err: Error) => {
            // The request came just before a reload, so ask the new worker
            if (canRunAgain && err.message === RELOADED) return run();
            throw err;
          });
        post({ type: 'response', requestId, ok: true, data });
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

          case 'saveErLayout':
            await this.context.workspaceState.update(this.stateKey('erLayout', document.uri), msg.layout);
            return;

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

          case 'getQueryPlan':
            return respond(msg.requestId, () => db.call('getQueryPlan', msg.sql));

          case 'getTableStats':
            return respond(msg.requestId, () => getTableStats(msg.table));

          case 'getCellDetail':
            // The same row number can be another row in the new file
            return respond(msg.requestId, () => db.call('getCellDetail', msg.payload), false);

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
      clearTimeout(checkTimer);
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
