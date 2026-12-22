// SQLite keeps recent changes beside the database file, in "-wal" or "-journal".
// This gives the bytes that SQLite would read, from copies of these files.
// Formats: https://www.sqlite.org/fileformat2.html

export interface DatabaseFiles {
  main: Uint8Array;
  wal: Uint8Array | null;
  journal: Uint8Array | null;
}

export interface MergedDatabase {
  bytes: Uint8Array;
  /** Pages taken from the -wal file. */
  walPages: number;
  isWalMode: boolean;
}

const WAL_HEADER = 32;
const WAL_FRAME_HEADER = 24;
const WAL_MAGIC = 0x377f0682;
const WAL_VERSION = 3007000;
const JOURNAL_MAGIC = [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7];
const JOURNAL_HEADER = 28;

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const isPageSize = (size: number) => size >= 512 && size <= 65536 && (size & (size - 1)) === 0;

/**
 * Changes when SQLite starts a new -wal or -journal file. If it is the same before and after
 * reading the main file, the files belong together.
 */
export function sidecarIdentity({ wal, journal }: Pick<DatabaseFiles, 'wal' | 'journal'>): string {
  // Bytes 8-11 of a journal are the row count, which grows during a transaction
  const parts = [wal?.subarray(0, WAL_HEADER) ?? [], journal?.subarray(12, JOURNAL_HEADER) ?? []];
  return parts.map((part) => Array.from(part).join(',')).join('|');
}

const SIDECARS = { wal: '-wal', journal: '-journal' } as const;
export const DATABASE_FILE_SUFFIXES = ['', ...Object.values(SIDECARS)] as const;
type FileSuffix = (typeof DATABASE_FILE_SUFFIXES)[number];

const MAX_READS = 10;

export interface DatabaseFileReader {
  /** Gives null for a missing file, and fails for a file that can not be read. */
  read: (suffix: FileSuffix) => Promise<Uint8Array | null>;
  /** Changes with every write to the main file. */
  version: () => Promise<string>;
  exists: (absolutePath: string) => Promise<boolean>;
}

/** Reads files that belong together, also while another program writes. */
export async function readDatabaseFiles({
  read,
  version,
  exists
}: DatabaseFileReader): Promise<DatabaseFiles> {
  const readSidecars = async () => {
    const [wal, journal] = await Promise.all([read(SIDECARS.wal), read(SIDECARS.journal)]);
    return { wal: wal?.length ? wal : null, journal: journal && isActive(journal) ? journal : null };
  };
  for (let attempt = 1; attempt <= MAX_READS; attempt++) {
    const identity = sidecarIdentity(await readSidecars());
    const before = await version();
    const main = await read('');
    if (!main) throw new Error('The file does not exist.');
    // Read them again after the main file, so they have every page that changed in it
    const sidecars = await readSidecars();
    const isCovered = sidecars.wal || sidecars.journal || before === (await version());
    // Once more, because a file can start again while it is read
    const identities = [sidecarIdentity(sidecars), sidecarIdentity(await readSidecars())];
    if (isCovered && identities.every((other) => other === identity)) {
      const superJournal = sidecars.journal && superJournalOf(sidecars.journal);
      // Without its super-journal, the transaction over many files is committed
      if (superJournal && !(await exists(superJournal))) sidecars.journal = null;
      return { main, ...sidecars };
    }
    await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
  }
  throw new Error('Another program changes this file all the time. Try to reload it later.');
}

/** SQLite can keep an old journal file, with zeros in place of the header. */
function isActive(journal: Uint8Array, at = 0): boolean {
  return at + JOURNAL_HEADER <= journal.length && JOURNAL_MAGIC.every((byte, i) => journal[at + i] === byte);
}

/** Name at the end of the journal: name, length, checksum, magic. */
function superJournalOf(journal: Uint8Array): string | null {
  const end = journal.length - 16;
  if (end < JOURNAL_HEADER || !JOURNAL_MAGIC.every((byte, i) => journal[end + 8 + i] === byte)) return null;
  const length = viewOf(journal).getUint32(end);
  if (length === 0 || length > end) return null;
  const name = journal.subarray(end - length, end);
  const checksum = name.reduce((sum, byte) => (sum + ((byte << 24) >> 24)) >>> 0, 0);
  return checksum === viewOf(journal).getUint32(end + 4) ? new TextDecoder().decode(name) : null;
}

/** Can change "main" itself, to need less memory. */
export function mergeDatabaseFiles({ main, wal, journal }: DatabaseFiles): MergedDatabase {
  let bytes = journal ? rollBack(main, journal) : main;
  let walPages = 0;
  if (wal && bytes.length > 0) ({ bytes, walPages } = applyWal(bytes, wal));

  const isWalMode = bytes.length >= 100 && bytes[19] === 2;
  if (isWalMode) {
    // sql.js has no shared memory, so it can not open a file in WAL mode
    bytes[18] = bytes[19] = 1;
  }
  return { bytes, walPages, isWalMode };
}

