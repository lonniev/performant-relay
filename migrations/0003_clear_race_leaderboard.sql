-- The leaderboard now holds only races the MCP runs itself (performantrelay_run_race).
-- Earlier rows were measured from browsers, so they are cleared rather than kept or migrated.
DELETE FROM race_leaderboard;
-- Races are no longer rate-limited per npub, so the submitter counters go too.
DROP TABLE IF EXISTS race_submitters;
