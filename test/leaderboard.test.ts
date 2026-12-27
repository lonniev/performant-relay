import { describe, it, expect } from 'vitest';
import {
  checkResult, LEADERBOARD_WINDOW_SECONDS, normalizeRelayUrl, pruneLeaderboard, recordResults,
  SUBMISSIONS_PER_WINDOW, SUBMISSION_WINDOW_SECONDS, topLeaderboard,
} from '../src/leaderboard';
import { handleManagement } from '../src/management';
import { ensureSchema } from '../src/store';
import { keypair, makeD1, nip98Header } from './helpers';

const NOW = 1_800_000_000;
const DAY = 86400;
const alice = keypair().pk;
const bob = keypair().pk;
/** The vantage point an official race is recorded with. */
const V = 'AWS us-east-1 (Virginia)';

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

  it('accepts the very short round trips a nearby vantage point measures, and rejects impossible ones', () => {
    expect(checkResult(clean('wss://near.example', 3))).toEqual({ relay_url: 'wss://near.example', p50_ms: 3, pings: 5 });
    expect(checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [80, 80, 0, 80, 80] }))
      .toEqual({ error: expect.stringContaining('between 0 and 5000 ms') });
    expect(checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [80, 80, 80, 80, 5001] }))
      .toEqual({ error: expect.stringContaining('between 0 and 5000 ms') });
    expect(checkResult({ relay_url: 'wss://a.example', attempted: 5, deliver_ms: [80, 80, 80, 80, null] }))
      .toEqual({ error: expect.stringContaining('between 0 and 5000 ms') });
  });
});

