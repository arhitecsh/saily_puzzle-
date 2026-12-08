import { describe, expect, it } from 'vitest';
import { affectedCells, applyMove, optimalMoves4, score } from '../src/shared/puzzle';

describe('cross-toggle rules', () => {
  it('switches the center and four orthogonal neighbours on the tutorial', () => {
    expect(applyMove(0, 4, 3)).toBe(186);
    expect(applyMove(186, 4, 3)).toBe(0);
  });
  it('does not wrap an edge into the next row', () => {
    expect(affectedCells(3, 4)).toEqual([3, 7, 2]);
    expect(applyMove(0, 3, 4)).toBe(140);
  });
  it('solves the documented board using its known three-move solution', () => {
    expect([5, 6, 10].reduce((board, cell) => applyMove(board, cell, 4), 18646)).toBe(0);
  });
  it('rejects fractional and out-of-bounds inputs', () => {
    for (const cell of [-1, 16, 1.5, NaN]) expect(() => applyMove(0, cell, 4)).toThrow();
    for (const board of [-1, 65536, 1.5, NaN]) expect(() => applyMove(board, 0, 4)).toThrow();
  });
});

describe('exact solver and score', () => {
  it('finds the actual optimum for the documented puzzle', () => {
    expect(optimalMoves4(18646)).toBe(3);
    expect(optimalMoves4(0)).toBe(0);
    expect(optimalMoves4(1)).toBeNull();
  });
  it('deducts five points per extra move and never produces negative points', () => {
    expect(score(true, 3, 3)).toBe(100);
    expect(score(true, 5, 3)).toBe(90);
    expect(score(true, 50, 3)).toBe(0);
    expect(score(false, 50, 3)).toBe(0);
  });
  it('rejects an impossible solved move count', () => {
    expect(() => score(true, 2, 3)).toThrow();
  });
});
