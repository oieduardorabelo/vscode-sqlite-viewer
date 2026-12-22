// Runs SQLite in a worker thread, so a slow query never blocks VS Code.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parentPort } from 'node:worker_threads';
import type { DatabaseFiles } from './sidecarFiles';
import { SqliteService } from './sqliteService';
import type { ExportFormat, ExportRequest } from './types';

const CHUNK_CHARS = 1024 * 1024;
const service = new SqliteService();

const api = {
  open: (files: DatabaseFiles, fileName: string) =>
    service.open(files, fileName, fs.readFileSync(path.join(__dirname, 'sql-wasm.wasm'))),
  getSchema: service.getSchema.bind(service),
  getRows: service.getRows.bind(service),
  executeQuery: service.executeQuery.bind(service),
  getQueryPlan: service.getQueryPlan.bind(service),
  getColumnStats: service.getColumnStats.bind(service),
  getCellDetail: service.getCellDetail.bind(service),
  exportToFile(request: ExportRequest, format: ExportFormat, file: string): void {
    const fd = fs.openSync(file, 'w');
    try {
      let buffer = '';
      for (const text of service.exportChunks(request, format)) {
        buffer += text;
        if (buffer.length >= CHUNK_CHARS) {
          fs.writeFileSync(fd, buffer);
          buffer = '';
        }
      }
      fs.writeFileSync(fd, buffer);
    } finally {
      fs.closeSync(fd);
    }
  }
};

export type DbApi = typeof api;
export type DbRequest = { id: number; method: keyof DbApi; args: unknown[] };
export type DbResponse = { id: number; ok: true; data: unknown } | { id: number; ok: false; error: string };

parentPort?.on('message', async ({ id, method, args }: DbRequest) => {
  let response: DbResponse;
  try {
    const data = await (api[method] as (...a: unknown[]) => unknown)(...args);
    response = { id, ok: true, data };
  } catch (err) {
    response = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  parentPort?.postMessage(response);
});
