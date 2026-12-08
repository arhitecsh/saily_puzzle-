import { describe,it,expect } from 'vitest';
import { openDatabase } from '../src/server/db';
import { dailyService } from '../src/server/daily';
import { puzzleForDay } from '../src/server/calendar';
import { PUZZLES } from '../src/shared/game';
import { symmetries } from './fixtures/boards';

describe('daily review regressions',()=>{
  it('keeps every ranked field separate from practice and its symmetries',()=>{
    const excluded=new Set([...PUZZLES.map(p=>p.board),19].flatMap(symmetries));
    const ranked=new Set<number>();
    for(let i=0;i<60;i++) {
      const day=new Date(Date.parse('2026-12-07T12:00:00Z')+i*86400000).toISOString().slice(0,10);
      const board=puzzleForDay(day).board;
      expect(excluded.has(board)).toBe(false);
      for(const equivalent of symmetries(board)) expect(ranked.has(equivalent)).toBe(false);
      ranked.add(board);
    }
  });
  it('samples the new day after waiting for the user creation lock',async()=>{
    const db=await openDatabase({dataDir:'memory://'});
    let now=Date.parse('2026-12-07T20:59:59Z');let waited=false;
    try {
      await db.query("INSERT INTO users(id,provider,first_name) VALUES('u','demo','Test')");
      const delayed={...db,transaction:<T>(work:Parameters<typeof db.transaction<T>>[0])=>db.transaction(tx=>work({query:async(sql,values)=>{
        // Model the database wait crossing midnight before the first statement returns.
        if(!waited){waited=true;now=Date.parse('2026-12-07T21:00:01Z');}
        return tx.query(sql,values);
      }}))};
      const daily=dailyService(delayed,()=>now);
      const attempt=await daily.start('u',puzzleForDay('2026-12-08').id);
      expect(attempt.dayKey).toBe('2026-12-08');
    } finally {await db.close();}
  });
  it('finalizes all overdue players without requiring them to return',async()=>{
    const db=await openDatabase({dataDir:'memory://'});
    let now=Date.parse('2026-12-07T20:59:59Z');
    try {
      await db.query("INSERT INTO users(id,provider,first_name) VALUES('absent','demo','Test')");
      const daily=dailyService(db,()=>now);
      await daily.start('absent',puzzleForDay('2026-12-07').id);
      now=Date.parse('2026-12-07T21:10:00Z');
      await daily.expireDue();
      expect((await db.query('SELECT status,points FROM attempts')).rows).toEqual([{status:'expired',points:0}]);
      expect((await db.query('SELECT status,points FROM results')).rows).toEqual([{status:'expired',points:0}]);
    } finally {await db.close();}
  });
});
