// Installs the .vsix in a real VS Code with an empty profile, and drives the webview over the DevTools protocol.
// Usage: node scripts/smokeTest.mjs [file.vsix], default is the .vsix of the current version
// SMOKE_SCREENSHOTS=folder saves the README pictures, and each view in the light theme.
// VSCODE_VERSION picks the version to download, VSCODE_PATH uses an installed one.
import { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } from '@vscode/test-electron';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const TIMEOUT_MS = 300_000;
const STEP_TIMEOUT_MS = 45_000;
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

// Extension UI lives in an iframe inside the webview iframe.
// Tabs of earlier attempts can load late, so only the tab of `dbFile` counts.
const inWebview = (body) => `(() => {
  const doc = document.querySelector('iframe')?.contentDocument;
  if (doc?.querySelector('.db-title')?.title !== ${JSON.stringify(path.basename(dbFile))}) return null;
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
    { env, shell, stdio: 'inherit', timeout: 90_000 }
  );
try {
  cli('--install-extension', vsix);
} catch (err) {
  fs.rmSync(tmp, { recursive: true, force: true });
  throw err;
}
const settingsFile = path.join(tmp, 'user', 'User', 'settings.json');
function writeSettings(theme) {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const settings = {
    'workbench.colorTheme': theme,
    // The save dialog of the system can not be driven, this one is HTML
    'files.simpleDialog.enable': true
  };
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
}
writeSettings('Default Dark Modern');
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
async function until(label, body, { inPage = false, limitMs = STEP_TIMEOUT_MS } = {}) {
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
const PICTURE = { width: 1360, height: 800 };
if (screenshots) fs.mkdirSync(screenshots, { recursive: true });
async function showView(name, ready) {
  await until(`${name} view shows in the light theme`, `
    if (!doc.body.classList.contains('vscode-light')) return false;
    if (${ready}) return true;
    button('${name}')?.click(); return false;`);
  await savePicture(`light-${name.replace(/\W+/g, '-').toLowerCase()}`);
}
/** A picture of only the webview, with the same size on each computer. */
async function savePicture(name, prepare = '') {
  if (!screenshots) return;
  const page = (await listTargets()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => Object.assign(ws, { onopen: resolve, onerror: reject }));
  let id = 0;
  // The size is only kept while this connection is open
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const own = ++id;
      ws.addEventListener('message', ({ data }) => {
        const msg = JSON.parse(data);
        if (msg.id === own) msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      });
      ws.send(JSON.stringify({ id: own, method, params }));
    });
  const setSize = async (width, height) => {
    const size = { width, height, deviceScaleFactor: 2, mobile: false };
    await call('Emulation.setDeviceMetricsOverride', size);
    await sleep(1200);
    const { result } = await call('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => { const { x, y, width, height } = document.querySelector('iframe.webview').getBoundingClientRect(); return { x, y, width, height }; })()`
    });
    return result.value;
  };
  try {
    const first = await setSize(1700, 1000);
    const clip = await setSize(1700 + PICTURE.width - first.width, 1000 + PICTURE.height - first.height);
    await call('Runtime.evaluate', {
      expression: `document.querySelector('.notifications-toasts')?.style.setProperty('visibility', 'hidden')`
    });
    if (prepare) {
      await until(`prepares the picture ${name}`, prepare);
      await sleep(500);
    }
    const { data } = await call('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
    const file = path.join(screenshots, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.error(`Picture: ${file}`);
  } finally {
    ws.close();
  }
}

const press = (text) => `const b = button('${text}'); if (!b || b.disabled) return false; b.click(); return true;`;
const setValue = (selector, value, event = 'input') => `
  const el = doc.querySelector(${JSON.stringify(selector)});
  // The options of a select can still be loading
  if (!el || (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === ${JSON.stringify(value)}))) return false;
  const win = doc.defaultView;
  const type = { INPUT: win.HTMLInputElement, SELECT: win.HTMLSelectElement }[el.tagName];
  Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new win.Event('${event}', { bubbles: true }));
  return true;`;
const rowCount = `all('.data-table tbody tr').length`;
const status = (text) => `return doc.querySelector('.pagination [role=status]')?.textContent.includes('${text}');`;

/** Every control needs a name for screen readers. */
async function checkNames(view) {
  const missing = await until(`names all controls of ${view}`, `
    // The text inside only names a button, not a grid or a picture
    const hasName = (e) => ['aria-label', 'title'].some((a) => e.getAttribute(a)?.trim()) || (e.matches('button, [role=button]') && e.textContent.trim());
    const list = all('button, input, select, textarea, [role=button], [role=grid], [role=img], aside').filter((e) => !hasName(e));
    return { list: list.map((e) => e.outerHTML.slice(0, 200)) };`);
  assert.deepEqual(missing.list, []);
}

async function acceptSaveDialog(fileName) {
  await until(`saves ${fileName}`, `(() => {
    const box = [...document.querySelectorAll('.quick-input-widget')].find((e) => e.style.display !== 'none');
    if (!box?.querySelector('input.input')?.value.endsWith('${fileName}')) return false;
    const ok = [...box.querySelectorAll('.monaco-button')].find((b) => b.textContent.trim() === 'OK');
    ok?.click(); return Boolean(ok);
  })()`, { inPage: true });
}

/** Exports what the view shows, and returns the text of the new file. */
async function exportAs(label, fileName) {
  const file = path.join(path.dirname(dbFile), fileName);
  await until(`opens the export menu for ${label}`, `
    if (doc.querySelector('[role=menu]')) return true;
    const b = button('Export'); if (b && !b.disabled) b.click(); return false;`);
  await until(`picks ${label}`, `
    all('[role=menuitem]').find((e) => e.textContent.includes('Export as ${label}')).click(); return true;`);
  await acceptSaveDialog(fileName);
  await until(`says that ${fileName} is ready`, `document.body.textContent.includes('Exported to ${fileName}')`, { inPage: true });
  return fs.readFileSync(file, 'utf8');
}

const heading = (name) => `doc.querySelector('.table-heading h2')?.textContent === '${name}'`;

/**
 * On the first start of a new profile, a file can open before VS Code registers installed
 * extensions, and then it shows as text. Try again with a new copy.
 */
let dbFile;
async function openDatabase() {
  for (let attempt = 1; ; attempt++) {
    dbFile = path.join(tmp, String(attempt), attempt === 1 ? 'demo.sqlite' : `demo-${attempt}.sqlite`);
    fs.mkdirSync(path.dirname(dbFile));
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

/** The pictures of the README. */
async function savePictures() {
  await until('opens orders for the picture', `
    if (${heading('orders')} && ${rowCount} === 100) return true;
    button('Data')?.click();
    ${selectTable('orders').replace('return Boolean(item);', 'return false;')}`);
  await until('selects a foreign key', `all('.data-table tbody tr')[1].cells[2].click(); return true;`);
  await savePicture('data-grid');
  await pressKey('Escape');
  const sql = 'SELECT c.full_name, c., count(*) AS orders, sum(o.total_amount) AS total\nFROM customers c JOIN orders o ON o.customer_id = c.id\nGROUP BY c.id ORDER BY total DESC;';
  await until('types the query', typeSql(sql.replace(' c.,', '')));
  await until('runs the query', press('Run'));
  await until('shows its rows', `return ${rowCount} > 5;`);
  await until('hides the history for the picture', `
    if (!doc.querySelector('.query-history')) return true;
    all('button').find((b) => b.textContent.startsWith('History')).click(); return false;`);
  await until('types the start of a column', typeSql(sql, sql.indexOf('c.,') + 2));
  await until('shows suggestions', `return all('.completion-item').length > 3;`);
  await savePicture('sql-editor');
  await until('types a query for the plan', typeSql('SELECT c.full_name, o.status, o.notes\nFROM orders o JOIN customers c ON c.id = o.customer_id\nORDER BY o.notes;'));
  await until('explains it', press('Explain'));
  await until('shows the plan', `return Boolean(doc.querySelector('.plan-step-slow'));`);
  await savePicture('query-plan');
  await until('hides the views', `
    if (button('Show views')) return true;
    (button('Hide views') ?? button('ER Diagram')).click(); return false;`);
  await until('resets the layout', press('Reset layout'));
  await savePicture('er-diagram', `button('Fit').click(); return true;`);
  await until('opens the stats', `
    if (doc.querySelector('[aria-label=Table]')) return true;
    (button('Column Profile') ?? button('Stats & Charts')).click(); return false;`);
  await until('picks products', setValue('[aria-label=Table]', 'products', 'change'));
  await until('shows the stats of products', `return all('.stat-card-name').some((e) => e.textContent === 'sku');`);
  await savePicture('stats-charts');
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
  await until('types an alias and a dot', typeSql('SELECT o. FROM orders o;', 9));
  await until('suggests columns of that table', `return all('.completion-label').some((e) => e.textContent === 'customer_id');`);
  await pressKey('ArrowDown');
  await pressKey('Enter');
  await until('Enter accepts the second one', `
    return doc.querySelector('.sql-textarea').value === 'SELECT o.customer_id FROM orders o;' && !doc.querySelector('.completion-list');`);
  await until('types a query again', typeSql('SELECT 42;'));
  await until('Open in SQL replaces it', `
    if (doc.querySelector('.sql-textarea')?.value.includes('FROM "customers"')) return true;
    (button('Open in SQL') ?? button('Data'))?.click(); return false;`);
  await until('Restore brings it back', `
    if (doc.querySelector('.sql-textarea')?.value === 'SELECT 42;') return true;
    button('Restore my SQL')?.click(); return false;`);
  // Data grid
  const demo = new DatabaseSync('samples/demo.sqlite', { readOnly: true });
  const orders = demo.prepare('SELECT * FROM orders').all();
  await until('goes back to orders', `
    if (${heading('orders')} && !button('Filter (1)')) return true;
    button('Data')?.click();
    ${selectTable('orders').replace('return Boolean(item);', 'return false;')}`);
  await until('shows the first page', status(`1–100 of ${orders.length}`));
  await checkNames('Data');
  await until('focuses the grid', `doc.querySelector('[role=grid]').focus(); return doc.activeElement.getAttribute('role') === 'grid';`);
  await pressKey('PageDown');
  await until('PageDown shows the next page', status(`101–${orders.length} of`));
  await pressKey('PageUp');
  await until('PageUp goes back', status('1–100 of'));
  await until('sorts by a column', `
    if (doc.querySelector('[aria-sort=descending] .th-name')?.textContent === 'total_amount') return true;
    doc.querySelector('.th-inner[title="Sort by total_amount"]').click(); return false;`);
  const highest = orders.reduce((a, b) => (b.total_amount > a.total_amount ? b : a));
  await until('shows the highest first', `return all('.data-table tbody tr')[0].cells[1].textContent.trim() === '${highest.id}';`);
  await until('makes a column wider with the keyboard', `
    const header = doc.querySelector('.th-inner[title="Sort by status"]');
    const before = header.getBoundingClientRect().width;
    header.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
    return before > 0;`);
  await until('has the new width', `return Boolean(doc.querySelector('.th-inner[title="Sort by status"]').parentElement.style.width);`);
  await until('clears the sort', `all('button').find((b) => b.title === 'Clear sort').click(); return true;`);
  await until('shows the first row again', `return all('.data-table tbody tr')[0].cells[1].textContent.trim() === '1';`);
  await until('focuses the grid again', `doc.querySelector('[role=grid]').focus(); return true;`);
  await pressKey('ArrowDown');
  await until('arrow keys select a cell', `return doc.getElementById(doc.querySelector('[role=grid]').getAttribute('aria-activedescendant'))?.getAttribute('aria-selected') === 'true';`);
  await pressKey('ArrowRight');
  await until('the inspector shows the foreign key', `return doc.querySelector('.inspector')?.getAttribute('aria-label') === 'Cell Inspector: customer_id';`);
  await checkNames('Cell Inspector');
  await until('copies the row', press('Copy row JSON'));
  await until('says it was copied', `document.body.textContent.includes('Copied')`, { inPage: true });
  await pressKey('Enter');
  await until('Enter follows the foreign key', `return ${heading('customers')} && ${rowCount} === 1 && doc.querySelector('.data-table tbody tr').cells[1].textContent.trim() === '${orders[0].customer_id}';`);

  await until('goes to customers', `
    if (${heading('customers')} && ${rowCount} > 1) return true;
    button('Clear all')?.click(); return false;`);
  const customer = demo.prepare('SELECT * FROM customers WHERE id = 7').get();
  await until('searches all columns', setValue('[aria-label="Search all columns"]', customer.email));
  await until('shows the one match', `return ${rowCount} === 1 && doc.querySelector('.data-table tbody tr').cells[1].textContent.trim() === '7';`);
  await until('clears the search', setValue('[aria-label="Search all columns"]', ''));
  await until('shows all customers', `return ${rowCount} > 1;`);
  await until('shows the filter bar', `
    if (doc.querySelector('[aria-label="Filter operator"]')) return true;
    button('Filter')?.click(); return false;`);
  await until('picks an operator', setValue('[aria-label="Filter operator"]', 'equals', 'change'));
  await until('types a filter value', setValue('[aria-label="Filter value"]', '9'));
  await until('adds the filter', press('Add'));
  await until('shows the filtered row', `return ${rowCount} === 1 && doc.querySelector('.data-table tbody tr').cells[1].textContent.trim() === '9';`);
  await until('opens Schema & DDL', press('Schema & DDL'));
  await until('shows the CREATE TABLE', `return doc.querySelector('.schema-view').textContent.includes('CREATE TABLE customers');`);
  await checkNames('Schema & DDL');

  // Exports of a table
  await until('selects orders', selectTable('orders'));
  await until('shows orders', `return ${heading('orders')} && ${rowCount} === 100;`);
  /** One line for each row, with all its values. */
  const checkLines = (text, headerLines) => {
    const lines = text.trim().split(/\r?\n/).slice(headerLines);
    assert.equal(lines.length, orders.length);
    orders.forEach((row, i) => {
      for (const value of Object.values(row)) assert.ok(value === null || lines[i].includes(String(value)), `${value} is in: ${lines[i]}`);
    });
  };
  checkLines(await exportAs('CSV', 'orders.csv'), 1);
  assert.deepEqual(JSON.parse(await exportAs('JSON', 'orders.json')), orders.map((row) => ({ ...row })));
  const imported = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  imported.exec(await exportAs('SQL', 'orders.sql'));
  assert.deepEqual(imported.prepare('SELECT * FROM orders').all(), orders);
  imported.close();
  checkLines(await exportAs('Markdown', 'orders.md'), 2);
  console.log('✔ the exported files have the same rows as the database');

  // SQL results, format and history
  await until('types a query to format', typeSql('select id, full_name from customers order by id'));
  await until('formats it', press('Format'));
  await until('has new lines and upper case', `return /SELECT[\\s\\S]*\\nFROM/.test(doc.querySelector('.sql-textarea').value);`);
  await until('runs it with the button', press('Run'));
  await until('shows the result', `return doc.querySelector('[role=grid]')?.getAttribute('aria-label') === 'Query result' && ${rowCount} === 40;`);
  await until('sorts the result', `
    if (doc.querySelector('[aria-sort=descending] .th-name')?.textContent === 'id') return true;
    doc.querySelector('.th-inner[title="Sort by id"]').click(); return false;`);
  await until('shows the last customer first', `return doc.querySelector('.data-table tbody tr').cells[1].textContent.trim() === '40';`);
  await until('focuses the result', `doc.querySelector('[role=grid]').focus(); return true;`);
  await pressKey('ArrowDown');
  await pressKey('End');
  await until('the inspector shows the name', `return doc.querySelector('.inspector')?.getAttribute('aria-label') === 'Cell Inspector: full_name';`);
  await until('filters the result', setValue('[aria-label="Filter results"]', customer.full_name));
  await until('shows the filtered result', `return ${rowCount} === 1;`);
  await pressKey('Escape');
  const result = JSON.parse(await exportAs('JSON', 'query_result.json'));
  assert.equal(result.length, 40);
  await until('selects a cell of the result', `doc.querySelector('.data-table tbody tr').cells[1].click(); return true;`);
  await until('opens the inspector for it', `return Boolean(doc.querySelector('.inspector'));`);
  await until('types another query', typeSql('SELECT 1 UNION ALL SELECT 2;'));
  await until('runs it', press('Run'));
  await until('the new result closes the inspector', `return ${rowCount} === 2 && !doc.querySelector('.inspector');`);
  await until('shows the history', `
    if (doc.querySelector('.history-item')) return true;
    all('button').find((b) => b.textContent.startsWith('History')).click(); return false;`);
  await until('has the endless query in the history', `return all('.history-item').some((e) => e.textContent.includes('RECURSIVE'));`);
  await checkNames('SQL');
  await until('loads a query from the history', `
    all('.history-item').find((e) => e.textContent.includes('SELECT 42')).click(); return doc.querySelector('.sql-textarea').value === 'SELECT 42;';`);
  await until('hides the history', `all('button').find((b) => b.textContent.startsWith('History')).click(); return true;`);
  await until('Tab leaves the editor after Escape', `
    const press = (key) => doc.querySelector('.sql-textarea').dispatchEvent(
      new doc.defaultView.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press('Escape');
    return press('Tab');`);
  await until('blocks a statement that writes', typeSql('DELETE FROM customers;'));
  await until('shows an error for it', `
    if (doc.querySelector('[role=alert]')) return true;
    button('Run')?.click(); return false;`);

  // ER diagram
  const card = (name) => `all('.er-card').find((e) => e.getAttribute('aria-label').startsWith('table ${name},'))`;
  await until('shows the ER diagram', `
    if (${card('orders')}) return true;
    button('ER Diagram').click(); return false;`);
  await sleep(300);
  await checkNames('ER Diagram');
  const place = await until('reads the place of a table', `return ${card('orders')}.getAttribute('transform');`);
  await until('drags the table', `
    const win = doc.defaultView;
    const mouse = (target, type, x, y) => target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    mouse(${card('orders')}, 'mousedown', 200, 200);
    mouse(win, 'mousemove', 260, 240);
    mouse(win, 'mouseup', 260, 240);
    return true;`);
  const dragged = await until('the table moved', `
    const now = ${card('orders')}.getAttribute('transform'); return now !== '${place}' && now;`);
  await until('focuses the table', `${card('orders')}.focus(); return true;`);
  await pressKey('ArrowRight');
  const moved = await until('an arrow key moves the table', `
    const now = ${card('orders')}.getAttribute('transform'); return now !== '${dragged}' && now;`);
  await until('shows the views', press('Show views'));
  await until('has a card for the view', `return all('.er-card').some((e) => e.getAttribute('aria-label').startsWith('view order_summary'));`);
  await until('exports the diagram', press('SVG'));
  await acceptSaveDialog('_er.svg');
  await until('says it was exported', `document.body.textContent.includes('Exported to demo')`, { inPage: true });
  const svg = fs.readFileSync(dbFile.replace('.sqlite', '_er.svg'), 'utf8');
  assert.ok(svg.startsWith('<svg') && svg.includes('order_items') && !svg.includes('var(--'), 'the SVG is complete');
  await until('closes the editor', `(() => {
    if (!document.querySelector('.tabs-container .tab')) return true;
    document.querySelector('.tabs-container .tab .tab-actions .action-label')?.click(); return false;
  })()`, { inPage: true });
  cli('--reuse-window', dbFile);
  await until('opens the same file again', selectTable('orders'));
  await until('the ER diagram has the saved layout', `
    if (!doc.querySelector('.er-card')) { button('ER Diagram')?.click(); return false; }
    return ${card('orders')}.getAttribute('transform') === '${moved}' && Boolean(button('Hide views'));`);
  await until('focuses the table again', `${card('orders')}.focus(); return true;`);
  await pressKey('Enter');
  await until('Enter opens the table', `return ${heading('orders')};`);

  // Stats and charts
  await until('shows the stats', `
    if (all('.stat-card').length === 6) return true;
    button('Stats & Charts').click(); return false;`);
  await checkNames('Stats & Charts');
  await until('opens the chart builder', press('Quick Chart Builder'));
  await until('picks a column', setValue('[aria-label="X column"]', 'status', 'change'));
  const statuses = demo.prepare('SELECT status, count(*) AS n FROM orders GROUP BY status').all();
  await until('the chart has the right counts', `
    const label = doc.querySelector('.chart-builder svg[role=img]')?.getAttribute('aria-label') ?? '';
    const parts = label.split(', ');
    return parts.length === ${statuses.length} && ${JSON.stringify(statuses.map((s) => `${s.status}: ${s.n}`))}.every((p) => parts.includes(p));`);
  await checkNames('Quick Chart Builder');
  demo.close();

  if (screenshots) await savePictures();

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
  writeSettings('Default Light Modern');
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
