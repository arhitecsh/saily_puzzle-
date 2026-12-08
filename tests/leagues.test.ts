import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGameServer } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { puzzleForDay } from '../src/server/calendar';
import { BASE_TIME, signedInitData, TEST_BOT_TOKEN } from './fixtures/telegram';
import { solution } from './fixtures/boards';
import type { CreatedInvite, DailyAttempt, InviteContext, LeagueStandings, MyLeagueResponse } from '../src/shared/daily';
import { PGlite } from '@electric-sql/pglite';
import { buildInviteLinks, shareInviteLink } from '../src/shared/sharing';

const origin = 'https://game.test';
let now = BASE_TIME;
let clock = () => now;
let uid = 5000;
let server: Awaited<ReturnType<typeof createGameServer>>;

beforeAll(async () => {
  server = await createGameServer({
    botToken: TEST_BOT_TOKEN,
    origin,
    dataDir: 'memory://',
    now: () => clock(),
  });
}, 30000);

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  now = BASE_TIME;
  clock = () => now;
});

async function loginClean(appServer = server) {
  const id = ++uid;
  const signed = await appServer.app.inject({
    method: 'POST',
    url: '/api/session',
    headers: { origin },
    payload: { initData: signedInitData(id, now) },
  });
  expect(signed.statusCode).toBe(200);
  const cookie = `dpl_session=${signed.cookies.find(c => c.name === 'dpl_session')!.value}`;
  return {
    userId: signed.json().user.id as string,
    headers: {
      origin,
      cookie,
      'x-csrf-token': signed.json().csrfToken as string,
    },
  };
}

