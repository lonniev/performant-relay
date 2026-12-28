// Speedometer leaderboard: the best round trip per relay, top 5, last 30 days.
//
// Nothing here is history. Every write prunes to the current best five relays
// recorded in the last 30 days, and the daily cron prunes again, so the table
// never holds more than LEADERBOARD_SIZE rows for long.
//
// Every result comes from a race the MCP ran itself (performantrelay_run_race),
// submitted with the operator key for the patron npub that asked for it. This
// module still recomputes each p50 from the raw per-ping round trips, rejects
// implausible values, requires every attempted ping to have been delivered,
// and keeps one row per relay. Races are not rate-limited; pricing can do that if needed.
import { percentile } from './metrics';

export const LEADERBOARD_SIZE = 5;
export const LEADERBOARD_WINDOW_SECONDS = 30 * 86400;
/** The ping counts the Speedometer offers. */
export const PING_COUNTS: readonly number[] = [5, 10, 20];
/** A race gives up on a ping after 5 s, so no delivered ping can be slower. */
export const MAX_ROUND_TRIP_MS = 5000;
/** PerformantRelay plus at most five competitors, as performantrelay_run_race allows. */
export const MAX_RESULTS_PER_SUBMISSION = 6;
const MAX_URL_LENGTH = 200;

export const LEADERBOARD_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS race_leaderboard (
    relay_url TEXT PRIMARY KEY, p50_ms REAL NOT NULL, pings INTEGER NOT NULL,
    submitter_pubkey TEXT NOT NULL, recorded_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS race_latest (
    id INTEGER PRIMARY KEY CHECK (id = 1), snapshot_json TEXT NOT NULL, recorded_at INTEGER NOT NULL)`,
];

/** The largest race snapshot kept, as UTF-8 JSON. A full 6-relay, 20-ping race is about 11 KB. */
export const MAX_SNAPSHOT_BYTES = 64 * 1024;

/**
 * The optional race snapshot of leaderboard_submit: the finished race as the MCP
 * returned it (race_id, started_at, pings, leader, relays). Kept as given, bounded in size.
 */
export function checkSnapshot(raw: unknown): string | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'race snapshot must be an object' };
  const json = JSON.stringify(raw);
  if (new TextEncoder().encode(json).byteLength > MAX_SNAPSHOT_BYTES) {
    return { error: `race snapshot must be at most ${MAX_SNAPSHOT_BYTES} bytes of JSON` };
  }
  return json;
}

export async function saveLatestRace(db: D1Database, json: string, now: number): Promise<void> {
  await db.prepare(
    `INSERT INTO race_latest (id, snapshot_json, recorded_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET snapshot_json = excluded.snapshot_json, recorded_at = excluded.recorded_at`,
  ).bind(json, now).run();
}

/** The most recent stored race, or null when none is stored yet. */
export async function latestRace(db: D1Database): Promise<unknown> {
  const row = await db.prepare('SELECT snapshot_json FROM race_latest WHERE id = 1').first<{ snapshot_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.snapshot_json);
  } catch {
    return null;
  }
}

export interface LeaderboardEntry {
  rank: number;
  relay_url: string;
  p50_ms: number;
  pings: number;
  submitter_pubkey: string;
  recorded_at: number;
}

export interface CheckedResult {
  relay_url: string;
  p50_ms: number;
  pings: number;
}

/** wss:// only, lowercase host, no default port, credentials, query, fragment or trailing slash. */
export function normalizeRelayUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return null;
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'wss:' || !u.hostname || u.username || u.password || u.search || u.hash) return null;
  if (u.hostname.endsWith('.onion')) return null;
  const port = u.port && u.port !== '443' ? `:${u.port}` : '';
  const path = u.pathname.replace(/\/+$/, '');
  return `wss://${u.hostname.toLowerCase()}${port}${path}`;
}

const round1 = (ms: number) => Math.round(ms * 10) / 10;

/**
 * One relay's result: its URL, how many pings were attempted, and the round
 * trip of every delivered ping. Eligible only when all attempted pings came back.
 */
export function checkResult(raw: unknown): CheckedResult | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'each result must be an object' };
  const r = raw as { relay_url?: unknown; attempted?: unknown; deliver_ms?: unknown };
  const url = normalizeRelayUrl(r.relay_url);
  if (!url) return { error: 'relay_url must be a wss:// relay URL' };
  if (!Number.isInteger(r.attempted) || !PING_COUNTS.includes(r.attempted as number)) {
    return { error: `${url}: attempted must be one of ${PING_COUNTS.join(', ')}` };
  }
  if (!Array.isArray(r.deliver_ms)) return { error: `${url}: deliver_ms must list every delivered ping` };
  if (r.deliver_ms.length !== r.attempted) {
    return { error: `${url}: only results that delivered every attempted ping are eligible` };
  }
  const samples: number[] = [];
  for (const ms of r.deliver_ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0 || ms > MAX_ROUND_TRIP_MS) {
      return { error: `${url}: every round trip must be between 0 and ${MAX_ROUND_TRIP_MS} ms` };
    }
    samples.push(ms);
  }
  const p50 = percentile(samples, 50) as number;
  return { relay_url: url, p50_ms: round1(p50), pings: samples.length };
}

