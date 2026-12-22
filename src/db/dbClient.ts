import { Worker } from 'node:worker_threads';
import type { DbApi, DbRequest, DbResponse } from './dbWorker';
import type { DatabaseFiles } from './sidecarFiles';

export interface DbSource {
  files: DatabaseFiles;
  fileName: string;
}

interface Pending {
  resolve: (data: never) => void;
  reject: (err: Error) => void;
}

export const CANCELLED = 'Cancelled';
export const RELOADED = 'The database was reloaded.';

/** Owns one worker with one open database. Stopping the worker is the only way to stop a query. */
export class DbClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private disposed = false;
  private load: (() => Promise<DbSource>) | null = null;
  private ready: Promise<void> = Promise.reject(new Error('No database is open.'));

  constructor(private readonly workerPath: string) {
    this.ready.catch(() => {});
  }

  /** Opens the database, and keeps "load" to open it again after a cancel. */
  open(load: () => Promise<DbSource>, reason = RELOADED): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('The database was closed.'));
    this.load = load;
    return this.restart(reason);
  }

  cancel(): Promise<void> {
    return this.load ? this.restart(CANCELLED) : Promise.resolve();
  }

  dispose(): void {
    this.disposed = true;
    this.load = null;
    this.stop('The database was closed.');
    this.ready = Promise.reject(new Error('The database was closed.'));
    this.ready.catch(() => {});
  }

  async call<M extends keyof DbApi>(
    method: M,
    ...args: Parameters<DbApi[M]>
  ): Promise<Awaited<ReturnType<DbApi[M]>>> {
    await this.ready;
    return this.send(method, args);
  }

  private restart(reason: string): Promise<void> {
    this.stop(reason);
    const load = this.load!;
    const start = async () => {
      const { files, fileName } = await load();
      if (this.load !== load || this.ready !== current) throw new Error(reason);
      this.start();
      // Move the bytes when nothing else shares them: a copy doubles the memory of large files
      const owned = [files.main, files.wal, files.journal]
        .filter((file) => file !== null && file.byteLength === file.buffer.byteLength)
        .map((file) => file!.buffer as ArrayBuffer);
      await this.send('open', [files, fileName], owned);
    };
    // Set "ready" first, so calls made now wait for the new worker
    const current: Promise<void> = Promise.resolve().then(start);
    this.ready = current;
    current.catch(() => {});
    return current;
  }

  private start(): void {
    const worker = new Worker(this.workerPath);
    this.worker = worker;
    worker.on('message', (response: DbResponse) => {
      const entry = this.pending.get(response.id);
      this.pending.delete(response.id);
      if (response.ok) entry?.resolve(response.data as never);
      else entry?.reject(new Error(response.error));
    });
    const onEnd = (reason: string) => {
      if (this.worker !== worker) return;
      this.stop(reason);
      this.ready = Promise.reject(new Error(`${reason} Reload the database.`));
      this.ready.catch(() => {});
    };
    worker.on('error', (err) => onEnd(`SQLite stopped: ${err.message}.`));
    worker.on('exit', () => onEnd('SQLite stopped.'));
  }

  private stop(reason: string): void {
    const { worker, pending } = this;
    this.worker = null;
    this.pending = new Map();
    void worker?.terminate();
    for (const { reject } of pending.values()) reject(new Error(reason));
  }

  private send<M extends keyof DbApi>(
    method: M,
    args: Parameters<DbApi[M]>,
    transfer: ArrayBuffer[] = []
  ): Promise<Awaited<ReturnType<DbApi[M]>>> {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('No database is open.'));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const request: DbRequest = { id, method, args };
      this.worker.postMessage(request, transfer);
    });
  }
}
