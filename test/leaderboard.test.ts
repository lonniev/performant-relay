import { describe, it, expect } from 'vitest';
import {
  checkResult, checkSubmission, LEADERBOARD_WINDOW_SECONDS, MAX_RESULTS_PER_SUBMISSION, normalizeRelayUrl, pruneLeaderboard, submitResults,
  SUBMISSIONS_PER_WINDOW, SUBMISSION_WINDOW_SECONDS, topLeaderboard,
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

  it('refuses an ineligible race outright, storing nothing and spending no rate limit', async () => {
    const db = await freshDb();
    const out = await submitResults(db, alice, [clean('wss://a.example', 80), { ...clean('wss://b.example', 80), attempted: 10 }], NOW);
    expect(out).toEqual({ ok: false, error: expect.stringContaining('wss://b.example') });
    expect(rows(db)).toEqual([]);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM race_submitters').get().n).toBe(0);
    expect(await submitResults(db, alice, [clean('wss://a.example', 80), clean('wss://a.example/', 90)], NOW))
      .toEqual({ ok: false, error: expect.stringContaining('appears twice') });
    expect(await submitResults(db, alice, [1, 2, 3, 4, 5, 6, 7].map(i => clean(`wss://r${i}.example`, 80)), NOW))
      .toEqual({ ok: false, error: expect.stringContaining('1 to 6') });
  });

  it('rate-limits each npub per hour, and the window resets', async () => {
    const db = await freshDb();
    for (let i = 0; i < SUBMISSIONS_PER_WINDOW; i++) {
      expect((await submitResults(db, alice, [clean('wss://a.example', 80)], NOW + i)).ok).toBe(true);
    }
    expect(await submitResults(db, alice, [clean('wss://a.example', 80)], NOW + 100))
      .toEqual({ ok: false, error: expect.stringContaining('rate limited') });
    expect((await submitResults(db, bob, [clean('wss://a.example', 80)], NOW + 100)).ok).toBe(true);
    expect((await submitResults(db, alice, [clean('wss://a.example', 80)], NOW + SUBMISSION_WINDOW_SECONDS)).ok).toBe(true);
  });
});

describe('pruneLeaderboard (daily cron)', () => {
  it('drops expired rows and spent rate-limit windows', async () => {
    const db = await freshDb();
    await submitResults(db, alice, [clean('wss://a.example', 80)], NOW);
    await submitResults(db, bob, [clean('wss://b.example', 90)], NOW + LEADERBOARD_WINDOW_SECONDS - 10);
    await pruneLeaderboard(db, NOW + LEADERBOARD_WINDOW_SECONDS + SUBMISSION_WINDOW_SECONDS);
    expect(rows(db)).toEqual([{ relay_url: 'wss://b.example', p50_ms: 90 }]);
    expect(db.raw.prepare('SELECT pubkey FROM race_submitters').all()).toEqual([]);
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
    expect((await call(db, 'leaderboard_top', [])).result).toEqual({ board: [] });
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
