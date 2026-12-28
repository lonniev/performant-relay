import { describe, it, expect } from 'vitest';
import {
  checkResult, checkSubmission, LEADERBOARD_WINDOW_SECONDS, MAX_RESULTS_PER_SUBMISSION, normalizeRelayUrl, pruneLeaderboard, submitResults,
  topLeaderboard,
} from '../src/leaderboard';
import { handleManagement } from '../src/management';
import { ensureSchema } from '../src/store';
import { keypair, makeD1, nip98Header } from './helpers';

const NOW = 1_800_000_000;
const DAY = 86400;
const alice = keypair().pk;
const bob = keypair().pk;

/** A clean 5-ping result whose nearest-rank p50 is exactly `p50`. */
const clean = (relay_url: string, p50: number, attempted = 5) => ({
  relay_url,
  attempted,
  deliver_ms: Array.from({ length: attempted }, (_, i) => p50 + (i - Math.floor((attempted - 1) / 2))),
});

async function freshDb() {
  const db = makeD1();
  await ensureSchema(db);
  return db;
}

const rows = (db: any) => db.raw.prepare('SELECT relay_url, p50_ms FROM race_leaderboard ORDER BY p50_ms').all();

describe('relay URL normalization', () => {
  it('keeps only wss:// relays in one canonical form', () => {
    expect(normalizeRelayUrl('wss://Relay.Example.com/')).toBe('wss://relay.example.com');
    expect(normalizeRelayUrl('wss://relay.example.com:443/inbox/')).toBe('wss://relay.example.com/inbox');
    expect(normalizeRelayUrl('wss://relay.example.com:7777')).toBe('wss://relay.example.com:7777');
    for (const bad of ['ws://relay.example.com', 'https://relay.example.com', 'wss://user:pw@relay.example.com',
      'wss://relay.example.com/?x=1', 'wss://abc.onion', 'not a url', 42, `wss://${'a'.repeat(210)}.com`]) {
      expect(normalizeRelayUrl(bad)).toBeNull();
    }
  });
});

describe('plausibility', () => {
  it('recomputes p50 from the raw round trips instead of trusting a reported figure', () => {
    const r = checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [90, 60, 70, 300, 80], p50_ms: 1 });
    expect(r).toEqual({ relay_url: 'wss://a.example', p50_ms: 80, pings: 5 });
  });

  it('accepts only 5, 10 or 20 pings, all delivered', () => {
    expect(checkResult(clean('wss://a.example', 80, 10))).toMatchObject({ pings: 10 });
    expect(checkResult(clean('wss://a.example', 80, 20))).toMatchObject({ pings: 20 });
    expect(checkResult({ ...clean('wss://a.example', 80), attempted: 7 })).toEqual({ error: expect.stringContaining('attempted must be one of 5, 10, 20') });
    expect(checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [80, 81, 82, 83] }))
      .toEqual({ error: expect.stringContaining('delivered every attempted ping') });
  });

  it('rejects round trips that no race can produce, but keeps a nearby relay\'s few milliseconds', () => {
    expect(checkResult(clean('wss://a.example', 3))).toMatchObject({ p50_ms: 3 });
    expect(checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [80, 80, 80, 80, 5001] }))
      .toEqual({ error: expect.stringContaining('between 0 and 5000 ms') });
    expect(checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [80, 80, 80, 80, null] }))
      .toEqual({ error: expect.stringContaining('between 0 and 5000 ms') });
  });
});

describe('race size', () => {
  it('takes PerformantRelay plus up to five competitors in one race', () => {
    const race = (n: number) => Array.from({ length: n }, (_, i) => clean(`wss://r${i}.example`, 80 + i));
    expect(MAX_RESULTS_PER_SUBMISSION).toBe(6);
    expect(checkSubmission(race(6))).toHaveLength(6);
  });
});

