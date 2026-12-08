import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameServer } from '../src/server/app';
import { BASE_TIME, signedInitData, TEST_BOT_TOKEN } from './fixtures/telegram';
import type { DailyAttempt } from '../src/shared/daily';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { solution } from './fixtures/boards';
import { puzzleForDay } from '../src/server/calendar';

const origin = 'https://game.test';
let now = BASE_TIME;
let clock = () => now;
let uid = 100;
let server: Awaited<ReturnType<typeof createGameServer>>;
beforeAll(async () => { server = await createGameServer({botToken: TEST_BOT_TOKEN, origin, dataDir: 'memory://', now: () => clock()}); }, 30000);
afterAll(async () => { await server.close(); });
beforeEach(() => { now = BASE_TIME;clock=()=>now; });

async function login() {
  const r = await server.app.inject({method:'POST', url:'/api/session', headers:{origin}, payload:{initData:signedInitData(++uid, now)}});
  expect(r.statusCode).toBe(200);
  const body = r.json();
  return {cookie: r.cookies.find(c => c.name === 'dpl_session')!.name + '=' + r.cookies.find(c => c.name === 'dpl_session')!.value,
    origin, 'x-csrf-token':body.csrfToken};
}
async function begin(headers: Record<string,string>): Promise<DailyAttempt> {
  const today = await server.app.inject({url:'/api/today', headers});
  expect(today.statusCode).toBe(200);
  const r = await server.app.inject({method:'POST', url:'/api/attempts', headers, payload:{puzzleId:today.json().puzzleId}});
  expect(r.statusCode).toBe(200);
  return r.json();
}
function move(headers: Record<string,string>, id: string, sequence: number, cell: number) {
  return server.app.inject({method:'POST', url:`/api/attempts/${id}/moves`, headers, payload:{sequence,cell}});
}