describe('recordResults', () => {
  it('keeps one row per relay, replacing it only with a faster result', async () => {
    const db = await freshDb();
    await recordResults(db, alice, V, [clean('wss://a.example', 100)], NOW);
    await recordResults(db, bob, V, [clean('wss://a.example', 140)], NOW + 10);
    expect(rows(db)).toEqual([{ relay_url: 'wss://a.example', p50_ms: 100 }]);
    const out = await recordResults(db, bob, V, [clean('wss://a.example/', 70)], NOW + 20);
    expect(out).toMatchObject({ ok: true, ranked: { 'wss://a.example': 1 } });
    expect(rows(db)).toEqual([{ relay_url: 'wss://a.example', p50_ms: 70 }]);
    expect((await topLeaderboard(db, NOW + 20))[0]).toMatchObject({ rank: 1, submitter_pubkey: bob, pings: 5, vantage: V });
  });

  it('records the vantage point, trimmed, and refuses a race without a usable one', async () => {
    const db = await freshDb();
    await recordResults(db, alice, '  Fly iad (Ashburn)  ', [clean('wss://a.example', 50)], NOW);
    expect((await topLeaderboard(db, NOW))[0]).toMatchObject({ relay_url: 'wss://a.example', vantage: 'Fly iad (Ashburn)' });
    for (const bad of [undefined, '', '   ', 42, 'x'.repeat(81), 'line\nbreak']) {
      expect(await recordResults(db, bob, bad, [clean('wss://b.example', 60)], NOW))
        .toEqual({ ok: false, error: expect.stringContaining('vantage must be') });
    }
    expect(rows(db)).toEqual([{ relay_url: 'wss://a.example', p50_ms: 50 }]);
  });

  it('never shows a pre-official browser row, lets an official result replace it, and ages it out', async () => {
    const db = await freshDb();
    const legacy = (url: string, p50: number, at: number) => db.raw.prepare(
      'INSERT INTO race_leaderboard (relay_url, p50_ms, pings, submitter_pubkey, recorded_at) VALUES (?, ?, 5, ?, ?)',
    ).run(url, p50, alice, at);
    for (let i = 0; i < 6; i++) legacy(`wss://legacy${i}.example`, 10 + i, NOW);
    legacy('wss://a.example', 20, NOW);
    expect(await topLeaderboard(db, NOW)).toEqual([]);
    const out = await recordResults(db, bob, V, [clean('wss://a.example', 90), clean('wss://b.example', 95)], NOW + 1);
    expect(out).toMatchObject({ ok: true, ranked: { 'wss://a.example': 1, 'wss://b.example': 2 } });
    expect((await topLeaderboard(db, NOW + 1)).map(e => [e.relay_url, e.p50_ms])).toEqual([['wss://a.example', 90], ['wss://b.example', 95]]);
    // The official top-5 prune leaves the legacy rows to the 30-day rule.
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM race_leaderboard WHERE vantage IS NULL').get().n).toBe(6);
    await pruneLeaderboard(db, NOW + LEADERBOARD_WINDOW_SECONDS + 1);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM race_leaderboard WHERE vantage IS NULL').get().n).toBe(0);
    expect(rows(db)).toEqual([{ relay_url: 'wss://a.example', p50_ms: 90 }, { relay_url: 'wss://b.example', p50_ms: 95 }]);
  });

  it('prunes to the best five relays on every write', async () => {
    const db = await freshDb();
    await recordResults(db, alice, V, [60, 70, 80, 90].map((ms, i) => clean(`wss://r${i}.example`, ms)), NOW);
    const out = await recordResults(db, bob, V, [50, 100, 110].map((ms, i) => clean(`wss://s${i}.example`, ms)), NOW + 1);
    expect(rows(db).map((r: any) => r.p50_ms)).toEqual([50, 60, 70, 80, 90]);
    expect(out).toMatchObject({ ok: true, ranked: { 'wss://s0.example': 1, 'wss://s1.example': null, 'wss://s2.example': null } });
    if (!out.ok) throw new Error(out.error);
    expect(out.board.map(e => e.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('drops results older than 30 days, and lets a slower fresh result replace an expired row', async () => {
    const db = await freshDb();
    await recordResults(db, alice, V, [clean('wss://old.example', 40), clean('wss://keep.example', 90)], NOW);
    const later = NOW + LEADERBOARD_WINDOW_SECONDS - DAY;
    await recordResults(db, alice, V, [clean('wss://keep.example', 95)], later);
    expect(rows(db)).toEqual([{ relay_url: 'wss://old.example', p50_ms: 40 }, { relay_url: 'wss://keep.example', p50_ms: 90 }]);
    const after = NOW + LEADERBOARD_WINDOW_SECONDS + 1;
    await recordResults(db, bob, V, [clean('wss://keep.example', 120)], after);
    expect(rows(db)).toEqual([{ relay_url: 'wss://keep.example', p50_ms: 120 }]);
    expect(await topLeaderboard(db, after)).toHaveLength(1);
  });

  it('refuses an ineligible race outright, storing nothing and spending no rate limit', async () => {
    const db = await freshDb();
    const out = await recordResults(db, alice, V, [clean('wss://a.example', 80), { ...clean('wss://b.example', 80), attempted: 10 }], NOW);
    expect(out).toEqual({ ok: false, error: expect.stringContaining('wss://b.example') });
    expect(rows(db)).toEqual([]);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM race_submitters').get().n).toBe(0);
    expect(await recordResults(db, alice, V, [clean('wss://a.example', 80), clean('wss://a.example/', 90)], NOW))
      .toEqual({ ok: false, error: expect.stringContaining('appears twice') });
    expect(await recordResults(db, alice, V, [1, 2, 3, 4, 5].map(i => clean(`wss://r${i}.example`, 80)), NOW))
      .toEqual({ ok: false, error: expect.stringContaining('1 to 4') });
  });

  it('rate-limits each npub per hour, and the window resets', async () => {
    const db = await freshDb();
    for (let i = 0; i < SUBMISSIONS_PER_WINDOW; i++) {
      expect((await recordResults(db, alice, V, [clean('wss://a.example', 80)], NOW + i)).ok).toBe(true);
    }
    expect(await recordResults(db, alice, V, [clean('wss://a.example', 80)], NOW + 100))
      .toEqual({ ok: false, error: expect.stringContaining('rate limited') });
    expect((await recordResults(db, bob, V, [clean('wss://a.example', 80)], NOW + 100)).ok).toBe(true);
    expect((await recordResults(db, alice, V, [clean('wss://a.example', 80)], NOW + SUBMISSION_WINDOW_SECONDS)).ok).toBe(true);
  });
});

describe('pruneLeaderboard (daily cron)', () => {
  it('drops expired rows and spent rate-limit windows', async () => {
    const db = await freshDb();
    await recordResults(db, alice, V, [clean('wss://a.example', 80)], NOW);
    await recordResults(db, bob, V, [clean('wss://b.example', 90)], NOW + LEADERBOARD_WINDOW_SECONDS - 10);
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

  it('records official races and reads the board through the operator-signed API', async () => {
    const db = await freshDb();
    const methods = (await call(db, 'supportedmethods', [])).result;
    expect(methods).toEqual(expect.arrayContaining(['leaderboard_record', 'leaderboard_top']));
    expect(methods).not.toContain('leaderboard_submit');
    expect((await call(db, 'leaderboard_top', [])).result).toEqual({ board: [] });
    const before = Math.floor(Date.now() / 1000);
    const out = await call(db, 'leaderboard_record', [alice, V, [clean('wss://a.example', 80)]]);
    expect(out.result.ranked).toEqual({ 'wss://a.example': 1 });
    expect((await call(db, 'leaderboard_top', [])).result.board).toEqual([
      { rank: 1, relay_url: 'wss://a.example', p50_ms: 80, pings: 5, submitter_pubkey: alice, recorded_at: expect.any(Number), vantage: V },
    ]);
    expect((await call(db, 'leaderboard_top', [])).result.board[0].recorded_at).toBeGreaterThanOrEqual(before);
    expect((await call(db, 'leaderboard_record', ['npub1nothex', V, []])).error).toContain('submitter_pubkey');
    expect((await call(db, 'leaderboard_record', [alice, '', [clean('wss://b.example', 80)]])).error).toContain('vantage must be');
    expect((await call(db, 'leaderboard_submit', [alice, [clean('wss://b.example', 80)]])).error).toContain('unsupported method');
  });
});
