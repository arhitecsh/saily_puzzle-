ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_eligible BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ALTER COLUMN referral_eligible SET DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_invite_token TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS attributed_invite_token TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS attributed_inviter_id TEXT REFERENCES users(id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS attributed_at BIGINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_activated_at BIGINT;

CREATE TABLE IF NOT EXISTS leagues (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 24),
  owner_id TEXT NOT NULL REFERENCES users(id),
  active_invite_token TEXT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS league_memberships (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  joined_at BIGINT NOT NULL,
  UNIQUE (league_id, user_id)
);

CREATE INDEX IF NOT EXISTS league_memberships_league ON league_memberships(league_id, joined_at, user_id);

CREATE TABLE IF NOT EXISTS invites (
  token TEXT PRIMARY KEY,
  inviter_id TEXT NOT NULL REFERENCES users(id),
  puzzle_id TEXT NOT NULL REFERENCES puzzles(id),
  day_key TEXT NOT NULL,
  league_id TEXT REFERENCES leagues(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked_at BIGINT
);

CREATE INDEX IF NOT EXISTS invites_league ON invites(league_id);
CREATE INDEX IF NOT EXISTS results_week_user ON results(week_key, user_id, status);
