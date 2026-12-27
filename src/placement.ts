// Probe and pin: the eastern (enam) RelayDO must run in Newark (EWR). Cloudflare location hints are
// best-effort and an object never moves, so eastern candidates get versioned names (relay-enam-<n>),
// each reports the colo it runs in, and only a candidate that reports EWR becomes the live eastern
// object. The registry lives in D1 (relay_placement); the original relay-enam stays live until a
// candidate is adopted. A replaced object is drained, never dropped, so no outbox entry is lost.
import {
  EASTERN_CANDIDATE_PREFIX, EASTERN_TARGET_COLO, LEGACY_EASTERN_NAME, PLACEMENT_MAX_ATTEMPTS, PLACEMENT_SCHEMA, RELAY_REGIONS,
} from './config';
import { isMissingRelationError } from './store';

import type { Env } from './types';

export const INTERNAL_PLACEMENT_PATH = '/internal/placement';
export const INTERNAL_DRAIN_PATH = '/internal/drain';
export const INTERNAL_RETIRE_PATH = '/internal/retire';
export const INTERNAL_REHYDRATE_PATH = '/internal/rehydrate';

/** The trace endpoint reports the colo that served the request, which for a DO subrequest is its own. */
export const COLO_TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';

export type PlacementState = 'live' | 'candidate' | 'rejected' | 'draining' | 'retired';

export interface PlacementRow {
  name: string;
  version: number;
  state: PlacementState;
  colo: string | null;
  created_at: number;
  updated_at: number;
}

export interface DrainReport {
  drained: boolean;
  pending_usage: number;
  archive_pending: number;
  peer_pending: number;
  active_sockets: number;
}


export function candidateName(version: number): string {
  return `${EASTERN_CANDIDATE_PREFIX}${version}`;
}

/** `colo=EWR` from a /cdn-cgi/trace body, upper-cased; null when absent. */
export function parseTraceColo(body: string): string | null {
  const m = /^colo=([A-Za-z]{3})\s*$/m.exec(body);
  return m ? m[1].toUpperCase() : null;
}

/** Ask the trace endpoint from inside a Durable Object which colo answers it. */
export async function probeColo(fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher(COLO_TRACE_URL, { headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) return null;
    return parseTraceColo(await res.text());
  } catch (error) {
    console.error('colo probe failed:', error);
    return null;
  }
}

async function rows(db: D1Database): Promise<PlacementRow[]> {
  try {
    return await selectRows(db);
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    // Before migration 0003 nothing was adopted, so the east is still relay-enam. Create the registry.
    await db.batch(PLACEMENT_SCHEMA.map(sql => db.prepare(sql)));
    return [];
  }
}

async function selectRows(db: D1Database): Promise<PlacementRow[]> {
  return await (async () => {
    const r = await db.prepare('SELECT name, version, state, colo, created_at, updated_at FROM relay_placement ORDER BY version').all<PlacementRow>();
    return r.results ?? [];
  })();
}

/** The eastern object that serves traffic now: the adopted candidate, or relay-enam before any adoption. */
export async function liveEasternName(db: D1Database): Promise<string> {
  const live = (await rows(db)).find(r => r.state === 'live');
  return live?.name ?? LEGACY_EASTERN_NAME;
}

async function setState(db: D1Database, name: string, state: PlacementState, now: number, colo?: string | null): Promise<void> {
  await db.prepare('UPDATE relay_placement SET state = ?, colo = COALESCE(?, colo), updated_at = ? WHERE name = ?')
    .bind(state, colo ?? null, now, name).run();
}

function stubFor(env: Env, name: string): DurableObjectStub {
  return env.RELAY_DO.get(env.RELAY_DO.idFromName(name), { locationHint: RELAY_REGIONS.enam.locationHint });
}

async function callObject<T>(env: Env, name: string, path: string, method = 'GET'): Promise<T> {
  const res = await stubFor(env, name).fetch(`https://relay-do${path}`, { method, headers: { 'X-Relay-Region': 'enam' } });
  if (!res.ok) throw new Error(`${name} ${path} answered ${res.status}`);
  return await res.json<T>();
}

/**
 * Finish draining every replaced eastern object: flush its usage, archive and peer outbox, then
 * close its sockets so clients reconnect to the live object. An object that still has pending
 * work stays `draining` and is retried by the next probe or the daily cron.
 */
export async function finishDrains(env: Env, now = Math.floor(Date.now() / 1000)): Promise<Record<string, DrainReport | { error: string }>> {
  const db = env.RELAY_DATABASE;
  const out: Record<string, DrainReport | { error: string }> = {};
  for (const row of (await rows(db)).filter(r => r.state === 'draining')) {
    try {
      const report = await callObject<DrainReport>(env, row.name, INTERNAL_DRAIN_PATH, 'POST');
      out[row.name] = report;
      if (report.drained) {
        // Its archive is now in D1; let the live eastern object pick up anything it missed at the switch.
        await callObject(env, await liveEasternName(db), INTERNAL_REHYDRATE_PATH, 'POST').catch(error =>
          console.error('placement: rehydrating the live eastern object after a drain failed:', error));
        await setState(db, row.name, 'retired', now);
        console.log(`placement: drained and retired ${row.name}`);
      } else {
        console.log(`placement: ${row.name} still draining`, report);
      }
    } catch (error: any) {
      out[row.name] = { error: String(error?.message ?? error) };
      console.error(`placement: drain of ${row.name} failed; will retry:`, error);
    }
  }
  return out;
}

export interface ProbeAttempt { name: string; colo: string | null; adopted: boolean }

