// Installs the .vsix in a real VS Code with an empty profile, and drives the webview over the DevTools protocol.
// Usage: node scripts/smokeTest.mjs [file.vsix], default is the .vsix of the current version
// SMOKE_SCREENSHOTS=folder saves a picture of each view in the light theme.
// VSCODE_VERSION picks the version to download, VSCODE_PATH uses an installed one.
import { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } from '@vscode/test-electron';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TIMEOUT_MS = 90_000;
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const vsix = path.resolve(process.argv[2] ?? `${pkg.name}-${pkg.version}.vsix`);
assert.ok(fs.existsSync(vsix), `${vsix} does not exist. Run: npm run check`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function callDevTools(target, method, params) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('DevTools call timed out')), 5000);
      ws.onerror = () => reject(new Error('DevTools connection failed'));
      ws.onclose = () => reject(new Error('DevTools connection closed'));
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            id: 1,
            method,
            params
          })
        );
      ws.onmessage = ({ data }) => {
        const msg = JSON.parse(data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      };
    });
  } finally {
    ws.close();
  }
}

async function evaluate(target, expression) {
  const res = await callDevTools(target, 'Runtime.evaluate', { expression, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  }
  return res.result.value;
}

// Extension UI lives in an iframe inside the webview iframe
const inWebview = (body) => `(() => {
  const doc = document.querySelector('iframe')?.contentDocument;
  if (!doc) return null;
  const all = (s) => [...doc.querySelectorAll(s)];
  const button = (text) => all('button').find((b) => b.textContent.trim() === text);
  ${body}
})()`;

const executable =
  process.env.VSCODE_PATH ?? (await downloadAndUnzipVSCode(process.env.VSCODE_VERSION ?? 'stable'));
// Short path: VS Code puts a unix socket in the profile folder, and long paths fail
const tmp = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'svs-'));

const port = await freePort();
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.startsWith('VSCODE_') || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
}
// Ubuntu blocks the Electron sandbox, so every start of VS Code needs --no-sandbox
const profile = [
  '--no-sandbox',
  `--user-data-dir=${path.join(tmp, 'user')}`,
  `--extensions-dir=${path.join(tmp, 'ext')}`
];
// On Windows the CLI is a .cmd file, which only starts in a shell
const shell = process.platform === 'win32';
const quote = (text) => (shell ? `"${text}"` : text);
const cli = (...args) =>
  execFileSync(
    quote(resolveCliPathFromVSCodeExecutablePath(executable)),
    [...profile, ...args].map(quote),
    { env, shell, stdio: 'inherit', timeout: TIMEOUT_MS }
  );
try {
  cli('--install-extension', vsix);
} catch (err) {
  fs.rmSync(tmp, { recursive: true, force: true });
  throw err;
}
const log = fs.openSync(path.join(tmp, 'vscode.log'), 'w');
const vscode = spawn(
  executable,
  [
    ...profile,
    `--remote-debugging-port=${port}`,
    '--disable-gpu',
    '--disable-updates',
    '--disable-telemetry',
    '--disable-workspace-trust',
    '--skip-welcome',
    '--skip-release-notes'
  ],
  { env, stdio: ['ignore', log, log] }
);
fs.closeSync(log);
let stopped = null;
const exited = new Promise((resolve) => {
  vscode.once('exit', (code, signal) => resolve((stopped = `VS Code exited (${code ?? signal})`)));
  vscode.once('error', (err) => resolve((stopped = err.message)));
});

const listTargets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

