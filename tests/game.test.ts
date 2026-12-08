import { describe, expect, it } from 'vitest';
import { createAttempt, makeMove, restoreSession } from '../src/shared/game';

describe('attempt lifecycle', () => {
  it('counts valid moves and finishes with a real result', () => {
    let attempt = createAttempt(0);
    for (const cell of [5, 6, 10]) attempt = makeMove(attempt, cell);
    expect(attempt.board).toBe(0);
    expect(attempt.moves).toEqual([5, 6, 10]);
    expect(attempt.status).toBe('solved');
    expect(attempt.points).toBe(100);
    expect(makeMove(attempt, 0)).toEqual(attempt);
  });
  it('includes repeated taps in the move count instead of treating them as undo', () => {
    let attempt = createAttempt(0);
    for (const cell of [0, 0, 5, 6, 10]) attempt = makeMove(attempt, cell);
    expect(attempt.moves).toHaveLength(5);
    expect(attempt.points).toBe(90);
  });
  it('accepts a solution on the final allowed move', () => {
    let attempt = createAttempt(1);
    for (let i = 0; i < 46; i++) attempt = makeMove(attempt, 1);
    for (const cell of [0, 5, 10, 15]) attempt = makeMove(attempt, cell);
    expect(attempt.moves).toHaveLength(50);
    expect(attempt.status).toBe('solved');
  });
  it('ends an unsolved attempt at the move limit', () => {
    let attempt = createAttempt(0);
    for (let i = 0; i < 50; i++) attempt = makeMove(attempt, 0);
    expect(attempt.status).toBe('failed');
    expect(attempt.points).toBe(0);
    expect(makeMove(attempt, 5)).toEqual(attempt);
  });
});

describe('local progress restoration', () => {
  it('replays moves and ignores forged stored score/board/status', () => {
    const restored = restoreSession(JSON.stringify({version: 1, tutorialComplete: true, puzzleIndex: 0,
      moves: [0, 0, 5, 6, 10], board: 0, points: 999, status: 'active'}));
    expect(restored?.attempt.status).toBe('solved');
    expect(restored?.attempt.points).toBe(90);
  });
  it('falls back safely for malformed, incompatible or invalid saves', () => {
    for (const value of ['not json', 'null', '{}',
      JSON.stringify({version: 1, tutorialComplete: true, puzzleIndex: 999, moves: []}),
      JSON.stringify({version: 1, tutorialComplete: true, puzzleIndex: 0, moves: [16]}),
      JSON.stringify({version: 1, tutorialComplete: true, puzzleIndex: 0, moves: [5, 6, 10, 0]})]) {
      expect(restoreSession(value)).toBeNull();
    }
  });
});
