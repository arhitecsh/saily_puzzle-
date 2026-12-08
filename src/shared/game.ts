import { applyMove, optimalMoves4, score } from './puzzle.ts';

export const MAX_MOVES = 50;
export const PUZZLES = [
  { title: 'Первая искра', board: 18646 },
  { title: 'По диагонали', board: [0, 5, 10, 15].reduce((b, c) => applyMove(b, c, 4), 0) },
  { title: 'Цепная реакция', board: [1, 6, 9, 12, 15].reduce((b, c) => applyMove(b, c, 4), 0) },
] as const;

export interface Attempt {
  puzzleIndex: number;
  board: number;
  moves: number[];
  status: 'active' | 'solved' | 'failed';
  points: number;
  optimal: number;
}
export interface Session { attempt: Attempt; tutorialComplete: boolean }

export function createAttempt(index: number): Attempt {
  if (!Number.isInteger(index) || index < 0 || index >= PUZZLES.length) throw new RangeError('Invalid puzzle');
  const board = PUZZLES[index].board;
  const optimal = optimalMoves4(board);
  if (optimal === null || optimal === 0) throw new Error('Puzzle must have a nonempty solution');
  return { puzzleIndex: index, board, moves: [], status: 'active', points: 0, optimal };
}

export function makeMove(attempt: Attempt, cell: number): Attempt {
  if (attempt.status !== 'active') return attempt;
  const board = applyMove(attempt.board, cell, 4);
  const moves = [...attempt.moves, cell];
  const status = board === 0 ? 'solved' : moves.length >= MAX_MOVES ? 'failed' : 'active';
  return { ...attempt, board, moves, status, points: score(status === 'solved', moves.length, attempt.optimal) };
}

export function restoreSession(value: string | null): Session | null {
  if (!value || value.length > 10000) return null;
  try {
    const data = JSON.parse(value);
    if (!data || data.version !== 1 || typeof data.tutorialComplete !== 'boolean'
      || !Array.isArray(data.moves) || data.moves.length > MAX_MOVES) return null;
    let attempt = createAttempt(data.puzzleIndex);
    for (const cell of data.moves) {
      if (attempt.status !== 'active') return null;
      attempt = makeMove(attempt, cell);
    }
    return { attempt, tutorialComplete: data.tutorialComplete };
  } catch {
    return null;
  }
}