async function saveScreenshot(file) {
  const page = (await listTargets()).find((t) => t.type === 'page');
  const { data } = await callDevTools(page, 'Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.error(`Screenshot: ${file}`);
}

const deadline = Date.now() + TIMEOUT_MS;
/** Retries until the check returns a truthy value. */
async function until(label, body, { inPage = false, limitMs = Infinity } = {}) {
  let last;
  const end = Math.min(deadline, Date.now() + limitMs);
  while (Date.now() < end) {
    if (stopped) throw new Error(`${label}: ${stopped}`);
    try {
      const targets = await listTargets();
      last = targets.map((t) => `${t.type} ${t.url.slice(0, 60)}`);
      const matches = targets.filter((t) =>
        inPage ? t.type === 'page' : t.url.startsWith('vscode-webview://')
      );
      for (const target of matches) {
        const value = await evaluate(target, inPage ? body : inWebview(body));
        if (value) {
          console.log(`✔ ${label}`);
          return value;
        }
      }
    } catch (err) {
      last = err.message;
    }
    await sleep(250);
  }
  throw new Error(`Timed out: ${label}. Last state: ${JSON.stringify(last)}`);
}

const selectTable = (name) =>
  `const item = all('.sidebar *').find((e) => !e.children.length && e.textContent.trim() === '${name}');
   item?.click(); return Boolean(item);`;
const typeSql = (sql, cursor = sql.length) => `
  const box = doc.querySelector('.sql-textarea');
  if (!box) { button('SQL')?.click(); return false; }
  const win = doc.defaultView;
  Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(sql)});
  box.focus();
  box.setSelectionRange(${cursor}, ${cursor});
  box.dispatchEvent(new win.Event('input', { bubbles: true }));
  return true;`;
const ENDLESS_SQL =
  'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n;';

async function pressKey(key) {
  const event = JSON.stringify({ key, bubbles: true, cancelable: true });
  await until(`presses ${key}`, `doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', ${event})); return true;`);
}

const screenshots = process.env.SMOKE_SCREENSHOTS;
if (screenshots) fs.mkdirSync(screenshots, { recursive: true });
async function showView(name, ready) {
  await until(`${name} view shows in the light theme`, `
    if (!doc.body.classList.contains('vscode-light')) return false;
    if (${ready}) return true;
    button('${name}')?.click(); return false;`);
  if (!screenshots) return;
  await sleep(500);
  await saveScreenshot(path.join(screenshots, `${name.replace(/\W+/g, '-')}.png`));
}
const heading = (name) => `doc.querySelector('.table-heading h2')?.textContent === '${name}'`;

/**
 * On the first start of a new profile, a file can open before VS Code registers installed
 * extensions, and then it shows as text. Try again with a new copy.
 */
let dbFile;
async function openDatabase() {
  for (let attempt = 1; ; attempt++) {
    dbFile = path.join(tmp, `demo-${attempt}.sqlite`);
    fs.copyFileSync('samples/demo.sqlite', dbFile);
    cli('--reuse-window', dbFile);
    try {
      return await until('opens the database in the custom editor', selectTable('orders'), {
        limitMs: 8000
      });
    } catch (err) {
      if (stopped || Date.now() >= deadline) throw err;
      console.log(`Attempt ${attempt} did not show the viewer, trying again`);
    }
  }
}

let failed = false;
let writer;
try {
  await until('starts VS Code', `Boolean(document.querySelector('.monaco-workbench .statusbar-item'))`, {
    inPage: true
  });
  await openDatabase();
  await until('loads rows through the extension host', `return ${heading('orders')} && all('.fk-jump-btn').length > 0;`);
  await until('has a foreign-key jump', `all('.fk-jump-btn')[0].click(); return true;`);
  await until(
    'jump shows one parent row',
    `return ${heading('customers')} && all('.data-table tbody tr').length === 1;`
  );
  await until('types a query that never ends', typeSql(ENDLESS_SQL));
  await until('runs it', `button('Run')?.click(); return Boolean(button('Cancel'));`);
  await until('cancels it', `button('Cancel').click(); return true;`);
  await until('says it was cancelled', `return Boolean(button('Run')) && doc.body.textContent.includes('Cancelled');`);
  await until('types a query in the SQL editor', typeSql('SELECT 42;'));
  await until('runs a query after the cancel', `
    if (all('.data-table tbody td').some((td) => td.textContent.trim() === '42')) return true;
    button('Run')?.click(); return false;`);
  await until('types a query without an index', typeSql('SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id ORDER BY o.notes;'));
  await until('Explain marks the full table scan', `
    if (doc.querySelector('.plan-step-slow')?.textContent.includes('SCAN o')) return true;
    button('Explain')?.click(); return false;`);
  if (screenshots) await saveScreenshot(path.join(screenshots, 'Plan.png'));
  await until('types an alias and a dot', typeSql('SELECT o. FROM orders o;', 9));
  await until('suggests columns of that table', `return all('.completion-label').some((e) => e.textContent === 'customer_id');`);
  await pressKey('ArrowDown');
  await pressKey('Enter');
  await until('Enter accepts the second one', `
    return doc.querySelector('.sql-textarea').value === 'SELECT o.customer_id FROM orders o;' && !doc.querySelector('.completion-list');`);
  if (screenshots) {
    await until('types part of a column', typeSql('SELECT o.status, c.\nFROM orders o JOIN customers c ON c.id = o.customer_id;', 19));
    await until('shows suggestions', `return all('.completion-item').length > 3;`);
    await saveScreenshot(path.join(screenshots, 'Autocomplete.png'));
  }
  await until('types a query again', typeSql('SELECT 42;'));
  await until('Open in SQL replaces it', `
    if (doc.querySelector('.sql-textarea')?.value.includes('FROM "customers"')) return true;
    (button('Open in SQL') ?? button('Data'))?.click(); return false;`);
  await until('Restore brings it back', `
    if (doc.querySelector('.sql-textarea')?.value === 'SELECT 42;') return true;
    button('Restore my SQL')?.click(); return false;`);
  // Another program writes, and keeps the file open, so the change is only in the -wal file
  writer = new DatabaseSync(dbFile);
  writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
  await until('shows the categories', `
    if (${heading('categories')}) return true;
    button('Data')?.click();
    ${selectTable('categories').replace('return Boolean(item);', 'return false;')}`);
  writer.exec(`UPDATE categories SET name = 'from the wal' WHERE id = 1`);
  await until('shows a change from the -wal file', `
    return all('.data-table td').some((td) => td.textContent.trim() === 'from the wal') && doc.body.textContent.includes('+ WAL');`);
  await until('opens the Cell Inspector', `
    if (doc.querySelector('.inspector')) return true;
    all('.data-table td').find((td) => td.textContent.trim() === 'from the wal').click(); return false;`);
  writer.exec(`UPDATE categories SET name = 'second change' WHERE id = 1`);
  await until('does not reload while the inspector is open', `
    return doc.body.textContent.includes('It reloads when you close') && !doc.body.textContent.includes('second change');`);
  await pressKey('Escape');
  await until('reloads when the inspector closes', `return doc.body.textContent.includes('second change');`);
  const settings = path.join(tmp, 'user', 'User', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ 'workbench.colorTheme': 'Default Light Modern' }));
  await showView('SQL', `doc.querySelector('.sql-textarea')`);
  await showView('Data', `all('.data-table tbody tr').length > 0`);
  await showView('ER Diagram', `doc.querySelector('.er-view svg g[data-viewport]')`);
  await showView('Stats & Charts', `all('.stats-grid > *').length > 0`);
} catch (err) {
  failed = true;
  console.error(err.message);
  if (!stopped) await saveScreenshot('smoke-failure.png').catch((e) => console.error(e.message));
  console.error(fs.readFileSync(path.join(tmp, 'vscode.log'), 'utf8').slice(-4000));
} finally {
  writer?.close();
  vscode.kill();
  await Promise.race([exited, sleep(5000)]);
  if (!stopped) vscode.kill('SIGKILL');
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (err) {
    // Windows can keep files locked for a while. That is not a failed test
    console.error(`Could not delete ${tmp}: ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