describe('submitResults', () => {
  it('keeps one row per relay, replacing it only with a faster result', async () => {
    const db = await freshDb();
    await submitResults(db, alice, [clean('wss://a.example', 100)], NOW);
    await submitResults(db, bob, [clean('wss://a.example', 140)], NOW + 10);
    expect(rows(db)).toEqual([{ relay_url: 'wss://a.example', p50_ms: 100 }]);
    const out = await submitResults(db, bob, [clean('wss://a.example/', 70)], NOW + 20);
    expect(out).toMatchObject({ ok: true, ranked: { 'wss://a.example': 1 } });
    expect(rows(db)).toEqual([{ relay_url: 'wss://a.example', p50_ms: 70 }]);
    expect((await topLeaderboard(db, NOW + 20))[0]).toMatchObject({ rank: 1, submitter_pubkey: bob, pings: 5 });
  });

  it('prunes to the best five relays on every write', async () => {
    const db = await freshDb();
    await submitResults(db, alice, [60, 70, 80, 90].map((ms, i) => clean(`wss://r${i}.example`, ms)), NOW);
    const out = await submitResults(db, bob, [50, 100, 110].map((ms, i) => clean(`wss://s${i}.example`, ms)), NOW + 1);
    expect(rows(db).map((r: any) => r.p50_ms)).toEqual([50, 60, 70, 80, 90]);
    expect(out).toMatchObject({ ok: true, ranked: { 'wss://s0.example': 1, 'wss://s1.example': null, 'wss://s2.example': null } });
    if (!out.ok) throw new Error(out.error);
    expect(out.board.map(e => e.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('drops results older than 30 days, and lets a slower fresh result replace an expired row', async () => {
    const db = await freshDb();
    await submitResults(db, alice, [clean('wss://old.example', 40), clean('wss://keep.example', 90)], NOW);
    const later = NOW + LEADERBOARD_WINDOW_SECONDS - DAY;
    await submitResults(db, alice, [clean('wss://keep.example', 95)], later);
    expect(rows(db)).toEqual([{ relay_url: 'wss://old.example', p50_ms: 40 }, { relay_url: 'wss://keep.example', p50_ms: 90 }]);
    const after = NOW + LEADERBOARD_WINDOW_SECONDS + 1;
    await submitResults(db, bob, [clean('wss://keep.example', 120)], after);
    expect(rows(db)).toEqual([{ relay_url: 'wss://keep.example', p50_ms: 120 }]);
    expect(await topLeaderboard(db, after)).toHaveLength(1);
  });

  it('refuses an ineligible race outright, storing nothing', async () => {
    const db = await freshDb();
    const out = await submitResults(db, alice, [clean('wss://a.example', 80), { ...clean('wss://b.example', 80), attempted: 10 }], NOW);
    expect(out).toEqual({ ok: false, error: expect.stringContaining('wss://b.example') });
    expect(rows(db)).toEqual([]);
    expect(await submitResults(db, alice, [clean('wss://a.example', 80), clean('wss://a.example/', 90)], NOW))
      .toEqual({ ok: false, error: expect.stringContaining('appears twice') });
    expect(await submitResults(db, alice, [1, 2, 3, 4, 5, 6, 7].map(i => clean(`wss://r${i}.example`, 80)), NOW))
      .toEqual({ ok: false, error: expect.stringContaining('1 to 6') });
  });

  it('records every race an npub submits, however many', async () => {
    const db = await freshDb();
    for (let i = 0; i < 50; i++) {
      expect((await submitResults(db, alice, [clean('wss://a.example', 80)], NOW + i)).ok).toBe(true);
    }
  });
});

describe('pruneLeaderboard (daily cron)', () => {
  it('drops expired rows', async () => {
    const db = await freshDb();
    await submitResults(db, alice, [clean('wss://a.example', 80)], NOW);
    await submitResults(db, bob, [clean('wss://b.example', 90)], NOW + LEADERBOARD_WINDOW_SECONDS - 10);
    await pruneLeaderboard(db, NOW + LEADERBOARD_WINDOW_SECONDS + 1);
    expect(rows(db)).toEqual([{ relay_url: 'wss://b.example', p50_ms: 90 }]);
  });
});

describe('management methods', () => {
  const operator = keypair();
  const url = 'https://performant.tollbooth-dpyc.org/';
  async function call(db: any, method: string, params: unknown[]) {
    const body = JSON.stringify({ method, params });
    const res = await handleManagement(new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/nostr+json+rpc', Authorization: await nip98Header(operator.sk, url, 'POST', body) },
      body,
    }), { RELAY_DATABASE: db, OPERATOR_PUBKEY: operator.pk } as any, { relayMetrics: async () => ({}) });
    return res.json() as Promise<any>;
  }

  it('submits and reads the board through the operator-signed API', async () => {
    const db = await freshDb();
    expect((await call(db, 'supportedmethods', [])).result).toEqual(expect.arrayContaining(['leaderboard_submit', 'leaderboard_top']));
    expect((await call(db, 'leaderboard_top', [])).result).toEqual({ board: [], latest_race: null });
    const before = Math.floor(Date.now() / 1000);
    const out = await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)]]);
    expect(out.result.ranked).toEqual({ 'wss://a.example': 1 });
    expect((await call(db, 'leaderboard_top', [])).result.board).toEqual([
      { rank: 1, relay_url: 'wss://a.example', p50_ms: 80, pings: 5, submitter_pubkey: alice, recorded_at: expect.any(Number) },
    ]);
    expect((await call(db, 'leaderboard_top', [])).result.board[0].recorded_at).toBeGreaterThanOrEqual(before);
    expect((await call(db, 'leaderboard_submit', ['npub1nothex', []])).error).toContain('submitter_pubkey');
  });
});

