import { randomUUID } from 'node:crypto';
import type { Database, Sql } from './db.ts';
import type { DailyAttempt, DailyStatus, Today } from '../shared/daily.ts';
import { applyMove, score } from '../shared/puzzle.ts';
import { closesAt, dayKey, GRACE, puzzleForDay, weekKey } from './calendar.ts';

type Row = Record<string, unknown> & {id:string;user_id:string;puzzle_id:string;day_key:string;week_key:string;
  title:string;board:number;move_count:number;status:DailyStatus;points:number|null;optimal:number;
  closes_at:string|number;grace_ends_at:string|number};

export class DailyError extends Error {
  status:number;code:string;attempt?:DailyAttempt;
  constructor(status: number, code: string, message: string, attempt?: DailyAttempt) {
    super(message);this.status=status;this.code=code;this.attempt=attempt;
  }
}
const select = 'SELECT a.*,p.optimal,p.title FROM attempts a JOIN puzzles p ON p.id=a.puzzle_id';
function view(row: Row): DailyAttempt {
  return {id:row.id,puzzleId:row.puzzle_id,dayKey:row.day_key,weekKey:row.week_key,title:row.title,
    board:row.board,moves:row.move_count,sequence:row.move_count,status:row.status,
    points:row.status==='active'?null:row.points,optimal:row.status==='active'?null:row.optimal,
    closesAt:new Date(Number(row.closes_at)).toISOString(),graceEndsAt:new Date(Number(row.grace_ends_at)).toISOString()};
}
async function finalize(tx: Sql, row: Row, status: 'solved'|'failed'|'expired', points: number, time: number) {
  row.status=status;row.points=points;
  await tx.query('UPDATE attempts SET status=$2,points=$3,board=$4,move_count=$5 WHERE id=$1',
    [row.id,status,points,row.board,row.move_count]);
  await tx.query('INSERT INTO results(attempt_id,user_id,day_key,week_key,status,points) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(attempt_id) DO NOTHING',
    [row.id,row.user_id,row.day_key,row.week_key,status,points]);
  if (status === 'solved') {
    await tx.query(
      'UPDATE users SET referral_activated_at=COALESCE(referral_activated_at,$2) WHERE id=$1 AND attributed_invite_token IS NOT NULL AND referral_activated_at IS NULL',
      [row.user_id, time],
    );
  }
}
async function expire(tx: Sql, user: string, now: number) {
  const rows=await tx.query<Row>(`${select} WHERE a.user_id=$1 AND a.status='active' AND a.grace_ends_at<=$2 FOR UPDATE OF a`,[user,now]);
  for(const row of rows.rows) await finalize(tx,row,'expired',0,now);
}
export async function expireAllDueInTx(tx: Sql, now: number) {
  const rows=await tx.query<Row>(`${select} WHERE a.status='active' AND a.grace_ends_at<=$1 ORDER BY a.id FOR UPDATE OF a`,[now]);
  for(const row of rows.rows) await finalize(tx,row,'expired',0,now);
}
export async function ensurePuzzle(tx: Sql, day: string) {
  const puzzle=puzzleForDay(day);
  await tx.query('INSERT INTO puzzles(id,day_key,title,initial_board,optimal) VALUES($1,$2,$3,$4,$5) ON CONFLICT(day_key) DO NOTHING',
    [puzzle.id,day,puzzle.title,puzzle.board,puzzle.optimal]);
  const saved=await tx.query<{id:string;day_key:string;title:string;initial_board:number;optimal:number}>('SELECT * FROM puzzles WHERE day_key=$1',[day]);
  const row=saved.rows[0];
  return {id:row.id,day:row.day_key,title:row.title,board:row.initial_board,optimal:row.optimal};
}

