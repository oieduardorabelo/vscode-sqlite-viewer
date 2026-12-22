// Checks the .vsix content, and that names and versions repeated in other files still match.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const vsix = `${pkg.name}-${pkg.version}.vsix`;
const read = (file) => fs.readFileSync(file, 'utf8');
const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' });

// A new file in the .vsix must be added here on purpose
const EXPECTED_FILES = [
  '[Content_Types].xml',
  'extension.vsixmanifest',
  'extension/LICENSE.txt',
  'extension/changelog.md',
  'extension/dist/dbWorker.js',
  'extension/dist/extension.js',
  'extension/dist/sql-wasm.wasm',
  'extension/dist/webview/assets/index.css',
  'extension/dist/webview/assets/index.js',
  'extension/dist/webview/index.html',
  'extension/media/icon.png',
  'extension/package.json',
  'extension/readme.md'
];

const problems = [];
const files = unzip('-Z1', vsix).trim().split('\n');
for (const f of files) if (!EXPECTED_FILES.includes(f)) problems.push(`${vsix} has extra file ${f}, add it to .vscodeignore`);
for (const f of EXPECTED_FILES) if (!files.includes(f)) problems.push(`${vsix} misses ${f}`);

const packedReadme = files.includes('extension/readme.md') ? unzip('-p', vsix, 'extension/readme.md') : '';
for (const [, link] of packedReadme.matchAll(/\]\(([^)\s]+)\)/g)) {
  if (!/^(https:\/\/|#)/.test(link)) problems.push(`README link "${link}" does not work on the Marketplace page`);
}

const id = `${pkg.publisher}.${pkg.name}`;
const minVscode = pkg.engines.vscode.replace(/^\D+/, '');
const vsce = pkg.scripts.package.match(/@vscode\/vsce@[\d.]+/)?.[0];
const MUST_CONTAIN = [
  ['README.md', `itemName=${id}`],
  ['README.md', `code --install-extension ${id}\n`],
  ['.github/workflows/ci.yml', `'${minVscode}'`],
  ['.github/workflows/publish.yml', `${vsce} publish`]
];
for (const [file, text] of MUST_CONTAIN) {
  if (!read(file).includes(text)) problems.push(`${file} must contain "${text.trim()}", to match package.json`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