describe('latest race snapshot', () => {
  const operator = keypair();
  const url = 'https://performant.tollbooth-dpyc.org/';
  async function call(db: any, method: string, params: unknown[]) {
    const body = JSON.stringify({ method, params });
    const res = await handleManagement(new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/nostr+json+rpc', Authorization: await nip98Header(operator.sk, url, 'POST', body) },
      body,
    }), { RELAY_DATABASE: db, OPERATOR_PUBKEY: operator.pk } as any, { relayMetrics: async () => ({}) });
    return { status: res.status, body: (await res.json()) as any };
  }
  const snapshot = (race_id: string, relays = ['wss://performant.tollbooth-dpyc.org', 'wss://a.example']) => ({
    race_id,
    started_at: '2026-12-28T17:00:00+00:00',
    pings: 5,
    leader: relays[0],
    relays: relays.map(u => ({ url: u, not_started: false, error: null, connect_ms: 12.3, read_ms: 8.1, warmup: null, pings: [] })),
  });
  const latestRows = (db: any) => db.raw.prepare('SELECT id, recorded_at FROM race_latest').all();

  it('answers latest_race null until a race with a snapshot is submitted', async () => {
    const db = await freshDb();
    expect((await call(db, 'leaderboard_top', [])).body.result.latest_race).toBeNull();
    // An older MCP submits without a snapshot: the board changes, the latest race does not.
    expect((await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)]])).body.result.ranked).toEqual({ 'wss://a.example': 1 });
    expect((await call(db, 'leaderboard_top', [])).body.result.latest_race).toBeNull();
  });

  it('stores the snapshot beside the results and returns it whole from leaderboard_top', async () => {
    const db = await freshDb();
    const race = snapshot('race-1');
    const out = await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], race]);
    expect(out.body.result.ranked).toEqual({ 'wss://a.example': 1 });
    const top = (await call(db, 'leaderboard_top', [])).body.result;
    expect(top.latest_race).toEqual(race);
    expect(top.board).toHaveLength(1);
    expect(latestRows(db)).toHaveLength(1);
  });

  it('keeps only the most recent race, replacing the previous snapshot', async () => {
    const db = await freshDb();
    await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], snapshot('race-1')]);
    await call(db, 'leaderboard_submit', [bob, [clean('wss://a.example', 90)], snapshot('race-2')]);
    expect((await call(db, 'leaderboard_top', [])).body.result.latest_race.race_id).toBe('race-2');
    expect(latestRows(db)).toHaveLength(1);
  });

  it('stores a race where no lane was eligible, leaving the leaderboard as it was', async () => {
    const db = await freshDb();
    await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], snapshot('race-1')]);
    const failed = { ...snapshot('race-2'), leader: null };
    const out = await call(db, 'leaderboard_submit', [bob, [], failed]);
    expect(out.body.result).toEqual({ board: [expect.objectContaining({ relay_url: 'wss://a.example', p50_ms: 80 })], ranked: {} });
    expect((await call(db, 'leaderboard_top', [])).body.result.latest_race).toEqual(failed);
    // Without a snapshot, empty results are refused exactly as before.
    expect((await call(db, 'leaderboard_submit', [bob, []])).body.error).toContain('1 to 6');
  });

  it('refuses a snapshot that is not an object or is larger than 64 KB, storing nothing', async () => {
    const db = await freshDb();
    for (const bad of ['text', 42, ['a'], true]) {
      expect((await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], bad])).body.error).toContain('must be an object');
    }
    const huge = { ...snapshot('race-huge'), pad: 'x'.repeat(64 * 1024) };
    expect((await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], huge])).body.error).toContain('at most 65536 bytes');
    expect(rows(db)).toEqual([]);
    expect(latestRows(db)).toEqual([]);
  });

  it('accepts a request carrying a large snapshot, which the old 16 KB body limit would have refused', async () => {
    const db = await freshDb();
    const big = { ...snapshot('race-big'), pad: 'x'.repeat(30 * 1024) };
    const out = await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], big]);
    expect(out.status).toBe(200);
    expect((await call(db, 'leaderboard_top', [])).body.result.latest_race.race_id).toBe('race-big');
  });

  it('does not replace the latest race when the results are refused', async () => {
    const db = await freshDb();
    await call(db, 'leaderboard_submit', [alice, [clean('wss://a.example', 80)], snapshot('race-1')]);
    const out = await call(db, 'leaderboard_submit', [bob, [{ ...clean('wss://b.example', 80), attempted: 7 }], snapshot('race-2')]);
    expect(out.body.error).toContain('attempted');
    expect((await call(db, 'leaderboard_top', [])).body.result.latest_race.race_id).toBe('race-1');
  });

  it('creates race_latest from migration 0004, which is safe to apply twice', async () => {
    const { readFileSync } = await import('node:fs');
    const db = makeD1();
    const sql = readFileSync(new URL('../migrations/0004_race_latest.sql', import.meta.url), 'utf8');
    db.raw.exec(sql);
    db.raw.exec(sql);
    await ensureSchema(db);
    expect(latestRows(db)).toEqual([]);
  });
});