export interface ProbeResult {
  adopted: string | null;
  live: string;
  attempts: ProbeAttempt[];
  outcome: 'already_pinned' | 'adopted' | 'exhausted';
}

/**
 * Probe versioned eastern candidates until one reports EWR, at most PLACEMENT_MAX_ATTEMPTS new
 * candidates per run. A candidate elsewhere is rejected and retired (sockets closed, alarm
 * stopped, storage deleted). On adoption the previous live object becomes `draining`.
 */
export async function runProbe(env: Env, now = Math.floor(Date.now() / 1000)): Promise<ProbeResult> {
  const db = env.RELAY_DATABASE;
  await finishDrains(env, now);
  const all = await rows(db);
  const live = all.find(r => r.state === 'live');
  const liveName = live?.name ?? LEGACY_EASTERN_NAME;
  if (live && live.colo === EASTERN_TARGET_COLO) {
    return { adopted: live.name, live: live.name, attempts: [], outcome: 'already_pinned' };
  }

  const attempts: ProbeAttempt[] = [];
  // Candidates left undecided by an interrupted run are probed again before any new version.
  const queue = all.filter(r => r.state === 'candidate').map(r => r.version);
  let next = Math.max(0, ...all.map(r => r.version)) + 1;
  for (let i = 0; i < PLACEMENT_MAX_ATTEMPTS; i++) {
    const version = queue.length > 0 ? queue.shift()! : next++;
    const name = candidateName(version);
    await db.prepare(
      `INSERT INTO relay_placement (name, version, state, colo, created_at, updated_at) VALUES (?, ?, 'candidate', NULL, ?, ?)
       ON CONFLICT(name) DO NOTHING`,
    ).bind(name, version, now, now).run();
    let colo: string | null = null;
    try {
      colo = (await callObject<{ colo: string | null }>(env, name, INTERNAL_PLACEMENT_PATH)).colo;
    } catch (error) {
      console.error(`placement: probe of ${name} failed:`, error);
    }
    const adopted = colo === EASTERN_TARGET_COLO;
    attempts.push({ name, colo, adopted });
    console.log(`placement: candidate ${name} reports colo ${colo ?? 'unknown'}${adopted ? '; adopting' : '; rejected'}`);
    if (adopted) {
      // Flush and refresh before switching, so the new object holds every archived event.
      await callObject(env, liveName, `${INTERNAL_DRAIN_PATH}?prepare=1`, 'POST').catch(error =>
        console.error(`placement: pre-cutover flush of ${liveName} failed:`, error));
      try {
        await callObject(env, name, INTERNAL_REHYDRATE_PATH, 'POST');
      } catch (error) {
        // Leave it as a candidate: the next run probes it again rather than skipping a verified EWR object.
        console.error('placement: candidate reports EWR but could not re-import D1; left as candidate:', name, error);
        return { adopted: null, live: liveName, attempts, outcome: 'exhausted' };
      }
      await db.batch([
        db.prepare(
          `INSERT INTO relay_placement (name, version, state, colo, created_at, updated_at) VALUES (?, 0, 'draining', NULL, ?, ?)
           ON CONFLICT(name) DO UPDATE SET state = 'draining', updated_at = excluded.updated_at`,
        ).bind(liveName, now, now),
        db.prepare(`UPDATE relay_placement SET state = 'live', colo = ?, updated_at = ? WHERE name = ?`).bind(colo, now, name),
      ]);
      await finishDrains(env, now);
      return { adopted: name, live: name, attempts, outcome: 'adopted' };
    }
    try {
      await callObject(env, name, INTERNAL_RETIRE_PATH, 'POST');
    } catch (error) {
      console.error(`placement: retiring rejected candidate ${name} failed:`, error);
    }
    await setState(db, name, 'rejected', now, colo);
  }
  console.error(`placement: no candidate reported ${EASTERN_TARGET_COLO} in ${PLACEMENT_MAX_ATTEMPTS} attempts; ${liveName} stays live`);
  return { adopted: null, live: liveName, attempts, outcome: 'exhausted' };
}

export interface DriftReport {
  live: string;
  pinned: boolean;
  colo: string | null;
  target: string;
  drift: boolean;
  checked_at: number;
  draining: Record<string, DrainReport | { error: string }>;
  candidates: PlacementRow[];
}

/**
 * Re-probe the live eastern object. Drift means an adopted object no longer reports EWR; before any
 * adoption the report simply shows where relay-enam runs. Also retries unfinished drains.
 */
export async function checkPlacement(env: Env, now = Math.floor(Date.now() / 1000)): Promise<DriftReport> {
  const db = env.RELAY_DATABASE;
  const draining = await finishDrains(env, now);
  const all = await rows(db);
  const live = all.find(r => r.state === 'live');
  const liveName = live?.name ?? LEGACY_EASTERN_NAME;
  let colo: string | null = null;
  try {
    colo = (await callObject<{ colo: string | null }>(env, liveName, INTERNAL_PLACEMENT_PATH)).colo;
  } catch (error) {
    console.error(`placement: drift check of ${liveName} failed:`, error);
  }
  if (live && colo) await setState(db, liveName, 'live', now, colo);
  const pinned = live !== undefined;
  const drift = pinned && colo !== null && colo !== EASTERN_TARGET_COLO;
  if (drift) console.error(`placement: DRIFT ${liveName} reports ${colo}, expected ${EASTERN_TARGET_COLO}`);
  return {
    live: liveName, pinned, colo, target: EASTERN_TARGET_COLO, drift, checked_at: now, draining,
    candidates: all.filter(r => r.name !== liveName),
  };
}
