export type DailyStatus = 'active' | 'solved' | 'failed' | 'expired';

export const MAX_LEAGUE_MEMBERS = 50;
export const MAX_LEAGUE_NAME_LENGTH = 24;
export const INVITE_TTL = 7 * 24 * 60 * 60 * 1000;

export interface DailyAttempt {
  id: string;
  puzzleId: string;
  dayKey: string;
  weekKey: string;
  title: string;
  board: number;
  moves: number;
  sequence: number;
  status: DailyStatus;
  points: number | null;
  optimal: number | null;
  closesAt: string;
  graceEndsAt: string;
}
export interface Today {
  dayKey: string;
  puzzleId: string;
  title: string;
  initialBoard: number;
  closesAt: string;
  graceEndsAt: string;
  serverTime: string;
  attempt: DailyAttempt | null;
}
export interface SignedIn {
  user: { id: string; firstName: string; provider: 'telegram' | 'demo' };
  csrfToken: string;
}

export interface LeagueSummary {
  id: string;
  name: string;
  ownerId: string;
  isOwner: boolean;
  memberCount: number;
  maxMembers: number;
  activeInviteToken: string | null;
  activeInviteUrl: string | null;
}

export interface StandingsRow {
  rank: number;
  userId: string;
  firstName: string;
  totalPoints: number;
  solvedDays: number;
  isMe: boolean;
}

export interface LeagueStandings {
  leagueId: string;
  leagueName: string;
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  finalizesAt: string;
  isFinal: boolean;
  status: 'preliminary' | 'final';
  rows: StandingsRow[];
}

export interface UserAttribution {
  pendingInviteToken: string | null;
  attributedInviteToken: string | null;
  attributedInviterId: string | null;
  attributedAt: string | null;
  activatedAt: string | null;
}

export interface MyLeagueResponse {
  league: LeagueSummary | null;
  standings: LeagueStandings | null;
  attribution: UserAttribution;
}

export interface CreatedInvite {
  token: string;
  url: string;
  startappUrl: string;
  startappParam: string;
  telegramStartappUrl: string | null;
  preparedInlineMessageId: string | null;
  expiresAt: string;
  leagueId: string | null;
  puzzleId: string;
  dayKey: string;
}

export interface InvitePlayerResult {
  status: 'solved' | 'failed' | 'expired';
  moves: number;
  points: number;
}

export interface InviteComparison {
  summary: string;
  movesDiff: number | null;
  pointsDiff: number;
  outcome: 'better' | 'equal' | 'worse';
}

export interface InviteContext {
  token: string;
  status: 'active';
  inviter: { id: string; firstName: string };
  isSelf: boolean;
  puzzleId: string;
  dayKey: string;
  isToday: boolean;
  currentDayKey: string;
  inviterResult: InvitePlayerResult | null;
  myResultForInviteDay: InvitePlayerResult | null;
  comparison: InviteComparison | null;
  league: {
    id: string;
    name: string;
    memberCount: number;
    maxMembers: number;
    isFull: boolean;
    isMember: boolean;
    canJoin: boolean;
  } | null;
  expiresAt: string;
}
