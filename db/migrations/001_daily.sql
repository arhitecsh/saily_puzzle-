CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('telegram','demo')),
  first_name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS puzzles (
  id TEXT PRIMARY KEY,
  day_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  initial_board INTEGER NOT NULL,
  optimal INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  puzzle_id TEXT NOT NULL REFERENCES puzzles(id),
  day_key TEXT NOT NULL,
  week_key TEXT NOT NULL,
  board INTEGER NOT NULL,
  move_count INTEGER NOT NULL DEFAULT 0 CHECK(move_count BETWEEN 0 AND 50),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','solved','failed','expired')),
  points INTEGER,
  closes_at BIGINT NOT NULL,
  grace_ends_at BIGINT NOT NULL,
  UNIQUE(user_id,day_key)
);
CREATE TABLE IF NOT EXISTS moves (
  attempt_id TEXT NOT NULL REFERENCES attempts(id),
  sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 50),
  cell INTEGER NOT NULL CHECK(cell BETWEEN 0 AND 15),
  PRIMARY KEY(attempt_id,sequence)
);
CREATE TABLE IF NOT EXISTS results (
  attempt_id TEXT PRIMARY KEY REFERENCES attempts(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  day_key TEXT NOT NULL,
  week_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('solved','failed','expired')),
  points INTEGER NOT NULL CHECK(points BETWEEN 0 AND 100),
  UNIQUE(user_id,day_key)
);
CREATE INDEX IF NOT EXISTS attempts_active ON attempts(user_id,status,grace_ends_at);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
