-- Official races: the MCP runs every leaderboard race itself and records where it ran from.
-- A row with no vantage is a browser result from before official races: it is never shown or
-- ranked, an official result for its relay replaces it, and the 30-day prune removes it.
ALTER TABLE race_leaderboard ADD COLUMN vantage TEXT;