export function checkSubmission(results: unknown): CheckedResult[] | { error: string } {
  if (!Array.isArray(results) || results.length === 0 || results.length > MAX_RESULTS_PER_SUBMISSION) {
    return { error: `results must list 1 to ${MAX_RESULTS_PER_SUBMISSION} relay results` };
  }
  const checked: CheckedResult[] = [];
  for (const raw of results) {
    const c = checkResult(raw);
    if ('error' in c) return c;
    if (checked.some(x => x.relay_url === c.relay_url)) return { error: `${c.relay_url} appears twice in one race` };
    checked.push(c);
  }
  return checked;
}

/** Drop rows older than 30 days, then everything below the best five. */
function pruneStatements(db: D1Database, now: number): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM race_leaderboard WHERE recorded_at < ?').bind(now - LEADERBOARD_WINDOW_SECONDS),
    db.prepare(
      'DELETE FROM race_leaderboard WHERE relay_url NOT IN (SELECT relay_url FROM race_leaderboard ORDER BY p50_ms ASC, recorded_at ASC LIMIT ?)',
    ).bind(LEADERBOARD_SIZE),
  ];
}

export async function topLeaderboard(db: D1Database, now: number): Promise<LeaderboardEntry[]> {
  const { results } = await db.prepare(
    'SELECT relay_url, p50_ms, pings, submitter_pubkey, recorded_at FROM race_leaderboard WHERE recorded_at >= ? ORDER BY p50_ms ASC, recorded_at ASC LIMIT ?',
  ).bind(now - LEADERBOARD_WINDOW_SECONDS, LEADERBOARD_SIZE).all<Omit<LeaderboardEntry, 'rank'>>();
  return (results ?? []).map((row, i) => ({ rank: i + 1, ...row }));
}

export type SubmitOutcome =
  | { ok: true; board: LeaderboardEntry[]; ranked: Record<string, number | null> }
  | { ok: false; error: string };

export async function submitResults(db: D1Database, submitter: string, results: unknown, now: number): Promise<SubmitOutcome> {
  const checked = checkSubmission(results);
  if ('error' in checked) return { ok: false, error: checked.error };

  const cutoff = now - LEADERBOARD_WINDOW_SECONDS;
  await db.batch([
    // One row per relay: a new result replaces the relay's row only when it is faster, or the old one aged out.
    ...checked.map(c => db.prepare(
      `INSERT INTO race_leaderboard (relay_url, p50_ms, pings, submitter_pubkey, recorded_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(relay_url) DO UPDATE SET p50_ms = excluded.p50_ms, pings = excluded.pings,
         submitter_pubkey = excluded.submitter_pubkey, recorded_at = excluded.recorded_at
       WHERE excluded.p50_ms < race_leaderboard.p50_ms OR race_leaderboard.recorded_at < ?`,
    ).bind(c.relay_url, c.p50_ms, c.pings, submitter, now, cutoff)),
    ...pruneStatements(db, now),
  ]);

  const board = await topLeaderboard(db, now);
  const ranked: Record<string, number | null> = {};
  for (const c of checked) ranked[c.relay_url] = board.find(e => e.relay_url === c.relay_url && e.recorded_at === now && e.submitter_pubkey === submitter)?.rank ?? null;
  return { ok: true, board, ranked };
}

/** The daily cron: the same prune as every write. */
export async function pruneLeaderboard(db: D1Database, now: number): Promise<void> {
  await db.batch(pruneStatements(db, now));
}
