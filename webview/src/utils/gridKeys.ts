export interface GridCell {
  row: number;
  col: number;
}

type Move = (cell: GridCell, last: GridCell) => GridCell;

const MOVES: Record<string, Move> = {
  ArrowUp: ({ row, col }) => ({ row: row - 1, col }),
  ArrowDown: ({ row, col }) => ({ row: row + 1, col }),
  ArrowLeft: ({ row, col }) => ({ row, col: col - 1 }),
  ArrowRight: ({ row, col }) => ({ row, col: col + 1 }),
  Home: ({ row }) => ({ row, col: 0 }),
  End: ({ row }, last) => ({ row, col: last.col })
};

const JUMPS: Record<string, Move> = {
  Home: () => ({ row: 0, col: 0 }),
  End: (_cell, last) => last
};

/** The cell to go to, or null when the key does not move in a grid. */
export function moveInGrid(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean },
  active: GridCell | null,
  size: { rows: number; cols: number }
): GridCell | null {
  if (e.altKey || e.shiftKey || size.rows === 0 || size.cols === 0) return null;
  const isJump = e.ctrlKey || e.metaKey;
  const move = (isJump ? JUMPS : MOVES)[e.key];
  if (!move) return null;
  if (!active && !isJump) return { row: 0, col: 0 };
  const last = { row: size.rows - 1, col: size.cols - 1 };
  const next = move(active ?? { row: 0, col: 0 }, last);
  return {
    row: Math.max(0, Math.min(last.row, next.row)),
    col: Math.max(0, Math.min(last.col, next.col))
  };
}