async function startAttempt(appServer: typeof server, headers: Record<string, string>, inviteToken?: string): Promise<DailyAttempt> {
  const today = (await appServer.app.inject({ url: '/api/today', headers })).json();
  const payload: Record<string, unknown> = { puzzleId: today.puzzleId };
  if (inviteToken !== undefined) payload.inviteToken = inviteToken;
  const res = await appServer.app.inject({ method: 'POST', url: '/api/attempts', headers, payload });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function solveWithExtraMoves(
  appServer: typeof server,
  headers: Record<string, string>,
  extraPairs: number,
  inviteToken?: string,
): Promise<DailyAttempt> {
  let attempt = await startAttempt(appServer, headers, inviteToken);
  const moves: number[] = [];
  for (let i = 0; i < extraPairs; i++) moves.push(0, 0);
  moves.push(...solution(attempt.board));
  for (const [idx, cell] of moves.entries()) {
    const r = await appServer.app.inject({
      method: 'POST',
      url: `/api/attempts/${attempt.id}/moves`,
      headers,
      payload: { sequence: idx + 1, cell },
    });
    expect(r.statusCode).toBe(200);
    attempt = r.json();
  }
  return attempt;
}

describe('friends leagues, weekly standings & link invites', () => {
  it('validates league names, keeps membership explicit on invite open, supports rename/leave/switch without losing results', async () => {
    const a = await loginClean();
    const b = await loginClean();

    // Invalid names
    for (const badName of ['', '   ', 'а'.repeat(25), 'bad\nname']) {
      const bad = await server.app.inject({
        method: 'POST',
        url: '/api/leagues',
        headers: a.headers,
        payload: { name: badName },
      });
      expect(bad.statusCode).toBe(400);
    }

    // Solve day before joining/creating
    const aSolved = await solveWithExtraMoves(server, a.headers, 0);
    expect(aSolved.points).toBe(100);

    // Create league with exactly 24 Unicode characters
    const name24 = 'Лига_друзей_123456789012';
    expect([...name24].length).toBe(24);
    const createdRes = await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: a.headers,
      payload: { name: `  ${name24}  ` },
    });
    expect(createdRes.statusCode).toBe(200);
    const created: MyLeagueResponse = createdRes.json();
    expect(created.league?.name).toBe(name24);
    expect(created.league?.isOwner).toBe(true);
    expect(created.league?.memberCount).toBe(1);
    expect(created.standings?.rows[0]?.totalPoints).toBe(100);

    // Create invite link
    const invRes = await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: a.headers,
      payload: { leagueId: created.league!.id, puzzleId: aSolved.puzzleId },
    });
    expect(invRes.statusCode).toBe(200);
    const invite: CreatedInvite = invRes.json();
    expect(invite.token).toMatch(/^[\w-]+$/);
    expect(invite.url).toBe(`${origin}/?invite=${encodeURIComponent(invite.token)}`);
    expect(invite.telegramStartappUrl).toBeNull();

    // B opens invite link -> sees context, NOT auto-joined
    const ctxRes = await server.app.inject({ url: `/api/invites/${invite.token}`, headers: b.headers });
    expect(ctxRes.statusCode).toBe(200);
    const ctx: InviteContext = ctxRes.json();
    expect(ctx.league?.id).toBe(created.league!.id);
    expect(ctx.league?.isMember).toBe(false);
    expect(ctx.league?.canJoin).toBe(true);
    expect(ctx.inviterResult).toEqual({ status: 'solved', moves: aSolved.moves, points: 100 });

    const bBeforeJoin: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: b.headers })).json();
    expect(bBeforeJoin.league).toBeNull();

    // B solves before joining, then explicitly joins -> results preserved & included in standings
    const bSolved = await solveWithExtraMoves(server, b.headers, 1);
    expect(bSolved.points).toBe(90);

    const join1 = await server.app.inject({ method: 'POST', url: `/api/invites/${invite.token}/join`, headers: b.headers, payload: {} });
    expect(join1.statusCode).toBe(200);
    expect((join1.json() as MyLeagueResponse).league?.memberCount).toBe(2);

    // Repeat join is idempotent
    const join2 = await server.app.inject({ method: 'POST', url: `/api/invites/${invite.token}/join`, headers: b.headers, payload: {} });
    expect(join2.statusCode).toBe(200);
    expect((join2.json() as MyLeagueResponse).league?.memberCount).toBe(2);

    // Only owner can rename
    expect((await server.app.inject({
      method: 'POST',
      url: `/api/leagues/${created.league!.id}/rename`,
      headers: b.headers,
      payload: { name: 'Чужое имя' },
    })).statusCode).toBe(403);

    const renamed = await server.app.inject({
      method: 'POST',
      url: `/api/leagues/${created.league!.id}/rename`,
      headers: a.headers,
      payload: { name: 'Утренняя лига' },
    });
    expect(renamed.statusCode).toBe(200);
    expect((renamed.json() as MyLeagueResponse).league?.name).toBe('Утренняя лига');

    // Owner leaves -> ownership transfers to B, A's daily result remains intact
    const aLeave = await server.app.inject({
      method: 'POST',
      url: `/api/leagues/${created.league!.id}/leave`,
      headers: a.headers,
      payload: {},
    });
    expect(aLeave.statusCode).toBe(200);
    expect((aLeave.json() as MyLeagueResponse).league).toBeNull();
    const bAfterOwnerLeave: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: b.headers })).json();
    expect(bAfterOwnerLeave.league?.isOwner).toBe(true);
    expect(bAfterOwnerLeave.league?.memberCount).toBe(1);

    // A's daily result is still saved
    const aToday = (await server.app.inject({ url: '/api/today', headers: a.headers })).json();
    expect(aToday.attempt.status).toBe('solved');
    expect(aToday.attempt.points).toBe(100);

    // A creates a new league and B switches to it via invite
    const aNewLeague: MyLeagueResponse = (await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: a.headers,
      payload: { name: 'Вторая лига' },
    })).json();
    const inv2: CreatedInvite = (await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: a.headers,
      payload: { leagueId: aNewLeague.league!.id, puzzleId: aSolved.puzzleId },
    })).json();

    const bSwitch: MyLeagueResponse = (await server.app.inject({
      method: 'POST',
      url: `/api/invites/${inv2.token}/join`,
      headers: b.headers,
      payload: {},
    })).json();
    expect(bSwitch.league?.id).toBe(aNewLeague.league!.id);
    expect(bSwitch.standings?.rows.map(r => r.totalPoints)).toEqual([100, 90]);
  });

  it('enforces the 50-member limit including concurrent joins and preserves previous membership on failure', async () => {
    const capServer = await createGameServer({ botToken: TEST_BOT_TOKEN, origin, dataDir: 'memory://', now: () => clock() });
    try {
      const owner = await loginClean(capServer);
      const today = (await capServer.app.inject({ url: '/api/today', headers: owner.headers })).json();
      const league: MyLeagueResponse = (await capServer.app.inject({
        method: 'POST',
        url: '/api/leagues',
        headers: owner.headers,
        payload: { name: 'Полная лига' },
      })).json();
      const inv: CreatedInvite = (await capServer.app.inject({
        method: 'POST',
        url: '/api/invites',
        headers: owner.headers,
        payload: { leagueId: league.league!.id, puzzleId: today.puzzleId },
      })).json();

      // Add 48 more members -> 49 total
      for (let i = 0; i < 48; i++) {
        const m = await loginClean(capServer);
        const res = await capServer.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: m.headers, payload: {} });
        expect(res.statusCode).toBe(200);
      }

      // 50th and 51st players race for the last slot; 51st already belongs to another league
      const p50 = await loginClean(capServer);
      const p51 = await loginClean(capServer);
      const otherLeague: MyLeagueResponse = (await capServer.app.inject({
        method: 'POST',
        url: '/api/leagues',
        headers: p51.headers,
        payload: { name: 'Запасная лига' },
      })).json();

      const [r50, r51] = await Promise.all([
        capServer.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: p50.headers, payload: {} }),
        capServer.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: p51.headers, payload: {} }),
      ]);

      const statuses = [r50.statusCode, r51.statusCode].sort((x, y) => x - y);
      expect(statuses).toEqual([200, 409]);

      const loser = r50.statusCode === 409 ? p50 : p51;
      if (loser === p51) {
        const preserved: MyLeagueResponse = (await capServer.app.inject({ url: '/api/me/league', headers: p51.headers })).json();
        expect(preserved.league?.id).toBe(otherLeague.league!.id);
      }
      const ownerView: MyLeagueResponse = (await capServer.app.inject({ url: '/api/me/league', headers: owner.headers })).json();
      expect(ownerView.league?.memberCount).toBe(50);
    } finally {
      await capServer.close();
    }
  });

  it('computes weekly standings with tie-breakers, shared ranks, 0-pt solved days, and late joiners without doubling', async () => {
    const stServer = await createGameServer({ botToken: TEST_BOT_TOKEN, origin, dataDir: 'memory://', now: () => clock() });
    try {
      const evenDay = Array.from({ length: 7 }, (_, i) => new Date(BASE_TIME + i * 86400000).toISOString().slice(0, 10))
        .find(d => puzzleForDay(d).optimal === 4)!;
      now = Date.parse(`${evenDay}T09:00:00Z`);
      const p1 = await loginClean(stServer);
      const p2 = await loginClean(stServer);
      const p3 = await loginClean(stServer);
      const p4 = await loginClean(stServer);

      // Same week 2026-12-07: p1=100 (solved), p2=100 (solved), p3=0 (solved on move 50), p4=0 (failed 50 moves)
      await solveWithExtraMoves(stServer, p1.headers, 0);
      await solveWithExtraMoves(stServer, p2.headers, 0);

      const p3Attempt = await startAttempt(stServer, p3.headers);
      const p3Opt = solution(p3Attempt.board);
      const fillerCount = 50 - p3Opt.length;
      for (let i = 1; i <= fillerCount; i++) {
        await stServer.app.inject({ method: 'POST', url: `/api/attempts/${p3Attempt.id}/moves`, headers: p3.headers, payload: { sequence: i, cell: 1 } });
      }
      for (const [i, cell] of p3Opt.entries()) {
        const r = await stServer.app.inject({ method: 'POST', url: `/api/attempts/${p3Attempt.id}/moves`, headers: p3.headers, payload: { sequence: fillerCount + i + 1, cell } });
        if (i === p3Opt.length - 1) {
          expect(r.json().status).toBe('solved');
          expect(r.json().points).toBe(0);
        }
      }

      const p4Attempt = await startAttempt(stServer, p4.headers);
      for (let i = 1; i <= 50; i++) {
        await stServer.app.inject({ method: 'POST', url: `/api/attempts/${p4Attempt.id}/moves`, headers: p4.headers, payload: { sequence: i, cell: 0 } });
      }

      // Create league with p1, invite p2, p3, p4 (late joiners)
      const today = (await stServer.app.inject({ url: '/api/today', headers: p1.headers })).json();
      const l: MyLeagueResponse = (await stServer.app.inject({
        method: 'POST',
        url: '/api/leagues',
        headers: p1.headers,
        payload: { name: 'Таблица' },
      })).json();
      const inv: CreatedInvite = (await stServer.app.inject({
        method: 'POST',
        url: '/api/invites',
        headers: p1.headers,
        payload: { leagueId: l.league!.id, puzzleId: today.puzzleId },
      })).json();
      for (const p of [p2, p3, p4]) {
        expect((await stServer.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: p.headers, payload: {} })).statusCode).toBe(200);
      }

      const stRes = await stServer.app.inject({ url: `/api/leagues/${l.league!.id}/standings?week=2026-12-07`, headers: p1.headers });
      expect(stRes.statusCode).toBe(200);
      const st: LeagueStandings = stRes.json();
      expect(st.weekKey).toBe('2026-12-07');
      expect(st.weekStart).toBe('2026-12-07');
      expect(st.weekEnd).toBe('2026-12-13');
      expect(st.isFinal).toBe(false);
      expect(st.rows.map(r => ({ userId: r.userId, rank: r.rank, pts: r.totalPoints, solved: r.solvedDays }))).toEqual([
        { userId: p1.userId, rank: 1, pts: 100, solved: 1 },
        { userId: p2.userId, rank: 1, pts: 100, solved: 1 },
        { userId: p3.userId, rank: 3, pts: 0, solved: 1 },
        { userId: p4.userId, rank: 4, pts: 0, solved: 0 },
      ]);
      expect(st.rows.filter(r => r.isMe).map(r => r.userId)).toEqual([p1.userId]);
    } finally {
      await stServer.close();
    }
  });

  it('handles Sunday->Monday grace, finalizes absent overdue players before final standings, and keeps old weekKey', async () => {
    now = Date.parse('2026-12-13T20:58:00Z'); // Sunday 23:58 MSK
    const a = await loginClean();
    const b = await loginClean();
    const l: MyLeagueResponse = (await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: a.headers,
      payload: { name: 'Воскресная' },
    })).json();
    const today = (await server.app.inject({ url: '/api/today', headers: a.headers })).json();
    const inv: CreatedInvite = (await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: a.headers,
      payload: { leagueId: l.league!.id, puzzleId: today.puzzleId },
    })).json();
    await server.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: b.headers, payload: {} });

    // Both A and B start Sunday's puzzle at 23:58 MSK
    const aSun = await startAttempt(server, a.headers);
    await startAttempt(server, b.headers); // B becomes absent

    // Advance into grace: Monday 00:05 MSK (2026-12-13T21:05:00Z)
    now = Date.parse('2026-12-13T21:05:00Z');
    for (const [i, cell] of solution(aSun.board).entries()) {
      await server.app.inject({
        method: 'POST',
        url: `/api/attempts/${aSun.id}/moves`,
        headers: a.headers,
        payload: { sequence: i + 1, cell },
      });
    }

    const prelim: LeagueStandings = (await server.app.inject({
      url: `/api/leagues/${l.league!.id}/standings?week=2026-12-07`,
      headers: a.headers,
    })).json();
    expect(prelim.isFinal).toBe(false);
    expect(prelim.status).toBe('preliminary');
    expect(prelim.rows.find(r => r.userId === a.userId)?.totalPoints).toBe(100);
    expect(prelim.rows.find(r => r.userId === b.userId)?.totalPoints).toBe(0);

    // Advance past grace: Monday 00:10 MSK (2026-12-13T21:10:00Z) without calling expireDue manually
    now = Date.parse('2026-12-13T21:10:00Z');
    const finalSt: LeagueStandings = (await server.app.inject({
      url: `/api/leagues/${l.league!.id}/standings?week=2026-12-07`,
      headers: a.headers,
    })).json();
    expect(finalSt.isFinal).toBe(true);
    expect(finalSt.status).toBe('final');
    expect(finalSt.rows.find(r => r.userId === a.userId)).toMatchObject({ totalPoints: 100, solvedDays: 1 });
    expect(finalSt.rows.find(r => r.userId === b.userId)).toMatchObject({ totalPoints: 0, solvedDays: 0 });

    // Monday's new week starts cleanly at 0 for both
    const monSt: LeagueStandings = (await server.app.inject({
      url: `/api/leagues/${l.league!.id}/standings?week=2026-12-14`,
      headers: a.headers,
    })).json();
    expect(monSt.rows.every(r => r.totalPoints === 0 && r.solvedDays === 0)).toBe(true);
  });

  it('rejects invalid, expired, revoked invites, blocks unauthorized standings/management, and handles past-day challenges', async () => {
    const owner = await loginClean();
    const member = await loginClean();
    const outsider = await loginClean();

    const l: MyLeagueResponse = (await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: owner.headers,
      payload: { name: 'Закрытая' },
    })).json();
    const day1Solved = await solveWithExtraMoves(server, owner.headers, 0);
    const inv: CreatedInvite = (await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: owner.headers,
      payload: { leagueId: l.league!.id, puzzleId: day1Solved.puzzleId },
    })).json();

    // Unknown token & outsider access to standings
    expect((await server.app.inject({ url: '/api/invites/does-not-exist', headers: outsider.headers })).statusCode).toBe(404);
    expect((await server.app.inject({ url: `/api/leagues/${l.league!.id}/standings`, headers: outsider.headers })).statusCode).toBe(403);
    expect((await server.app.inject({ url: `/api/leagues/${l.league!.id}/standings?week=2026-12-08`, headers: owner.headers })).statusCode).toBe(400);

    // Next day: past-day challenge still shows day 1 context and allows joining league, without creating day 1 attempt for member
    now += 23 * 60 * 60 * 1000;
    const pastCtx: InviteContext = (await server.app.inject({ url: `/api/invites/${inv.token}`, headers: member.headers })).json();
    expect(pastCtx.isToday).toBe(false);
    expect(pastCtx.dayKey).toBe(day1Solved.dayKey);
    expect(pastCtx.inviterResult?.points).toBe(100);
    expect(pastCtx.league?.canJoin).toBe(true);
    expect((await server.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: member.headers, payload: {} })).statusCode).toBe(200);

    // Outsider cannot revoke owner's invite or league invites
    expect((await server.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/revoke`, headers: outsider.headers, payload: {} })).statusCode).toBe(403);
    expect((await server.app.inject({ method: 'POST', url: `/api/leagues/${l.league!.id}/invites/revoke`, headers: member.headers, payload: {} })).statusCode).toBe(403);

    // Revoked invite cannot be read or joined (including concurrent revoke/join)
    const [revokeRace, joinRace] = await Promise.all([
      server.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/revoke`, headers: owner.headers, payload: {} }),
      server.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: outsider.headers, payload: {} }),
    ]);
    expect(revokeRace.statusCode).toBe(200);
    expect([200, 410]).toContain(joinRace.statusCode);
    expect((await server.app.inject({ url: `/api/invites/${inv.token}`, headers: outsider.headers })).statusCode).toBe(410);
    expect((await server.app.inject({ method: 'POST', url: `/api/invites/${inv.token}/join`, headers: outsider.headers, payload: {} })).statusCode).toBe(410);

    // Rotate league invite and verify expired invite after 7 days
    const rotated = await server.app.inject({
      method: 'POST',
      url: `/api/leagues/${l.league!.id}/invites/revoke`,
      headers: owner.headers,
      payload: { rotate: true },
    });
    expect(rotated.statusCode).toBe(200);
    const inv2: CreatedInvite = rotated.json().invite;
    expect(inv2.token).toBeTruthy();

    now += 7 * 24 * 60 * 60 * 1000 + 1;
    const freshOutsider = await loginClean();
    expect((await server.app.inject({ url: `/api/invites/${inv2.token}`, headers: freshOutsider.headers })).statusCode).toBe(410);
    expect((await server.app.inject({ method: 'POST', url: `/api/invites/${inv2.token}/join`, headers: freshOutsider.headers, payload: {} })).statusCode).toBe(410);
  });

  it('records first-touch referral attribution for new users only and activates only upon first daily solve', async () => {
    const a1 = await loginClean();
    const a2 = await loginClean();
    const existing = await loginClean();
    const newbie = await loginClean();

    const today = (await server.app.inject({ url: '/api/today', headers: a1.headers })).json();
    const inv1: CreatedInvite = (await server.app.inject({ method: 'POST', url: '/api/invites', headers: a1.headers, payload: { puzzleId: today.puzzleId } })).json();
    const inv2: CreatedInvite = (await server.app.inject({ method: 'POST', url: '/api/invites', headers: a2.headers, payload: { puzzleId: today.puzzleId } })).json();

    // Self-invite does not set pending or attributed invite
    await server.app.inject({ url: `/api/invites/${inv1.token}`, headers: a1.headers });
    await solveWithExtraMoves(server, a1.headers, 0, inv1.token);
    const a1State: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: a1.headers })).json();
    expect(a1State.attribution.attributedInviteToken).toBeNull();
    expect(a1State.attribution.activatedAt).toBeNull();

    // Existing player plays first, then opens invite -> no attribution
    await startAttempt(server, existing.headers);
    await server.app.inject({ url: `/api/invites/${inv1.token}`, headers: existing.headers });
    const existingState: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: existing.headers })).json();
    expect(existingState.attribution.attributedInviteToken).toBeNull();

    // Newbie opens inv1 then inv2 -> inv1 sticks; activatedAt stays null until solved
    await server.app.inject({ url: `/api/invites/${inv1.token}`, headers: newbie.headers });
    await server.app.inject({ url: `/api/invites/${inv2.token}`, headers: newbie.headers });

    const beforePlay: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: newbie.headers })).json();
    expect(beforePlay.attribution.pendingInviteToken).toBe(inv1.token);
    expect(beforePlay.attribution.activatedAt).toBeNull();

    const newbieAttempt = await startAttempt(server, newbie.headers, inv2.token);
    const afterStart: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: newbie.headers })).json();
    expect(afterStart.attribution.attributedInviteToken).toBe(inv1.token);
    expect(afterStart.attribution.attributedInviterId).toBe(a1.userId);
    expect(afterStart.attribution.activatedAt).toBeNull();

    for (const [i, cell] of solution(newbieAttempt.board).entries()) {
      await server.app.inject({
        method: 'POST',
        url: `/api/attempts/${newbieAttempt.id}/moves`,
        headers: newbie.headers,
        payload: { sequence: i + 1, cell },
      });
    }
    const afterSolve: MyLeagueResponse = (await server.app.inject({ url: '/api/me/league', headers: newbie.headers })).json();
    expect(afterSolve.attribution.attributedInviteToken).toBe(inv1.token);
    expect(afterSolve.attribution.activatedAt).not.toBeNull();
  });

  it('rejects client score/userId tampering and enforces auth/CSRF/Origin on league and invite endpoints', async () => {
    const a = await loginClean();
    const today = (await server.app.inject({ url: '/api/today', headers: a.headers })).json();
    expect((await server.app.inject({ url: '/api/me/league' })).statusCode).toBe(401);
    expect((await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: { origin, cookie: a.headers.cookie },
      payload: { name: 'Без CSRF' },
    })).statusCode).toBe(403);
    expect((await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: { ...a.headers, origin: 'https://evil.test' },
      payload: { name: 'Чужой Origin' },
    })).statusCode).toBe(403);
    expect((await server.app.inject({
      method: 'POST',
      url: '/api/leagues',
      headers: a.headers,
      payload: { name: 'Чит', ownerId: 'someone-else', points: 999 },
    })).statusCode).toBe(400);
    expect((await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: a.headers,
      payload: { puzzleId: today.puzzleId, points: 100, userId: 'other' },
    })).statusCode).toBe(400);
  });

  it('migrates an existing v1 database without re-classifying existing users and restores leagues across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dpl-leagues-migrate-'));
    try {
      // Seed pre-migration DB using only 001_daily.sql
      const sql001 = await readFile(new URL('../db/migrations/001_daily.sql', import.meta.url), 'utf8');
      const legacy = await PGlite.create(dir);
      for (const stmt of sql001.split(';').filter(s => s.trim())) await legacy.query(stmt);
      const puzzle = puzzleForDay('2026-12-07');
      await legacy.query("INSERT INTO users(id, provider, first_name) VALUES('telegram:101', 'telegram', 'Старожил')");
      await legacy.query('INSERT INTO puzzles(id, day_key, title, initial_board, optimal) VALUES($1, $2, $3, $4, $5)', [puzzle.id, puzzle.day, puzzle.title, puzzle.board, puzzle.optimal]);
      await legacy.query("INSERT INTO attempts(id, user_id, puzzle_id, day_key, week_key, board, move_count, status, points, closes_at, grace_ends_at) VALUES('att-1', 'telegram:101', $1, '2026-12-07', '2026-12-07', 0, $2, 'solved', 100, 9999999999999, 9999999999999)", [puzzle.id, puzzle.optimal]);
      await legacy.query("INSERT INTO results(attempt_id, user_id, day_key, week_key, status, points) VALUES('att-1', 'telegram:101', '2026-12-07', '2026-12-07', 'solved', 100)");
      await legacy.close();

      // Boot current server (applies 002_leagues.sql)
      let srv = await createGameServer({ botToken: TEST_BOT_TOKEN, origin, dataDir: dir, now: () => BASE_TIME });
      try {
        const legacySession = await srv.app.inject({
          method: 'POST',
          url: '/api/session',
          headers: { origin },
          payload: { initData: signedInitData(101, BASE_TIME) },
        });
        expect(legacySession.statusCode).toBe(200);
        const hOld = {
          origin,
          cookie: `dpl_session=${legacySession.cookies[0].value}`,
          'x-csrf-token': legacySession.json().csrfToken as string,
        };

        const newcomer = await loginClean(srv);
        const inv: CreatedInvite = (await srv.app.inject({
          method: 'POST',
          url: '/api/invites',
          headers: newcomer.headers,
          payload: { puzzleId: puzzle.id },
        })).json();

        // Pre-migration user opens invite -> must NOT become pending/attributed
        await srv.app.inject({ url: `/api/invites/${inv.token}`, headers: hOld });
        const oldLeagueState: MyLeagueResponse = (await srv.app.inject({ url: '/api/me/league', headers: hOld })).json();
        expect(oldLeagueState.attribution.pendingInviteToken).toBeNull();

        // Pre-migration user creates a league, retains existing 100-pt result, survives restart
        const created: MyLeagueResponse = (await srv.app.inject({
          method: 'POST',
          url: '/api/leagues',
          headers: hOld,
          payload: { name: 'После миграции' },
        })).json();
        expect(created.standings?.rows[0]?.totalPoints).toBe(100);

        const leagueInv: CreatedInvite = (await srv.app.inject({
          method: 'POST',
          url: '/api/invites',
          headers: hOld,
          payload: { leagueId: created.league!.id, puzzleId: puzzle.id },
        })).json();

        await srv.close();
        srv = await createGameServer({ botToken: TEST_BOT_TOKEN, origin, dataDir: dir, now: () => BASE_TIME });

        const restored: MyLeagueResponse = (await srv.app.inject({ url: '/api/me/league', headers: hOld })).json();
        expect(restored.league?.id).toBe(created.league!.id);
        expect(restored.standings?.rows[0]?.totalPoints).toBe(100);
        expect((await srv.app.inject({ url: `/api/invites/${leagueInv.token}`, headers: newcomer.headers })).statusCode).toBe(200);
      } finally {
        await srv.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('builds local and optional Telegram startapp links and handles clipboard fallback safely', async () => {
    const localOnly = buildInviteLinks({ origin: 'http://127.0.0.1:5173/', token: 'tok_123' });
    expect(localOnly).toEqual({
      url: 'http://127.0.0.1:5173/?invite=tok_123',
      startappUrl: 'http://127.0.0.1:5173/?invite=tok_123',
      startappParam: 'tok_123',
      telegramStartappUrl: null,
    });

    const withBot = buildInviteLinks({ origin: 'https://game.test', token: 'tok_123', botUsername: '@dpl_bot' });
    expect(withBot.telegramStartappUrl).toBe('https://t.me/dpl_bot?startapp=tok_123');
    expect(withBot.startappUrl).toBe('https://t.me/dpl_bot?startapp=tok_123');

    const copied = await shareInviteLink(
      { url: localOnly.url, preparedInlineMessageId: null },
      undefined,
      { clipboard: { writeText: async () => undefined } },
    );
    expect(copied).toEqual({ mode: 'copied', url: localOnly.url });

    const manual = await shareInviteLink(
      { url: localOnly.url, preparedInlineMessageId: null },
      undefined,
      { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    );
    expect(manual).toEqual({ mode: 'manual', url: localOnly.url });
  });
});
