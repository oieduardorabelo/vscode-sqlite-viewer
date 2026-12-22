import * as vscode from 'vscode';
import { SqliteEditorProvider } from './editor/sqliteEditorProvider';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new SqliteEditorProvider(context);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(SqliteEditorProvider.viewType, provider, {
      webviewOptions: {
        retainContextWhenHidden: true
      },
      supportsMultipleEditorsPerDocument: false
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('sqliteViewer.openDatabase', async () => {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Open SQLite Database',
        filters: {
          'SQLite Databases': ['sqlite', 'sqlite3', 'db', 'db3', 's3db'],
          'All Files': ['*']
        }
      });
      if (!uris || uris.length === 0) return;
      await vscode.commands.executeCommand(
        'vscode.openWith',
        uris[0],
        SqliteEditorProvider.viewType
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('sqliteViewer.openWithViewer', async (uri?: vscode.Uri) => {
      if (!uri) {
        await vscode.commands.executeCommand('sqliteViewer.openDatabase');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', uri, SqliteEditorProvider.viewType);
    })
  );
}

export function deactivate(): void {
  // All resources disposed via context.subscriptions
}
