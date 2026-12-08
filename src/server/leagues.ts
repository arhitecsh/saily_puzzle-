import { randomBytes, randomUUID } from 'node:crypto';
import type { Database, Sql } from './db.ts';
import { DailyError, ensurePuzzle, expireAllDueInTx } from './daily.ts';
import { dayKey, isValidWeekKey, weekKey, weekWindow } from './calendar.ts';
import {
  INVITE_TTL,
  MAX_LEAGUE_MEMBERS,
  MAX_LEAGUE_NAME_LENGTH,
  type CreatedInvite,
  type InviteComparison,
  type InviteContext,
  type InvitePlayerResult,
  type LeagueStandings,
  type LeagueSummary,
  type MyLeagueResponse,
  type StandingsRow,
  type UserAttribution,
} from '../shared/daily.ts';
import { buildInviteLinks } from '../shared/sharing.ts';
import type { TelegramBotClient } from './telegram-bot.ts';

type LeagueRow = Record<string, unknown> & {
  id: string;
  name: string;
  owner_id: string;
  active_invite_token: string | null;
  created_at: string | number;
};

type UserAttrRow = Record<string, unknown> & {
  id: string;
  first_name: string;
  referral_eligible: boolean;
  pending_invite_token: string | null;
  attributed_invite_token: string | null;
  attributed_inviter_id: string | null;
  attributed_at: string | number | null;
  referral_activated_at: string | number | null;
};

type InviteRow = Record<string, unknown> & {
  token: string;
  inviter_id: string;
  puzzle_id: string;
  day_key: string;
  league_id: string | null;
  created_at: string | number;
  expires_at: string | number;
  revoked_at: string | number | null;
};

export function validateLeagueName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new DailyError(400, 'INVALID_LEAGUE_NAME', 'Введи название лиги.');
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new DailyError(400, 'INVALID_LEAGUE_NAME', 'Название лиги содержит недопустимые символы.');
  }
  if ([...trimmed].length > MAX_LEAGUE_NAME_LENGTH) {
    throw new DailyError(400, 'INVALID_LEAGUE_NAME', `Название лиги — не длиннее ${MAX_LEAGUE_NAME_LENGTH} символов.`);
  }
  return trimmed;
}

function toIso(ms: string | number | null | undefined): string | null {
  if (ms === null || ms === undefined) return null;
  return new Date(Number(ms)).toISOString();
}

function mapAttribution(row: UserAttrRow): UserAttribution {
  return {
    pendingInviteToken: row.pending_invite_token,
    attributedInviteToken: row.attributed_invite_token,
    attributedInviterId: row.attributed_inviter_id,
    attributedAt: toIso(row.attributed_at),
    activatedAt: toIso(row.referral_activated_at),
  };
}

