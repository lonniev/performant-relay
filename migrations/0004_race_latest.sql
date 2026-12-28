-- The most recent Speedometer race the MCP ran, kept whole so the console can
-- show it on load. One row only: every new race replaces the previous one.
CREATE TABLE IF NOT EXISTS race_latest (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  snapshot_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