export function dailyService(db: Database, now: () => number) {
  return {
    async expireDue() {
      let count: number;
      do {
        count=await db.transaction(async tx=>{
          const time=now();
          const rows=await tx.query<Row>(`${select} WHERE a.status='active' AND a.grace_ends_at<=$1 ORDER BY a.id LIMIT 500 FOR UPDATE OF a SKIP LOCKED`,[time]);
          for(const row of rows.rows) await finalize(tx,row,'expired',0,time);
          return rows.rows.length;
        });
      } while(count===500);
    },
    today(user: string): Promise<Today> { return db.transaction(async tx => {
      const time=now();const day=dayKey(time);
      await expire(tx,user,time);
      const puzzle=await ensurePuzzle(tx,day);
      const rows=await tx.query<Row>(`${select} WHERE a.user_id=$1 AND (a.day_key=$2 OR a.status='active') ORDER BY (a.status='active') DESC,a.day_key ASC LIMIT 1`,[user,day]);
      return {dayKey:day,puzzleId:puzzle.id,title:puzzle.title,initialBoard:puzzle.board,
        closesAt:new Date(closesAt(day)).toISOString(),graceEndsAt:new Date(closesAt(day)+GRACE).toISOString(),
        serverTime:new Date(time).toISOString(),attempt:rows.rows[0]?view(rows.rows[0]):null};
    }); },
    start(user: string, puzzleId: string, inviteToken?: string): Promise<DailyAttempt> {return db.transaction(async tx => {
      // Serialize starts for this user across different day keys, then sample the clock.
      const userRow=await tx.query<{id:string;referral_eligible:boolean;pending_invite_token:string|null;attributed_invite_token:string|null}>(
        'SELECT id,referral_eligible,pending_invite_token,attributed_invite_token FROM users WHERE id=$1 FOR UPDATE',[user]);
      const time=now();const day=dayKey(time);
      await expire(tx,user,time);
      const puzzle=await ensurePuzzle(tx,day);
      if(puzzleId!==puzzle.id) throw new DailyError(409,'DAY_CHANGED','Игровой день сменился. Обновите задачу.');
      const previous=await tx.query<Row>(`${select} WHERE a.user_id=$1 AND a.status='active' AND a.day_key<>$2 LIMIT 1`,[user,day]);
      if(previous.rows[0]) throw new DailyError(409,'PREVIOUS_ATTEMPT','Сначала завершите предыдущую попытку.',view(previous.rows[0]));
      const u=userRow.rows[0];
      if(u && u.referral_eligible && !u.attributed_invite_token) {
        const prior=await tx.query<{id:string}>('SELECT id FROM attempts WHERE user_id=$1 LIMIT 1',[user]);
        if(prior.rows.length===0) {
          const candidate=u.pending_invite_token ?? (inviteToken?.trim() || null);
          if(candidate) {
            const inv=await tx.query<{token:string;inviter_id:string}>(
              'SELECT token,inviter_id FROM invites WHERE token=$1 AND revoked_at IS NULL AND expires_at>$2 AND inviter_id<>$3',
              [candidate,time,user]);
            if(inv.rows[0]) {
              await tx.query(
                'UPDATE users SET attributed_invite_token=$2,attributed_inviter_id=$3,attributed_at=$4,referral_eligible=FALSE WHERE id=$1',
                [user,inv.rows[0].token,inv.rows[0].inviter_id,time]);
            }
          }
        }
      }
      await tx.query('UPDATE users SET referral_eligible=FALSE WHERE id=$1 AND referral_eligible=TRUE',[user]);
      await tx.query('INSERT INTO attempts(id,user_id,puzzle_id,day_key,week_key,board,closes_at,grace_ends_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,day_key) DO NOTHING',
        [randomUUID(),user,puzzle.id,day,weekKey(day),puzzle.board,closesAt(day),closesAt(day)+GRACE]);
      const rows=await tx.query<Row>(`${select} WHERE a.user_id=$1 AND a.day_key=$2`,[user,day]);
      return view(rows.rows[0]);
    });},
    get(user: string, id: string): Promise<DailyAttempt> {return db.transaction(async tx => {
      await expire(tx,user,now());
      const rows=await tx.query<Row>(`${select} WHERE a.id=$1 AND a.user_id=$2`,[id,user]);
      if(!rows.rows[0]) throw new DailyError(404,'NOT_FOUND','Попытка не найдена.');
      return view(rows.rows[0]);
    });},
    async move(user: string,id: string,sequence: number,cell: number): Promise<DailyAttempt> {
      // Return conflicts after COMMIT so expiration is never undone by the error response.
      const outcome=await db.transaction(async tx => {
        const current=now();
        await expire(tx,user,current);
        const rows=await tx.query<Row>(`${select} WHERE a.id=$1 AND a.user_id=$2 FOR UPDATE OF a`,[id,user]);
        const row=rows.rows[0];
        if(!row) return new DailyError(404,'NOT_FOUND','Попытка не найдена.');
        const checkTime=now();
        if(row.status==='active' && Number(row.grace_ends_at)<=checkTime) await finalize(tx,row,'expired',0,checkTime);
        const old=await tx.query<{cell:number}>('SELECT cell FROM moves WHERE attempt_id=$1 AND sequence=$2',[id,sequence]);
        if(old.rows[0]?.cell===cell) return view(row);
        if(old.rows[0] || sequence!==row.move_count+1 || row.status!=='active') {
          return new DailyError(409,'ATTEMPT_CHANGED','Попытка уже обновлена. Загружено серверное состояние.',view(row));
        }
        row.board=applyMove(row.board,cell,4);row.move_count++;
        await tx.query('INSERT INTO moves(attempt_id,sequence,cell) VALUES($1,$2,$3)',[id,sequence,cell]);
        if(row.board===0) await finalize(tx,row,'solved',score(true,row.move_count,row.optimal),checkTime);
        else if(row.move_count>=50) await finalize(tx,row,'failed',0,checkTime);
        else await tx.query('UPDATE attempts SET board=$2,move_count=$3 WHERE id=$1',[id,row.board,row.move_count]);
        return view(row);
      });
      if(outcome instanceof DailyError) throw outcome;
      return outcome;
    },
  };
}
