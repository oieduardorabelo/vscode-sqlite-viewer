import type { ErLayout, TableInfo } from '@shared/db/types';

export interface NodePosition {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const ER_NODE_WIDTH = 236;
export const ER_HEADER_HEIGHT = 34;
export const ER_ROW_HEIGHT = 23;
export const ER_COMPACT_HEIGHT = 56;
const ER_NEW_TABLE_GAP = 48;
const ER_ROW_GAP = 34;

export function getTableCardHeight(table: TableInfo, compact: boolean): number {
  if (compact) return ER_COMPACT_HEIGHT;
  const rows = Math.max(1, table.columns.length);
  return ER_HEADER_HEIGHT + rows * ER_ROW_HEIGHT + 8;
}

/**
 * Computes a deterministic, FK-aware layered layout placing referenced (parent) tables
 * to the left of referencing (child) tables, minimizing vertical collisions.
 */
export function computeErLayout(
  tables: TableInfo[],
  compact: boolean
): Record<string, NodePosition> {
  const positions: Record<string, NodePosition> = {};
  if (tables.length === 0) return positions;

  const tableMap = new Map(tables.map((t) => [t.name, t]));
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();

  for (const t of tables) {
    inDegree.set(t.name, 0);
    children.set(t.name, []);
    parents.set(t.name, []);
  }

  for (const t of tables) {
    const seenParents = new Set<string>();
    for (const fk of t.foreignKeys) {
      if (fk.toTable === t.name || !tableMap.has(fk.toTable) || seenParents.has(fk.toTable)) {
        continue;
      }
      seenParents.add(fk.toTable);
      parents.get(t.name)!.push(fk.toTable);
      children.get(fk.toTable)!.push(t.name);
      inDegree.set(t.name, (inDegree.get(t.name) ?? 0) + 1);
    }
  }

  // Depth from the tables without foreign keys: parents go left
  const level = new Map<string, number>();
  const remaining = new Map(inDegree);
  const queue: string[] = [];

  for (const t of tables) {
    if ((remaining.get(t.name) ?? 0) === 0) {
      queue.push(t.name);
      level.set(t.name, 0);
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const curLevel = level.get(current) ?? 0;
    for (const ch of children.get(current) ?? []) {
      const nextLvl = Math.max(level.get(ch) ?? 0, curLevel + 1);
      level.set(ch, nextLvl);
      const deg = (remaining.get(ch) ?? 1) - 1;
      remaining.set(ch, deg);
      if (deg === 0) queue.push(ch);
    }
  }

  // Handle cycles cleanly
  for (const t of tables) {
    if (!level.has(t.name)) {
      level.set(t.name, 1);
    }
  }

  // Group isolated (no FK links in or out) tables into a tidy trailing row if many exist
  const connectedLayers = new Map<number, TableInfo[]>();
  const isolated: TableInfo[] = [];

  for (const t of tables) {
    const hasLinks =
      (parents.get(t.name)?.length ?? 0) > 0 || (children.get(t.name)?.length ?? 0) > 0;
    if (!hasLinks) {
      isolated.push(t);
    } else {
      const lvl = level.get(t.name) ?? 0;
      const list = connectedLayers.get(lvl) ?? [];
      list.push(t);
      connectedLayers.set(lvl, list);
    }
  }

  const gapX = 96;
  const gapY = ER_ROW_GAP;
  const startX = 48;
  const startY = 48;

  const sortedLevels = Array.from(connectedLayers.keys()).sort((a, b) => a - b);
  let maxConnectedY = startY;

  for (let colIdx = 0; colIdx < sortedLevels.length; colIdx++) {
    const lvl = sortedLevels[colIdx];
    const group = connectedLayers.get(lvl)!.sort((a, b) => a.name.localeCompare(b.name));
    let y = startY;
    const x = startX + colIdx * (ER_NODE_WIDTH + gapX);

    for (const t of group) {
      const height = getTableCardHeight(t, compact);
      positions[t.name] = { x, y, width: ER_NODE_WIDTH, height };
      y += height + gapY;
    }
    if (y > maxConnectedY) maxConnectedY = y;
  }

  // Place isolated tables in a clean multi-column grid below (or from top if none connected)
  if (isolated.length > 0) {
    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(isolated.length))));
    const baseY = sortedLevels.length > 0 ? maxConnectedY + 24 : startY;
    const sorted = isolated.sort((a, b) => a.name.localeCompare(b.name));
    const colY = new Array<number>(cols).fill(baseY);

    for (let i = 0; i < sorted.length; i++) {
      const t = sorted[i];
      const col = i % cols;
      const height = getTableCardHeight(t, compact);
      positions[t.name] = {
        x: startX + col * (ER_NODE_WIDTH + 48),
        y: colY[col],
        width: ER_NODE_WIDTH,
        height
      };
      colY[col] += height + gapY;
    }
  }

  return positions;
}

/** Puts tables where the user left them. Tables that are new since then go below. */
export function applySavedPositions(
  automatic: Record<string, NodePosition>,
  saved: ErLayout['positions']
): Record<string, NodePosition> {
  const names = Object.keys(automatic);
  const known = names.filter((name) => Object.hasOwn(saved, name));
  if (known.length === 0) return automatic;

  const result: Record<string, NodePosition> = {};
  for (const name of known) result[name] = { ...automatic[name], ...saved[name] };
  const bottom = Math.max(...known.map((name) => result[name].y + result[name].height));
  let x = Math.min(...known.map((name) => result[name].x));
  for (const name of names) {
    if (Object.hasOwn(result, name)) continue;
    result[name] = { ...automatic[name], x, y: bottom + ER_NEW_TABLE_GAP };
    x += ER_NODE_WIDTH + ER_NEW_TABLE_GAP;
  }
  return result;
}

/** Moves cards down until none covers another, because cards grow without the compact view. */
export function separateCards(positions: Record<string, NodePosition>): Record<string, NodePosition> {
  const placed: [string, NodePosition][] = [];
  const sorted = Object.entries(positions).sort(([, a], [, b]) => a.y - b.y || a.x - b.x);
  for (const [name, card] of sorted) {
    let y = card.y;
    const findCovered = () =>
      placed.find(
        ([, p]) =>
          card.x < p.x + p.width && p.x < card.x + card.width && y < p.y + p.height && p.y < y + card.height
      );
    for (let hit = findCovered(); hit; hit = findCovered()) y = hit[1].y + hit[1].height + ER_ROW_GAP;
    placed.push([name, { ...card, y }]);
  }
  return Object.fromEntries(placed);
}
