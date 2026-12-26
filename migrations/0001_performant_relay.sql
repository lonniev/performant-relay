-- PerformantRelay D1 schema (v1).
-- Stored protocol events (ephemeral kinds 20000-29999 are never written).
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  pubkey TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  kind INTEGER NOT NULL,
  tags TEXT NOT NULL,
  content TEXT NOT NULL,
  sig TEXT NOT NULL,
  expires_at INTEGER            -- NIP-40 expiration tag (unix seconds), NULL if none
);
CREATE INDEX IF NOT EXISTS idx_events_kind_created_at ON events(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_pubkey_kind ON events(pubkey, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_expires_at ON events(expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS tags (
  event_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  tag_value TEXT NOT NULL,
  PRIMARY KEY (event_id, tag_name, tag_value)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_tags_name_value ON tags(tag_name, tag_value, event_id);

-- Prepaid relay accounts, one per patron pubkey (hex).
CREATE TABLE IF NOT EXISTS relay_accounts (
  pubkey TEXT PRIMARY KEY,
  balance_msats INTEGER NOT NULL DEFAULT 0,
  cap_sats INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,           -- unix seconds, NULL = no expiry
  revoked INTEGER NOT NULL DEFAULT 0,
  events_billed INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- App / NWC signing keys that bill their patron's account.
CREATE TABLE IF NOT EXISTS registered_keys (
  pubkey TEXT PRIMARY KEY,
  patron_pubkey TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_registered_keys_patron ON registered_keys(patron_pubkey);

-- Idempotency ledger for credit_account grants.
CREATE TABLE IF NOT EXISTS credit_grants (
  grant_id TEXT PRIMARY KEY,
  patron_pubkey TEXT NOT NULL,
  amount_sats INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