describe('server-authoritative daily attempt', () => {
  it('requires signed Telegram auth and puts only an opaque session in an HttpOnly cookie', async () => {
    expect((await server.app.inject({url:'/api/today'})).statusCode).toBe(401);
    const bad = await server.app.inject({method:'POST',url:'/api/session',headers:{origin},payload:{initData:signedInitData().replace('test_123','test_999')}});
    expect(bad.statusCode).toBe(401);
    const r = await server.app.inject({method:'POST',url:'/api/session',headers:{origin},payload:{initData:signedInitData(++uid)}});
    expect(r.statusCode).toBe(200);
    expect(r.headers['set-cookie']).toContain('HttpOnly');
    expect(r.headers['set-cookie']).toContain('SameSite=Lax');
    expect(JSON.stringify(r.json())).not.toContain(TEST_BOT_TOKEN);
  });
  it('returns the same attempt across re-login and parallel create requests', async () => {
    const h = await login();
    const a = await begin(h);
    await move(h,a.id,1,5);
    const responses = await Promise.all(Array.from({length:5},()=>server.app.inject({method:'POST',url:'/api/attempts',headers:h,payload:{puzzleId:a.puzzleId}})));
    for (const r of responses) { expect(r.statusCode).toBe(200);expect(r.json().id).toBe(a.id);expect(r.json().moves).toBe(1); }
    const restored = await server.app.inject({url:'/api/today',headers:h});
    expect(restored.json().attempt.moves).toBe(1);
    expect(restored.json().attempt.board).not.toBe(a.board);
    const signed=await server.app.inject({method:'POST',url:'/api/session',headers:{origin},payload:{initData:signedInitData(uid,now)}});
    const newCookie=`dpl_session=${signed.cookies[0].value}`;
    expect(newCookie).not.toBe(h.cookie);
    expect((await server.app.inject({url:'/api/today',headers:{cookie:newCookie}})).json().attempt.id).toBe(a.id);
  });
  it('isolates ownership, validates payloads, and rejects CSRF/cross-origin requests', async () => {
    const h = await login();const a=await begin(h);const other=await login();
    expect((await move(other,a.id,1,5)).statusCode).toBe(404);
    expect((await move({...h,'x-csrf-token':''},a.id,1,5)).statusCode).toBe(403);
    expect((await move({...h,origin:'https://evil.test'},a.id,1,5)).statusCode).toBe(403);
    expect((await server.app.inject({method:'POST',url:`/api/attempts/${a.id}/moves`,headers:h,payload:{sequence:1,cell:5,points:100,board:0}})).statusCode).toBe(400);
    for (const cell of [-1,16,1.5]) expect((await move(h,a.id,1,cell)).statusCode).toBe(400);
  });
  it('makes duplicate moves idempotent and rejects a conflicting sequence', async () => {
    const h=await login();const a=await begin(h);
    const both=await Promise.all([move(h,a.id,1,5),move(h,a.id,1,5)]);
    for(const r of both){expect(r.statusCode).toBe(200);expect(r.json().moves).toBe(1);}
    expect((await move(h,a.id,1,6)).statusCode).toBe(409);
    expect((await move(h,a.id,3,6)).statusCode).toBe(409);
    expect((await server.app.inject({url:'/api/today',headers:h})).json().attempt.moves).toBe(1);
  });
  it('calculates 90 points from five real moves and cannot restart a solved day', async () => {
    const h=await login();const a=await begin(h);
    expect(a.optimal).toBeNull();expect(a.points).toBeNull();
    let result=a;
    const optimal=solution(a.board);
    for (const [i,cell] of [0,0,...optimal].entries()) result=(await move(h,a.id,i+1,cell)).json();
    expect(result.status).toBe('solved');expect(result.board).toBe(0);expect(result.points).toBe(90);expect(result.optimal).toBe(optimal.length);
    expect((await begin(h)).id).toBe(a.id);
    expect((await move(h,a.id,6,1)).statusCode).toBe(409);
  });
  it('fails at the move limit and preserves the terminal result', async () => {
    const h=await login();const a=await begin(h);
    for(let i=1;i<=50;i++) await move(h,a.id,i,0);
    const r=await server.app.inject({url:'/api/today',headers:h});
    expect(r.json().attempt.status).toBe('failed');expect(r.json().attempt.moves).toBe(50);expect(r.json().attempt.points).toBe(0);
    expect((await begin(h)).id).toBe(a.id);
  });
  it('accepts a solved board on move fifty', async () => {
    const day=Array.from({length:60},(_,i)=>new Date(BASE_TIME+i*86400000).toISOString().slice(0,10)).find(day=>puzzleForDay(day).optimal===4)!;
    now=Date.parse(`${day}T09:00:00Z`);
    const h=await login();const a=await begin(h);
    for(let i=1;i<=46;i++) await move(h,a.id,i,1);
    let result=a;
    for(const [i,cell] of solution(a.board).entries()) result=(await move(h,a.id,47+i,cell)).json();
    expect(result.status).toBe('solved');expect(result.moves).toBe(50);expect(result.points).toBe(0);
  });
  it('rechecks the deadline after acquiring the attempt lock', async () => {
    now=Date.parse('2026-12-07T20:59:00Z');
    const h=await login();const a=await begin(h);
    let reads=0;
    clock=()=>++reads>=3?Date.parse('2026-12-07T21:10:00Z'):now;
    const r=await move(h,a.id,1,5);
    expect(r.statusCode).toBe(409);expect(r.json().attempt.status).toBe('expired');expect(r.json().attempt.moves).toBe(0);
  });
  it('keeps the previous day through midnight grace and expires it exactly at the boundary', async () => {
    now=Date.parse('2026-12-13T20:59:00Z');
    const h=await login();const old=await begin(h);
    expect(old.dayKey).toBe('2026-12-13');expect(old.weekKey).toBe('2026-12-07');
    now=Date.parse('2026-12-13T21:05:00Z');
    const carry=(await server.app.inject({url:'/api/today',headers:h})).json();
    expect(carry.dayKey).toBe('2026-12-14');expect(carry.attempt.id).toBe(old.id);
    expect((await move(h,old.id,1,0)).statusCode).toBe(200);
    now=Date.parse('2026-12-13T21:10:00Z');
    const expired=await move(h,old.id,2,0);
    expect(expired.statusCode).toBe(409);expect(expired.json().attempt.status).toBe('expired');
    const next=await begin(h);expect(next.id).not.toBe(old.id);expect(next.weekKey).toBe('2026-12-14');
  });
  it('expires the session independently of the Telegram signature', async () => {
    const h=await login();now+=25*60*60*1000;
    expect((await server.app.inject({url:'/api/today',headers:h})).statusCode).toBe(401);
  });
  it('resumes an old signed launch only with the matching unexpired session',async()=>{
    const h=await login();const id=uid;const raw=signedInitData(id,now);
    now+=2*60*60*1000;
    const request={method:'POST' as const,url:'/api/session',payload:{initData:raw}};
    expect((await server.app.inject({...request,headers:h})).statusCode).toBe(200);
    expect((await server.app.inject({...request,headers:{origin}})).statusCode).toBe(401);
    const other=await login();
    expect((await server.app.inject({...request,headers:other})).statusCode).toBe(401);
    expect((await server.app.inject({...request,headers:h,payload:{initData:raw.replace(`test_${id}`,'tampered')}})).statusCode).toBe(401);
  });
  it('does not expose local demo login unless explicitly enabled', async () => {
    expect((await server.app.inject({method:'POST',url:'/api/session/demo',headers:{origin},payload:{}})).statusCode).toBe(404);
  });
  it('refuses production demo auth and issues secure cookies in production mode', async () => {
    await expect(createGameServer({origin,production:true,demoEnabled:true})).rejects.toThrow('forbidden');
    const production=await createGameServer({origin,production:true,dataDir:'memory://',botToken:TEST_BOT_TOKEN,now:()=>BASE_TIME});
    try {
      const signed=await production.app.inject({method:'POST',url:'/api/session',headers:{origin},payload:{initData:signedInitData(8888)}});
      expect(signed.statusCode).toBe(200);expect(signed.headers['set-cookie']).toContain('Secure');
    } finally {await production.close();}
  });
});

it('restores a committed attempt and session after a database/server restart', async () => {
  const dir=await mkdtemp(join(tmpdir(),'dpl-durable-'));
  let local=await createGameServer({botToken:TEST_BOT_TOKEN,origin,dataDir:dir,now:()=>BASE_TIME});
  try {
    const signed=await local.app.inject({method:'POST',url:'/api/session',headers:{origin},payload:{initData:signedInitData(9999)}});
    expect(signed.statusCode).toBe(200);
    const h={origin,cookie:`dpl_session=${signed.cookies[0].value}`,'x-csrf-token':signed.json().csrfToken};
    const t=(await local.app.inject({url:'/api/today',headers:h})).json();
    const a=(await local.app.inject({method:'POST',url:'/api/attempts',headers:h,payload:{puzzleId:t.puzzleId}})).json();
    await local.app.inject({method:'POST',url:`/api/attempts/${a.id}/moves`,headers:h,payload:{sequence:1,cell:5}});
    await local.close();
    local=await createGameServer({botToken:TEST_BOT_TOKEN,origin,dataDir:dir,now:()=>BASE_TIME});
    const restored=(await local.app.inject({url:'/api/today',headers:h})).json();
    expect(restored.attempt.id).toBe(a.id);expect(restored.attempt.moves).toBe(1);
  } finally {await local.close();await rm(dir,{recursive:true,force:true});}
},30000);
