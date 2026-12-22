import esbuild from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const testFiles = fs
  .readdirSync(path.resolve('tests'))
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => path.resolve('tests', f));

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-viewer-tests-'));
const builtFiles = [];
// Tests of DbClient start the real worker
const workerEntry = path.resolve('src/db/dbWorker.ts');
const workerPath = path.join(outDir, 'dbWorker.cjs');
fs.copyFileSync('node_modules/sql.js/dist/sql-wasm.wasm', path.join(outDir, 'sql-wasm.wasm'));

for (const entry of [...testFiles, workerEntry]) {
  const outfile = path.join(outDir, path.basename(entry).replace(/\.ts$/, '.cjs'));
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    outfile,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    external: ['sql.js']
  });
  if (entry !== workerEntry) builtFiles.push(outfile);
}

const result = spawnSync(process.execPath, ['--test', ...builtFiles], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_PATH: path.resolve('node_modules'),
    DB_WORKER_PATH: workerPath
  }
});

fs.rmSync(outDir, { recursive: true, force: true });
process.exit(result.status ?? 1);
