-- Probe-and-pin placement of the eastern (enam) RelayDO. One row per eastern object ever addressed:
-- the original relay-enam (version 0) and versioned candidates relay-enam-<n>.
-- state: live (serves enam), candidate (being probed), rejected (probed, not EWR, retired),
--        draining (was live, replaced; still flushing its outboxes), retired (drained).
CREATE TABLE IF NOT EXISTS relay_placement (
  name TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  state TEXT NOT NULL,
  colo TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_relay_placement_live ON relay_placement(state) WHERE state = 'live';
