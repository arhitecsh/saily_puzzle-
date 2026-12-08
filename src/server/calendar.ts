import { optimalMoves4 } from '../shared/puzzle.ts';
import { PUZZLES } from '../shared/game.ts';

const DAY = 24 * 60 * 60 * 1000;
const MOSCOW_OFFSET = 3 * 60 * 60 * 1000;
export const GRACE = 10 * 60 * 1000;

export function dayKey(now: number) { return new Date(now + MOSCOW_OFFSET).toISOString().slice(0,10); }
export function closesAt(day: string) { return Date.parse(`${day}T00:00:00+03:00`) + DAY; }
export function weekKey(day: string) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay()+6)%7);
  return date.toISOString().slice(0,10);
}
export function isValidWeekKey(week: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return false;
  const parsed = Date.parse(`${week}T12:00:00Z`);
  if (Number.isNaN(parsed)) return false;
  const roundTrip = new Date(parsed).toISOString().slice(0, 10);
  return roundTrip === week && weekKey(week) === week;
}
export function weekWindow(week: string) {
  if (!isValidWeekKey(week)) throw new Error(`Invalid weekKey: ${week}`);
  const mondayNoon = Date.parse(`${week}T12:00:00Z`);
  const weekEnd = new Date(mondayNoon + 6 * DAY).toISOString().slice(0, 10);
  const finalizesAt = closesAt(weekEnd) + GRACE;
  return { weekStart: week, weekEnd, finalizesAt };
}

let boards: number[] | undefined;
function calendarBoards() {
  if (boards) return boards;
  const initial: number[] = [];
  const canonical = (board: number) => {
    const states: number[] = [];
    for (const reflect of [false,true]) for (let rotation=0;rotation<4;rotation++) {
      let output=0;
      for(let r=0;r<4;r++) for(let c=0;c<4;c++) if(board & (1<<(r*4+c))) {
        let a=r,b=reflect?3-c:c;
        for(let i=0;i<rotation;i++) [a,b]=[b,3-a];
        output |= 1<<(a*4+b);
      }
      states.push(output);
    }
    return Math.min(...states);
  };
  const seen = new Set([...PUZZLES.map(puzzle=>puzzle.board),19].map(canonical));
  for(let board=1;board<65536 && initial.length<60;board++) {
    const optimum=optimalMoves4(board);
    if(optimum===null || optimum<3 || optimum>5 || seen.has(canonical(board))) continue;
    initial.push(board);seen.add(canonical(board));
  }
  boards=initial;return boards;
}

export function puzzleForDay(day: string) {
  const offset = Math.floor((Date.parse(`${day}T00:00:00Z`)-Date.parse('2026-12-07T00:00:00Z'))/DAY);
  const pool=calendarBoards();
  const board=pool[((offset%pool.length)+pool.length)%pool.length];
  return {id:`daily-${day}`, day, title:'Задача дня', board, optimal:optimalMoves4(board)!};
}