export function leagueService(
  db: Database,
  now: () => number,
  origin: string,
  botUsername?: string,
  botClient?: TelegramBotClient,
) {
  function links(token: string) {
    return buildInviteLinks({ origin, token, botUsername });
  }

  async function readAttribution(tx: Sql, userId: string): Promise<UserAttribution> {
    const res = await tx.query<UserAttrRow>(
      'SELECT id, first_name, referral_eligible, pending_invite_token, attributed_invite_token, attributed_inviter_id, attributed_at, referral_activated_at FROM users WHERE id=$1',
      [userId],
    );
    if (!res.rows[0]) throw new DailyError(401, 'UNAUTHORIZED', 'Войдите в игру заново.');
    return mapAttribution(res.rows[0]);
  }

  async function buildLeagueSummary(tx: Sql, league: LeagueRow, userId: string, time: number): Promise<LeagueSummary> {
    const countRes = await tx.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM league_memberships WHERE league_id=$1', [league.id]);
    let activeToken: string | null = null;
    if (league.active_invite_token) {
      const invRes = await tx.query<{ token: string }>(
        'SELECT token FROM invites WHERE token=$1 AND league_id=$2 AND revoked_at IS NULL AND expires_at>$3',
        [league.active_invite_token, league.id, time],
      );
      if (invRes.rows[0]) activeToken = invRes.rows[0].token;
    }
    return {
      id: league.id,
      name: league.name,
      ownerId: league.owner_id,
      isOwner: league.owner_id === userId,
      memberCount: Number(countRes.rows[0]?.cnt ?? 0),
      maxMembers: MAX_LEAGUE_MEMBERS,
      activeInviteToken: activeToken,
      activeInviteUrl: activeToken ? links(activeToken).url : null,
    };
  }

  async function buildStandingsInTx(tx: Sql, league: LeagueRow, userId: string, week: string, time: number): Promise<LeagueStandings> {
    if (!isValidWeekKey(week)) {
      throw new DailyError(400, 'INVALID_WEEK', 'Некорректный формат недели (нужен понедельник YYYY-MM-DD).');
    }
    await expireAllDueInTx(tx, time);
    const membership = await tx.query<{ user_id: string }>(
      'SELECT user_id FROM league_memberships WHERE league_id=$1 AND user_id=$2',
      [league.id, userId],
    );
    if (!membership.rows[0]) {
      throw new DailyError(403, 'NOT_LEAGUE_MEMBER', 'Нет доступа к таблице этой лиги.');
    }

    const res = await tx.query<{
      user_id: string;
      first_name: string;
      total_points: number;
      solved_days: number;
    }>(
      `SELECT
        m.user_id,
        u.first_name,
        COALESCE(SUM(r.points), 0)::int AS total_points,
        COUNT(CASE WHEN r.status = 'solved' THEN 1 END)::int AS solved_days
      FROM league_memberships m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN results r ON r.user_id = m.user_id AND r.week_key = $2
      WHERE m.league_id = $1
      GROUP BY m.user_id, u.first_name, m.joined_at
      ORDER BY total_points DESC, solved_days DESC, m.joined_at ASC, m.user_id ASC`,
      [league.id, week],
    );

    let prevPts: number | null = null;
    let prevSolved: number | null = null;
    let currentRank = 0;
    const rows: StandingsRow[] = res.rows.map((row, idx) => {
      const totalPoints = Number(row.total_points);
      const solvedDays = Number(row.solved_days);
      if (totalPoints !== prevPts || solvedDays !== prevSolved) {
        currentRank = idx + 1;
        prevPts = totalPoints;
        prevSolved = solvedDays;
      }
      return {
        rank: currentRank,
        userId: row.user_id,
        firstName: row.first_name,
        totalPoints,
        solvedDays,
        isMe: row.user_id === userId,
      };
    });

    const win = weekWindow(week);
    const isFinal = time >= win.finalizesAt;
    return {
      leagueId: league.id,
      leagueName: league.name,
      weekKey: week,
      weekStart: win.weekStart,
      weekEnd: win.weekEnd,
      finalizesAt: new Date(win.finalizesAt).toISOString(),
      isFinal,
      status: isFinal ? 'final' : 'preliminary',
      rows,
    };
  }

  async function buildMyLeagueInTx(tx: Sql, userId: string, time: number): Promise<MyLeagueResponse> {
    const attribution = await readAttribution(tx, userId);
    const memRes = await tx.query<LeagueRow>(
      'SELECT l.* FROM league_memberships m JOIN leagues l ON l.id = m.league_id WHERE m.user_id=$1',
      [userId],
    );
    const leagueRow = memRes.rows[0];
    if (!leagueRow) {
      return { league: null, standings: null, attribution };
    }
    const currentWeek = weekKey(dayKey(time));
    const [league, standings] = await Promise.all([
      buildLeagueSummary(tx, leagueRow, userId, time),
      buildStandingsInTx(tx, leagueRow, userId, currentWeek, time),
    ]);
    return { league, standings, attribution };
  }

  async function leaveMembershipInTx(tx: Sql, userId: string, league: LeagueRow, time: number) {
    await tx.query('DELETE FROM league_memberships WHERE user_id=$1 AND league_id=$2', [userId, league.id]);
    if (league.owner_id === userId) {
      const next = await tx.query<{ user_id: string }>(
        'SELECT user_id FROM league_memberships WHERE league_id=$1 ORDER BY joined_at ASC, user_id ASC LIMIT 1',
        [league.id],
      );
      if (next.rows[0]) {
        await tx.query('UPDATE leagues SET owner_id=$2 WHERE id=$1', [league.id, next.rows[0].user_id]);
      } else {
        await tx.query('UPDATE invites SET revoked_at=$2 WHERE league_id=$1 AND revoked_at IS NULL', [league.id, time]);
        await tx.query('UPDATE leagues SET active_invite_token=NULL WHERE id=$1', [league.id]);
      }
    }
  }

  async function readPlayerDayResult(tx: Sql, userId: string, day: string): Promise<InvitePlayerResult | null> {
    const res = await tx.query<{ status: 'solved' | 'failed' | 'expired'; move_count: number; points: number }>(
      'SELECT r.status, a.move_count, r.points FROM results r JOIN attempts a ON a.id = r.attempt_id WHERE r.user_id=$1 AND r.day_key=$2',
      [userId, day],
    );
    const row = res.rows[0];
    if (!row) return null;
    return { status: row.status, moves: Number(row.move_count), points: Number(row.points) };
  }

  function buildComparison(
    inviterName: string,
    inviterResult: InvitePlayerResult | null,
    myResult: InvitePlayerResult | null,
  ): InviteComparison | null {
    if (!inviterResult || !myResult) return null;
    const pointsDiff = myResult.points - inviterResult.points;
    if (inviterResult.status === 'solved' && myResult.status === 'solved') {
      const movesDiff = myResult.moves - inviterResult.moves;
      if (movesDiff < 0) {
        return {
          movesDiff,
          pointsDiff,
          outcome: 'better',
          summary: `${inviterName}: ${inviterResult.moves} ход. (${inviterResult.points} очк.). Ты решил на ${Math.abs(movesDiff)} ход. короче.`,
        };
      }
      if (movesDiff === 0) {
        return {
          movesDiff: 0,
          pointsDiff,
          outcome: 'equal',
          summary: `${inviterName}: ${inviterResult.moves} ход. (${inviterResult.points} очк.). Результат совпадает.`,
        };
      }
      return {
        movesDiff,
        pointsDiff,
        outcome: 'worse',
        summary: `${inviterName}: ${inviterResult.moves} ход. (${inviterResult.points} очк.). У тебя на ${movesDiff} ход. больше.`,
      };
    }
    return {
      movesDiff: null,
      pointsDiff,
      outcome: pointsDiff > 0 ? 'better' : pointsDiff < 0 ? 'worse' : 'equal',
      summary: `${inviterName}: ${inviterResult.points} очк., у тебя ${myResult.points} очк.`,
    };
  }

  return {
    getMyLeague(userId: string): Promise<MyLeagueResponse> {
      return db.transaction(tx => buildMyLeagueInTx(tx, userId, now()));
    },

    createLeague(userId: string, rawName: string): Promise<MyLeagueResponse> {
      const name = validateLeagueName(rawName);
      return db.transaction(async tx => {
        await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
        const time = now();
        const existing = await tx.query<{ league_id: string }>('SELECT league_id FROM league_memberships WHERE user_id=$1', [userId]);
        if (existing.rows[0]) {
          throw new DailyError(409, 'ALREADY_IN_LEAGUE', 'Сначала выйди из текущей лиги, чтобы создать новую.');
        }
        const id = randomUUID();
        await tx.query('INSERT INTO leagues(id, name, owner_id, created_at) VALUES($1, $2, $3, $4)', [id, name, userId, time]);
        await tx.query('INSERT INTO league_memberships(user_id, league_id, joined_at) VALUES($1, $2, $3)', [userId, id, time]);
        return buildMyLeagueInTx(tx, userId, time);
      });
    },

    renameLeague(userId: string, leagueId: string, rawName: string): Promise<MyLeagueResponse> {
      const name = validateLeagueName(rawName);
      return db.transaction(async tx => {
        const leagueRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [leagueId]);
        const league = leagueRes.rows[0];
        if (!league) throw new DailyError(404, 'LEAGUE_NOT_FOUND', 'Лига не найдена.');
        if (league.owner_id !== userId) throw new DailyError(403, 'FORBIDDEN', 'Переименовать лигу может только владелец.');
        await tx.query('UPDATE leagues SET name=$2 WHERE id=$1', [leagueId, name]);
        return buildMyLeagueInTx(tx, userId, now());
      });
    },

    leaveLeague(userId: string, leagueId: string): Promise<MyLeagueResponse> {
      return db.transaction(async tx => {
        await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
        const leagueRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [leagueId]);
        const league = leagueRes.rows[0];
        if (!league) throw new DailyError(404, 'LEAGUE_NOT_FOUND', 'Лига не найдена.');
        const member = await tx.query<{ user_id: string }>('SELECT user_id FROM league_memberships WHERE league_id=$1 AND user_id=$2', [leagueId, userId]);
        if (!member.rows[0]) throw new DailyError(404, 'NOT_IN_LEAGUE', 'Ты не состоишь в этой лиге.');
        const time = now();
        await leaveMembershipInTx(tx, userId, league, time);
        return buildMyLeagueInTx(tx, userId, time);
      });
    },

    getStandings(userId: string, leagueId: string, weekParam?: string): Promise<LeagueStandings> {
      return db.transaction(async tx => {
        const time = now();
        const targetWeek = weekParam && weekParam.trim() ? weekParam.trim() : weekKey(dayKey(time));
        if (!isValidWeekKey(targetWeek)) {
          throw new DailyError(400, 'INVALID_WEEK', 'Некорректный параметр недели.');
        }
        const leagueRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1', [leagueId]);
        const league = leagueRes.rows[0];
        if (!league) throw new DailyError(403, 'NOT_LEAGUE_MEMBER', 'Нет доступа к таблице этой лиги.');
        return buildStandingsInTx(tx, league, userId, targetWeek, time);
      });
    },

    async createInvite(userId: string, input: { leagueId?: string; puzzleId: string }): Promise<CreatedInvite> {
      const created = await db.transaction(async tx => {
        const time = now();
        const currentDay = dayKey(time);
        await ensurePuzzle(tx, currentDay);
        const puzzleRes = await tx.query<{ id: string; day_key: string }>(
          'SELECT id, day_key FROM puzzles WHERE id=$1 AND day_key<=$2',
          [input.puzzleId, currentDay],
        );
        const puzzle = puzzleRes.rows[0];
        if (!puzzle) throw new DailyError(404, 'PUZZLE_NOT_FOUND', 'Задача для приглашения не найдена.');

        let league: LeagueRow | null = null;
        if (input.leagueId) {
          const leagueRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [input.leagueId]);
          league = leagueRes.rows[0] ?? null;
          if (!league) throw new DailyError(404, 'LEAGUE_NOT_FOUND', 'Лига не найдена.');
          const member = await tx.query<{ user_id: string }>(
            'SELECT user_id FROM league_memberships WHERE league_id=$1 AND user_id=$2',
            [league.id, userId],
          );
          if (!member.rows[0]) throw new DailyError(403, 'NOT_LEAGUE_MEMBER', 'Создать приглашение в лигу может только её участник.');
        }

        const token = randomBytes(18).toString('base64url');
        const expiresAt = time + INVITE_TTL;
        await tx.query(
          'INSERT INTO invites(token, inviter_id, puzzle_id, day_key, league_id, created_at, expires_at) VALUES($1, $2, $3, $4, $5, $6, $7)',
          [token, userId, puzzle.id, puzzle.day_key, league?.id ?? null, time, expiresAt],
        );
        if (league && (league.owner_id === userId || !league.active_invite_token)) {
          await tx.query('UPDATE leagues SET active_invite_token=$2 WHERE id=$1', [league.id, token]);
        }

        const myResult = await readPlayerDayResult(tx, userId, puzzle.day_key);
        const inviteLinks = links(token);
        return {
          invite: {
            token,
            url: inviteLinks.url,
            startappUrl: inviteLinks.startappUrl,
            startappParam: inviteLinks.startappParam,
            telegramStartappUrl: inviteLinks.telegramStartappUrl,
            preparedInlineMessageId: null as string | null,
            expiresAt: new Date(expiresAt).toISOString(),
            leagueId: league?.id ?? null,
            puzzleId: puzzle.id,
            dayKey: puzzle.day_key,
          },
          leagueName: league?.name ?? null,
          myResult,
        };
      });

      if (botClient && userId.startsWith('telegram:')) {
        const tgId = Number(userId.slice('telegram:'.length));
        if (Number.isSafeInteger(tgId) && tgId > 0) {
          created.invite.preparedInlineMessageId = await botClient.prepareChallengeMessage({
            telegramUserId: tgId,
            token: created.invite.token,
            dayKey: created.invite.dayKey,
            leagueName: created.leagueName,
            moves: created.myResult?.status === 'solved' ? created.myResult.moves : null,
            points: created.myResult?.points ?? null,
          });
        }
      }

      return created.invite;
    },

    getInviteContext(userId: string, token: string): Promise<InviteContext> {
      return db.transaction(async tx => {
        const time = now();
        const currentDay = dayKey(time);
        await expireAllDueInTx(tx, time);

        const invRes = await tx.query<InviteRow>('SELECT * FROM invites WHERE token=$1', [token]);
        const invite = invRes.rows[0];
        if (!invite) throw new DailyError(404, 'INVITE_NOT_FOUND', 'Приглашение не найдено.');
        if (invite.revoked_at !== null) throw new DailyError(410, 'INVITE_REVOKED', 'Приглашение было отозвано.');
        if (Number(invite.expires_at) <= time) throw new DailyError(410, 'INVITE_EXPIRED', 'Срок действия приглашения истёк.');

        const callerRes = await tx.query<UserAttrRow>(
          'SELECT id, first_name, referral_eligible, pending_invite_token, attributed_invite_token, attributed_inviter_id, attributed_at, referral_activated_at FROM users WHERE id=$1 FOR UPDATE',
          [userId],
        );
        const caller = callerRes.rows[0];
        if (!caller) throw new DailyError(401, 'UNAUTHORIZED', 'Войдите в игру заново.');

        if (caller.referral_eligible && !caller.pending_invite_token && !caller.attributed_invite_token && invite.inviter_id !== userId) {
          const prior = await tx.query<{ id: string }>('SELECT id FROM attempts WHERE user_id=$1 LIMIT 1', [userId]);
          if (prior.rows.length === 0) {
            await tx.query('UPDATE users SET pending_invite_token=$2 WHERE id=$1', [userId, invite.token]);
          }
        }

        const inviterRes = await tx.query<{ id: string; first_name: string }>('SELECT id, first_name FROM users WHERE id=$1', [invite.inviter_id]);
        const inviter = inviterRes.rows[0] ?? { id: invite.inviter_id, first_name: 'Игрок' };

        const inviterResult = await readPlayerDayResult(tx, invite.inviter_id, invite.day_key);
        const myResultForInviteDay = await readPlayerDayResult(tx, userId, invite.day_key);
        const comparison = invite.inviter_id === userId ? null : buildComparison(inviter.first_name, inviterResult, myResultForInviteDay);

        let leagueInfo: InviteContext['league'] = null;
        if (invite.league_id) {
          const lRes = await tx.query<{ id: string; name: string }>('SELECT id, name FROM leagues WHERE id=$1', [invite.league_id]);
          const l = lRes.rows[0];
          if (l) {
            const cntRes = await tx.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM league_memberships WHERE league_id=$1', [l.id]);
            const memRes = await tx.query<{ user_id: string }>('SELECT user_id FROM league_memberships WHERE league_id=$1 AND user_id=$2', [l.id, userId]);
            const memberCount = Number(cntRes.rows[0]?.cnt ?? 0);
            const isMember = Boolean(memRes.rows[0]);
            const isFull = memberCount >= MAX_LEAGUE_MEMBERS;
            leagueInfo = {
              id: l.id,
              name: l.name,
              memberCount,
              maxMembers: MAX_LEAGUE_MEMBERS,
              isFull,
              isMember,
              canJoin: !isMember && !isFull,
            };
          }
        }

        return {
          token: invite.token,
          status: 'active',
          inviter: { id: inviter.id, firstName: inviter.first_name },
          isSelf: invite.inviter_id === userId,
          puzzleId: invite.puzzle_id,
          dayKey: invite.day_key,
          isToday: invite.day_key === currentDay,
          currentDayKey: currentDay,
          inviterResult,
          myResultForInviteDay,
          comparison,
          league: leagueInfo,
          expiresAt: new Date(Number(invite.expires_at)).toISOString(),
        };
      });
    },

    joinByInvite(userId: string, token: string): Promise<MyLeagueResponse> {
      return db.transaction(async tx => {
        const time = now();
        await tx.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);

        const currentMem = await tx.query<{ league_id: string }>('SELECT league_id FROM league_memberships WHERE user_id=$1', [userId]);
        const currentLeagueId = currentMem.rows[0]?.league_id ?? null;

        const invPreview = await tx.query<InviteRow>('SELECT * FROM invites WHERE token=$1', [token]);
        const preview = invPreview.rows[0];
        if (!preview) throw new DailyError(404, 'INVITE_NOT_FOUND', 'Приглашение не найдено.');
        if (!preview.league_id) throw new DailyError(400, 'INVITE_HAS_NO_LEAGUE', 'Это приглашение только на задачу, без лиги.');

        const targetLeagueId = preview.league_id;
        // Lock leagues in deterministic ID order to avoid deadlocks on simultaneous cross-league switches.
        const lockOrder = [...new Set([currentLeagueId, targetLeagueId].filter((id): id is string => Boolean(id)))].sort();
        const lockedLeagues = new Map<string, LeagueRow>();
        for (const lid of lockOrder) {
          const lRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [lid]);
          if (lRes.rows[0]) lockedLeagues.set(lid, lRes.rows[0]);
        }

        const invRes = await tx.query<InviteRow>('SELECT * FROM invites WHERE token=$1 FOR UPDATE', [token]);
        const invite = invRes.rows[0];
        if (!invite) throw new DailyError(404, 'INVITE_NOT_FOUND', 'Приглашение не найдено.');
        if (invite.revoked_at !== null) throw new DailyError(410, 'INVITE_REVOKED', 'Приглашение было отозвано.');
        if (Number(invite.expires_at) <= time) throw new DailyError(410, 'INVITE_EXPIRED', 'Срок действия приглашения истёк.');

        const targetLeague = lockedLeagues.get(targetLeagueId);
        if (!targetLeague) throw new DailyError(404, 'LEAGUE_NOT_FOUND', 'Лига не найдена.');

        if (currentLeagueId === targetLeagueId) {
          return buildMyLeagueInTx(tx, userId, time);
        }

        const countRes = await tx.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM league_memberships WHERE league_id=$1', [targetLeagueId]);
        if (Number(countRes.rows[0]?.cnt ?? 0) >= MAX_LEAGUE_MEMBERS) {
          throw new DailyError(409, 'LEAGUE_FULL', `В лиге уже максимум участников (${MAX_LEAGUE_MEMBERS}).`);
        }

        if (currentLeagueId) {
          const prevLeague = lockedLeagues.get(currentLeagueId);
          if (prevLeague) await leaveMembershipInTx(tx, userId, prevLeague, time);
        }

        await tx.query('INSERT INTO league_memberships(user_id, league_id, joined_at) VALUES($1, $2, $3)', [userId, targetLeagueId, time]);
        return buildMyLeagueInTx(tx, userId, time);
      });
    },

    revokeInvite(userId: string, token: string): Promise<{ ok: true }> {
      return db.transaction(async tx => {
        const time = now();
        const invRes = await tx.query<InviteRow>('SELECT * FROM invites WHERE token=$1 FOR UPDATE', [token]);
        const invite = invRes.rows[0];
        if (!invite) throw new DailyError(404, 'INVITE_NOT_FOUND', 'Приглашение не найдено.');

        let allowed = invite.inviter_id === userId;
        if (!allowed && invite.league_id) {
          const lRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [invite.league_id]);
          if (lRes.rows[0]?.owner_id === userId) allowed = true;
        }
        if (!allowed) throw new DailyError(403, 'FORBIDDEN', 'Отозвать приглашение может только создатель или владелец лиги.');

        if (invite.revoked_at === null) {
          await tx.query('UPDATE invites SET revoked_at=$2 WHERE token=$1', [token, time]);
        }
        if (invite.league_id) {
          await tx.query('UPDATE leagues SET active_invite_token=NULL WHERE id=$1 AND active_invite_token=$2', [invite.league_id, token]);
        }
        return { ok: true };
      });
    },

    revokeLeagueInvites(userId: string, leagueId: string, rotate = false): Promise<{ league: LeagueSummary; invite: CreatedInvite | null }> {
      return db.transaction(async tx => {
        const time = now();
        const lRes = await tx.query<LeagueRow>('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [leagueId]);
        const league = lRes.rows[0];
        if (!league) throw new DailyError(404, 'LEAGUE_NOT_FOUND', 'Лига не найдена.');
        if (league.owner_id !== userId) throw new DailyError(403, 'FORBIDDEN', 'Управлять приглашениями лиги может только владелец.');

        await tx.query('UPDATE invites SET revoked_at=$2 WHERE league_id=$1 AND revoked_at IS NULL', [leagueId, time]);
        await tx.query('UPDATE leagues SET active_invite_token=NULL WHERE id=$1', [leagueId]);
        league.active_invite_token = null;

        let nextInvite: CreatedInvite | null = null;
        if (rotate) {
          const currentDay = dayKey(time);
          const puzzle = await ensurePuzzle(tx, currentDay);
          const token = randomBytes(18).toString('base64url');
          const expiresAt = time + INVITE_TTL;
          await tx.query(
            'INSERT INTO invites(token, inviter_id, puzzle_id, day_key, league_id, created_at, expires_at) VALUES($1, $2, $3, $4, $5, $6, $7)',
            [token, userId, puzzle.id, puzzle.day, league.id, time, expiresAt],
          );
          await tx.query('UPDATE leagues SET active_invite_token=$2 WHERE id=$1', [league.id, token]);
          league.active_invite_token = token;
          const inviteLinks = links(token);
          nextInvite = {
            token,
            url: inviteLinks.url,
            startappUrl: inviteLinks.startappUrl,
            startappParam: inviteLinks.startappParam,
            telegramStartappUrl: inviteLinks.telegramStartappUrl,
            preparedInlineMessageId: null,
            expiresAt: new Date(expiresAt).toISOString(),
            leagueId: league.id,
            puzzleId: puzzle.id,
            dayKey: puzzle.day,
          };
        }

        const summary = await buildLeagueSummary(tx, league, userId, time);
        return { league: summary, invite: nextInvite };
      });
    },
  };
}
