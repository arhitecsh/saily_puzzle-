function assertBoard(board: number, size: 3 | 4) {
  if ((size !== 3 && size !== 4) || !Number.isInteger(board) || board < 0 || board >= 2 ** (size * size)) {
    throw new RangeError('Invalid board');
  }
}

export function affectedCells(cell: number, size: 3 | 4): number[] {
  assertBoard(0, size);
  if (!Number.isInteger(cell) || cell < 0 || cell >= size * size) throw new RangeError('Invalid cell');
  const row = Math.floor(cell / size);
  const col = cell % size;
  const cells = [cell];
  if (row > 0) cells.push(cell - size);
  if (row < size - 1) cells.push(cell + size);
  if (col > 0) cells.push(cell - 1);
  if (col < size - 1) cells.push(cell + 1);
  return cells;
}

export function applyMove(board: number, cell: number, size: 3 | 4): number {
  assertBoard(board, size);
  return affectedCells(cell, size).reduce((state, index) => state ^ (1 << index), board);
}

let distances: Int8Array | undefined;

export function optimalMoves4(board: number): number | null {
  assertBoard(board, 4);
  if (!distances) {
    distances = new Int8Array(65536).fill(-1);
    const queue = new Uint16Array(65536);
    const masks = Array.from({ length: 16 }, (_, cell) => applyMove(0, cell, 4));
    distances[0] = 0;
    let head = 0;
    let tail = 1;
    while (head < tail) {
      const current = queue[head++];
      for (const mask of masks) {
        const next = current ^ mask;
        if (distances[next] !== -1) continue;
        distances[next] = distances[current] + 1;
        queue[tail++] = next;
      }
    }
  }
  return distances[board] === -1 ? null : distances[board];
}

export function score(solved: boolean, moves: number, optimal: number): number {
  if (!Number.isInteger(moves) || !Number.isInteger(optimal) || moves < 0 || optimal < 0 || (solved && moves < optimal)) {
    throw new RangeError('Invalid move count');
  }
  return solved ? Math.max(0, 100 - 5 * (moves - optimal)) : 0;
}