/** Copies the newest committed version of each page over the main file. */
function applyWal(main: Uint8Array, wal: Uint8Array): { bytes: Uint8Array; walPages: number } {
  const unchanged = { bytes: main, walPages: 0 };
  if (wal.length < WAL_HEADER) return unchanged;
  const view = viewOf(wal);
  const magic = view.getUint32(0);
  const pageSize = view.getUint32(8);
  if ((magic & ~1) >>> 0 !== WAL_MAGIC || !isPageSize(pageSize)) return unchanged;

  const isLittleEndian = (magic & 1) === 0;
  let s1 = 0;
  let s2 = 0;
  const addToChecksum = (start: number, end: number) => {
    for (let i = start; i < end; i += 8) {
      s1 = (s1 + view.getUint32(i, isLittleEndian) + s2) >>> 0;
      s2 = (s2 + view.getUint32(i + 4, isLittleEndian) + s1) >>> 0;
    }
  };
  addToChecksum(0, 24);
  if (s1 !== view.getUint32(24) || s2 !== view.getUint32(28)) return unchanged;
  if (view.getUint32(4) !== WAL_VERSION) throw new Error('This version of the -wal file is not supported.');

  const committed = new Map<number, number>();
  let pending = new Map<number, number>();
  let pageCount = 0;
  const frameSize = WAL_FRAME_HEADER + pageSize;
  for (let frame = WAL_HEADER; frame + frameSize <= wal.length; frame += frameSize) {
    const page = view.getUint32(frame);
    // Frames after a restart of the file have older salts
    const isCurrent =
      view.getUint32(frame + 8) === view.getUint32(16) &&
      view.getUint32(frame + 12) === view.getUint32(20);
    if (page === 0 || !isCurrent) break;
    addToChecksum(frame, frame + 8);
    addToChecksum(frame + WAL_FRAME_HEADER, frame + frameSize);
    if (s1 !== view.getUint32(frame + 16) || s2 !== view.getUint32(frame + 20)) break;

    pending.set(page, frame + WAL_FRAME_HEADER);
    // Only the last frame of a transaction has the size of the database
    const sizeAfterCommit = view.getUint32(frame + 4);
    if (sizeAfterCommit > 0) {
      for (const [number, offset] of pending) committed.set(number, offset);
      pending = new Map();
      pageCount = sizeAfterCommit;
    }
  }
  // Every page is in one of the files, so a larger size is damage
  if (committed.size === 0 || pageCount * pageSize > main.length + wal.length) return unchanged;

  const bytes = resized(main, pageCount * pageSize);
  let walPages = 0;
  for (const [number, offset] of committed) {
    if (number > pageCount) continue;
    bytes.set(wal.subarray(offset, offset + pageSize), (number - 1) * pageSize);
    walPages++;
  }
  return { bytes, walPages };
}

/** Puts back the old pages of a transaction that did not finish. */
function rollBack(main: Uint8Array, journal: Uint8Array): Uint8Array {
  const view = viewOf(journal);
  if (!isActive(journal)) return main;
  const sectorSize = view.getUint32(20);
  // Old versions of SQLite write 0, for the page size of the main file. There, 1 means 65536
  const mainPageSize = main.length >= 100 ? viewOf(main).getUint16(16) : 0;
  const pageSize = view.getUint32(24) || (mainPageSize === 1 ? 65536 : mainPageSize);
  if (!isPageSize(pageSize) || sectorSize < 32 || (sectorSize & (sectorSize - 1)) !== 0) return main;

  const recordSize = pageSize + 8;
  const originalSize = view.getUint32(16) * pageSize;
  if (originalSize > main.length + journal.length) return main;
  const bytes = resized(main, originalSize);
  const done = new Set<number>();
  let at = 0;
  while (isActive(journal, at)) {
    const nonce = view.getUint32(at + 12);
    let count = view.getUint32(at + 8);
    at += sectorSize;
    if (count === 0xffffffff) count = Math.floor((journal.length - at) / recordSize);
    for (; count > 0; count--, at += recordSize) {
      if (at + recordSize > journal.length) return bytes;
      const page = view.getUint32(at);
      const content = journal.subarray(at + 4, at + 4 + pageSize);
      let checksum = nonce;
      for (let i = pageSize - 200; i > 0; i -= 200) checksum = (checksum + content[i]) >>> 0;
      if (page === 0 || checksum !== view.getUint32(at + 4 + pageSize)) return bytes;
      const offset = (page - 1) * pageSize;
      // The first copy of a page is the oldest
      if (!done.has(page) && offset + pageSize <= bytes.length) bytes.set(content, offset);
      done.add(page);
    }
    // Each header starts at a new sector
    at = Math.ceil(at / sectorSize) * sectorSize;
  }
  return bytes;
}

function resized(bytes: Uint8Array, length: number): Uint8Array {
  if (length === bytes.length) return bytes;
  const result = new Uint8Array(length);
  result.set(bytes.subarray(0, length));
  return result;
}
