-- Speedometer leaderboard: the best browser-measured round trip per relay.
-- Never history: every write and the daily cron prune it to the best 5 relays of the last 30 days.
CREATE TABLE IF NOT EXISTS race_leaderboard (
  relay_url TEXT PRIMARY KEY,
  p50_ms REAL NOT NULL,
  pings INTEGER NOT NULL,
  submitter_pubkey TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);

-- Per-npub submission rate limit: one row per recent submitter, cleared by the daily cron.
CREATE TABLE IF NOT EXISTS race_submitters (
  pubkey TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  submissions INTEGER NOT NULL
);
