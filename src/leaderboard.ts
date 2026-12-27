// Speedometer leaderboard: the best official round trip per relay, top 5, last 30 days.
//
// Only official races are recorded. The MCP runs them itself, from one fixed
// vantage point (its host, e.g. "AWS us-east-1 (Virginia)"), and records them
// through the operator-signed management API with the npub that asked for the
// race and that vantage point. Browsers no longer submit results.
//
// Nothing here is history. Every write prunes to the current best five relays
// recorded in the last 30 days, and the daily cron prunes again, so the table
// never holds more than LEADERBOARD_SIZE official rows for long. A row without a
// vantage point is a browser result from before official races: it is never
// shown or ranked, an official result for its relay replaces it, and the 30-day
// prune removes it.
//
// Each result is still checked: p50 is recomputed from the raw per-ping round
// trips, every attempted ping must have been delivered, one row is kept per
// relay, and each requesting npub may record a bounded number of races an hour.
import { percentile } from './metrics';

export const LEADERBOARD_SIZE = 5;
export const LEADERBOARD_WINDOW_SECONDS = 30 * 86400;
/** The ping counts the Speedometer offers. */
export const PING_COUNTS: readonly number[] = [5, 10, 20];
/** A race gives up on a ping after 5 s, so no delivered ping can be slower. */
export const MAX_ROUND_TRIP_MS = 5000;
/** PerformantRelay plus three public competitors. */
export const MAX_RESULTS_PER_SUBMISSION = 4;
export const SUBMISSIONS_PER_WINDOW = 12;
export const SUBMISSION_WINDOW_SECONDS = 3600;
const MAX_URL_LENGTH = 200;
/** "AWS us-east-1 (Virginia)": a short, printable label for where the race ran. */
export const MAX_VANTAGE_LENGTH = 80;

export const LEADERBOARD_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS race_leaderboard (
    relay_url TEXT PRIMARY KEY, p50_ms REAL NOT NULL, pings INTEGER NOT NULL,
    submitter_pubkey TEXT NOT NULL, recorded_at INTEGER NOT NULL, vantage TEXT)`,
  `CREATE TABLE IF NOT EXISTS race_submitters (
    pubkey TEXT PRIMARY KEY, window_start INTEGER NOT NULL, submissions INTEGER NOT NULL)`,
];

export interface LeaderboardEntry {
  rank: number;
  relay_url: string;
  p50_ms: number;
  pings: number;
  /** The npub (hex) that asked for the official race. */
  submitter_pubkey: string;
  recorded_at: number;
  /** Where the race ran from, e.g. "AWS us-east-1 (Virginia)". */
  vantage: string;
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

/** The vantage point, trimmed: printable, non-empty and short. */
export function checkVantage(value: unknown): string | { error: string } {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v || v.length > MAX_VANTAGE_LENGTH || /[\u0000-\u001f\u007f]/.test(v)) {
    return { error: `vantage must be a printable label of 1 to ${MAX_VANTAGE_LENGTH} characters` };
  }
  return v;
}

/** Drop rows older than 30 days, then every official row below the best five. */
function pruneStatements(db: D1Database, now: number): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM race_leaderboard WHERE recorded_at < ?').bind(now - LEADERBOARD_WINDOW_SECONDS),
    db.prepare(
      `DELETE FROM race_leaderboard WHERE vantage IS NOT NULL AND relay_url NOT IN
         (SELECT relay_url FROM race_leaderboard WHERE vantage IS NOT NULL ORDER BY p50_ms ASC, recorded_at ASC LIMIT ?)`,
    ).bind(LEADERBOARD_SIZE),
  ];
}

export async function topLeaderboard(db: D1Database, now: number): Promise<LeaderboardEntry[]> {
  const { results } = await db.prepare(
    `SELECT relay_url, p50_ms, pings, submitter_pubkey, recorded_at, vantage FROM race_leaderboard
     WHERE vantage IS NOT NULL AND recorded_at >= ? ORDER BY p50_ms ASC, recorded_at ASC LIMIT ?`,
  ).bind(now - LEADERBOARD_WINDOW_SECONDS, LEADERBOARD_SIZE).all<Omit<LeaderboardEntry, 'rank'>>();
  return (results ?? []).map((row, i) => ({ rank: i + 1, ...row }));
}

export type RecordOutcome =
  | { ok: true; board: LeaderboardEntry[]; ranked: Record<string, number | null> }
  | { ok: false; error: string };

/**
 * Records one official race: `submitter` is the npub (hex) that asked for it,
 * `vantage` where it ran from. The caller is the operator, through NIP-86.
 */
export async function recordResults(
  db: D1Database, submitter: string, vantage: unknown, results: unknown, now: number,
): Promise<RecordOutcome> {
  const where = checkVantage(vantage);
  if (typeof where !== 'string') return { ok: false, error: where.error };
  const checked = checkSubmission(results);
  if ('error' in checked) return { ok: false, error: checked.error };

  const seen = await db.prepare('SELECT window_start, submissions FROM race_submitters WHERE pubkey = ?')
    .bind(submitter).first<{ window_start: number; submissions: number }>();
  const inWindow = seen !== null && seen.window_start > now - SUBMISSION_WINDOW_SECONDS;
  if (inWindow && seen!.submissions >= SUBMISSIONS_PER_WINDOW) {
    return { ok: false, error: `rate limited: at most ${SUBMISSIONS_PER_WINDOW} official races recorded per hour per npub` };
  }

  const cutoff = now - LEADERBOARD_WINDOW_SECONDS;
  await db.batch([
    inWindow
      ? db.prepare('UPDATE race_submitters SET submissions = submissions + 1 WHERE pubkey = ?').bind(submitter)
      : db.prepare(
          'INSERT INTO race_submitters (pubkey, window_start, submissions) VALUES (?, ?, 1) ON CONFLICT(pubkey) DO UPDATE SET window_start = excluded.window_start, submissions = 1',
        ).bind(submitter, now),
    // One row per relay: a new result replaces the relay's row only when it is faster, the old one
    // aged out, or the old one is a pre-official browser result.
    ...checked.map(c => db.prepare(
      `INSERT INTO race_leaderboard (relay_url, p50_ms, pings, submitter_pubkey, recorded_at, vantage) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(relay_url) DO UPDATE SET p50_ms = excluded.p50_ms, pings = excluded.pings,
         submitter_pubkey = excluded.submitter_pubkey, recorded_at = excluded.recorded_at, vantage = excluded.vantage
       WHERE excluded.p50_ms < race_leaderboard.p50_ms OR race_leaderboard.recorded_at < ? OR race_leaderboard.vantage IS NULL`,
    ).bind(c.relay_url, c.p50_ms, c.pings, submitter, now, where, cutoff)),
    ...pruneStatements(db, now),
  ]);

  const board = await topLeaderboard(db, now);
  const ranked: Record<string, number | null> = {};
  for (const c of checked) ranked[c.relay_url] = board.find(e => e.relay_url === c.relay_url && e.recorded_at === now && e.submitter_pubkey === submitter)?.rank ?? null;
  return { ok: true, board, ranked };
}

/** The daily cron: the same prune as every write, plus spent rate-limit windows. */
export async function pruneLeaderboard(db: D1Database, now: number): Promise<void> {
  await db.batch([
    ...pruneStatements(db, now),
    db.prepare('DELETE FROM race_submitters WHERE window_start <= ?').bind(now - SUBMISSION_WINDOW_SECONDS),
  ]);
}
