import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayDO } from '../src/durable-object';
import worker, { RELAY_DO_LOCATION_HINT, RELAY_DO_NAME } from '../src/relay-worker';
import { ensureSchema } from '../src/store';
import { WS_ATTACHMENT_LIMIT_BYTES } from '../src/config';
import {
  connect, fakeCaches, fakeCtx, fakeState, keypair, makeD1, nip98Header, signEvent,
} from './helpers';

const patron = keypair();
const stranger = keypair();
const operator = keypair();

async function setup(vars: Record<string, string> = {}, opts: { schema?: boolean } = {}) {
  const db = makeD1();
  const state = fakeState();
  if (opts.schema !== false) await ensureSchema(db);
  const relay: any = new RelayDO(state, { RELAY_DATABASE: db, ...vars } as any);
  const client = connect(relay, state);
  return { db, state, relay, client };
}

async function credit(db: any, pk: string, sats: number) {
  const now = Math.floor(Date.now() / 1000);
  db.raw.prepare('INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?) ON CONFLICT(pubkey) DO UPDATE SET balance_msats = balance_msats + excluded.balance_msats')
    .run(pk, sats * 1000, sats, null, now);
}

const countD1 = (db: any, kind?: number) =>
  kind === undefined
    ? db.raw.prepare('SELECT COUNT(*) AS n FROM events').get().n
    : db.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE kind = ?').get(kind).n;

const countHot = (state: any, kind?: number) =>
  kind === undefined
    ? state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM events').get().n
    : state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE kind = ?').get(kind).n;

/** Hold D1 writes so tests can observe the hot path before the archive lands. */
function stallD1Writes(db: any) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const origBatch = db.batch.bind(db);
  db.batch = async (stmts: any[]) => { await held; return origBatch(stmts); };
  return { release };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('DO SQLite hot store', () => {
  it('creates events, event_tags, and the requested composite indexes once per DO lifetime', async () => {
    const { state } = await setup();
    const tables = state.storage.sql.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r: any) => r.name);
    expect(tables).toEqual(expect.arrayContaining(['events', 'event_tags', 'hot_meta', 'archive_outbox']));
    const indexes = state.storage.sql.raw.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index'").all();
    const sql = indexes.map((r: any) => r.sql).join('\n');
    expect(sql).toMatch(/kind,\s*created_at DESC/);
    expect(sql).toMatch(/pubkey,\s*kind,\s*created_at DESC/);
    expect(sql).toMatch(/tag_name,\s*tag_value,\s*event_id/);
    expect(sql).toMatch(/expires_at/);
  });

  it('writes EVENT into DO SQLite immediately and mirrors to D1 only after waitUntil flushes', async () => {
    const { db, state, client } = await setup();
    await credit(db, patron.pk, 1);
    const wrap = signEvent(keypair().sk, 1059, [['p', patron.pk]]);
    const stall = stallD1Writes(db);
    await client.sendNow(['EVENT', wrap]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(countHot(state, 1059)).toBe(1);
    expect(countD1(db, 1059)).toBe(0);
    stall.release();
    await state.flushWaitUntil();
    expect(countD1(db, 1059)).toBe(1);
  });

  it('serves REQ from DO SQLite with no D1 hop after hydration', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    const wrap = signEvent(keypair().sk, 1059, [['p', patron.pk]]);
    await client.send(['EVENT', wrap]);
    const afterWrite = db.calls();
    db.prepare = () => { throw new Error('D1 must not be queried on REQ'); };
    db.batch = () => { throw new Error('D1 must not be queried on REQ'); };
    await client.send(['REQ', 'mine', { kinds: [1059], '#p': [patron.pk] }]);
    const delivered = client.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === 'mine').map((m: any) => m[2].id);
    expect(delivered).toEqual([wrap.id]);
    expect(client.ws.sent.some((m: any) => m[0] === 'EOSE' && m[1] === 'mine')).toBe(true);
    expect(db.calls()).toBe(afterWrite);
  });

  it('hydrates non-expired D1 events on cold start so a fresh DO still answers REQ', async () => {
    const db = makeD1();
    await ensureSchema(db);
    const live = signEvent(keypair().sk, 1059, [['p', patron.pk]], 'live');
    const expired = signEvent(keypair().sk, 1059, [['p', patron.pk], ['expiration', '1']], 'old', 10);
    db.raw.prepare('INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(live.id, live.pubkey, live.created_at, live.kind, JSON.stringify(live.tags), live.content, live.sig, null);
    db.raw.prepare('INSERT INTO tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)').run(live.id, 'p', patron.pk);
    db.raw.prepare('INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(expired.id, expired.pubkey, expired.created_at, expired.kind, JSON.stringify(expired.tags), expired.content, expired.sig, 1);

    const state = fakeState();
    const relay: any = new RelayDO(state, { RELAY_DATABASE: db } as any);
    const client = connect(relay, state);
    await client.send(['REQ', 'mine', { kinds: [1059], '#p': [patron.pk] }]);
    const delivered = client.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === 'mine').map((m: any) => m[2].id);
    expect(delivered).toEqual([live.id]);
    expect(countHot(state)).toBe(1);
  });

  it('propagates kind-5 deletes to the hot store immediately and to D1 asynchronously', async () => {
    const { db, state, client } = await setup();
    await credit(db, patron.pk, 1);
    const wrap = signEvent(keypair().sk, 1059, [['p', patron.pk]]);
    await client.send(['EVENT', wrap]);
    expect(countD1(db, 1059)).toBe(1);

    const stall = stallD1Writes(db);
    await client.sendNow(['EVENT', signEvent(patron.sk, 5, [['e', wrap.id]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(countHot(state, 1059)).toBe(0);
    expect(countD1(db, 1059)).toBe(1);
    await client.sendNow(['REQ', 'mine', { kinds: [1059], '#p': [patron.pk] }]);
    expect(client.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === 'mine')).toHaveLength(0);
    stall.release();
    await state.flushWaitUntil();
    expect(countD1(db, 1059)).toBe(0);
    expect(countD1(db, 5)).toBe(1);
  });

  it('keeps only the newest replaceable 13194 in the hot store', async () => {
    const { db, state, client } = await setup();
    await credit(db, patron.pk, 1);
    const older = signEvent(patron.sk, 13194, [], 'old', Math.floor(Date.now() / 1000) - 10);
    const newer = signEvent(patron.sk, 13194, [], 'new');
    await client.send(['EVENT', older]);
    await client.send(['EVENT', newer]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(countHot(state, 13194)).toBe(1);
    await client.send(['REQ', 'info', { kinds: [13194], authors: [patron.pk] }]);
    const delivered = client.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === 'info').map((m: any) => m[2].id);
    expect(delivered).toEqual([newer.id]);
    await client.send(['EVENT', older]);
    expect(client.lastOk()).toEqual([false, 'duplicate: a newer or equal replaceable event already exists']);
  });
});

describe('immediate fan-out and OK without D1', () => {
  it('fans out to a live subscriber after the local write and before D1 archive completes', async () => {
    const { db, state, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    const sub = connect(relay, state, '203.0.113.9');
    await sub.send(['REQ', 'live', { kinds: [1059], '#p': [patron.pk] }]);

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const origBatch = db.batch.bind(db);
    db.batch = async (stmts: any[]) => { await held; return origBatch(stmts); };

    const wrap = signEvent(keypair().sk, 1059, [['p', patron.pk]]);
    const publishing = client.sendNow(['EVENT', wrap]);
    await publishing;
    expect(client.lastOk()?.[0]).toBe(true);
    const fanned = sub.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === 'live');
    expect(fanned).toHaveLength(1);
    expect(fanned[0][2].id).toBe(wrap.id);
    const eventAt = sub.ws.sent.findIndex((m: any) => m[0] === 'EVENT' && m[1] === 'live');
    const okAt = client.ws.sent.findIndex((m: any) => m[0] === 'OK' && m[1] === wrap.id);
    expect(eventAt).toBeGreaterThanOrEqual(0);
    expect(okAt).toBeGreaterThanOrEqual(0);
    expect(countD1(db, 1059)).toBe(0);
    release();
    await state.flushWaitUntil();
    expect(countD1(db, 1059)).toBe(1);
  });

  it('fans ephemeral events out immediately without writing SQLite or D1', async () => {
    const { db, state, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    const sub = connect(relay, state, '203.0.113.10');
    await sub.send(['REQ', 'live', { kinds: [23194], authors: [patron.pk] }]);
    const ev = signEvent(patron.sk, 23194, [['p', stranger.pk]]);
    await client.sendNow(['EVENT', ev]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(sub.ws.sent.some((m: any) => m[0] === 'EVENT' && m[2].id === ev.id)).toBe(true);
    expect(countHot(state)).toBe(0);
    expect(countD1(db)).toBe(0);
  });
});

describe('subscription persistence', () => {
  it('keeps a compact REQ subscription in the WebSocket attachment and skips DO storage writes', async () => {
    const { db, state, client } = await setup();
    await credit(db, patron.pk, 1);
    state.puts.length = 0;
    await client.send(['REQ', 's1', { kinds: [1059], '#p': [patron.pk] }]);
    expect(state.puts.filter((k: string) => k.startsWith('subs:'))).toEqual([]);
    const attachment = client.ws.deserializeAttachment();
    expect(attachment.subscriptions.s1).toEqual([{ kinds: [1059], '#p': [patron.pk], limit: 500 }]);
    state.puts.length = 0;
    await client.send(['REQ', 's1', { kinds: [1059], '#p': [patron.pk] }]);
    expect(state.puts.filter((k: string) => k.startsWith('subs:'))).toEqual([]);
  });

  it('falls back to DO storage when the subscription set exceeds the attachment limit', async () => {
    const { db, state, client } = await setup();
    await credit(db, patron.pk, 1);
    const huge = Array.from({ length: 400 }, (_, i) => i.toString(16).padStart(64, '0'));
    expect(JSON.stringify(huge).length).toBeGreaterThan(WS_ATTACHMENT_LIMIT_BYTES);
    state.puts.length = 0;
    await client.send(['REQ', 'big', { kinds: [1059], '#p': huge }]);
    expect(state.puts.some((k: string) => k.startsWith('subs:'))).toBe(true);
    expect(client.ws.deserializeAttachment().subsInStorage).toBe(true);
  });

  it('restores subscriptions from the attachment after hibernation wake and still fans out', async () => {
    const { db, state, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    const sub = connect(relay, state, '203.0.113.11');
    await sub.send(['REQ', 'live', { kinds: [23194], authors: [patron.pk] }]);
    const revived: any = new RelayDO(state, { RELAY_DATABASE: db } as any);
    const revivedClient = { ws: client.ws, send: (msg: any) => revived.webSocketMessage(client.ws, JSON.stringify(msg)), lastOk: () => client.ws.sent.filter((m: any) => m[0] === 'OK').map((m: any) => [m[2], m[3]]).at(-1) };
    const ev = signEvent(patron.sk, 23194, [['p', stranger.pk]], 'wake');
    await revivedClient.send(['EVENT', ev]);
    expect(sub.ws.sent.some((m: any) => m[0] === 'EVENT' && m[2].id === ev.id)).toBe(true);
  });
});

describe('admission negative caching and schema hot path', () => {
  it('does not re-query D1 for a repeated unfunded pubkey within the admission TTL', async () => {
    const { db, client } = await setup();
    await client.send(['EVENT', signEvent(stranger.sk, 23194, [['p', patron.pk]])]);
    expect(client.lastOk()?.[0]).toBe(false);
    const afterFirst = db.calls();
    await client.send(['EVENT', signEvent(stranger.sk, 23194, [['p', patron.pk]], 'again')]);
    expect(client.lastOk()?.[0]).toBe(false);
    expect(db.calls()).toBe(afterFirst);
  });

  it('keeps unknown-key cache entries across a metering flush invalidate', async () => {
    const { db, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    await client.send(['EVENT', signEvent(stranger.sk, 23194, [['p', patron.pk]])]);
    await client.send(['EVENT', signEvent(patron.sk, 7000, [['p', stranger.pk]])]);
    await relay.alarm();
    const afterFlush = db.calls();
    await client.send(['EVENT', signEvent(stranger.sk, 23194, [['p', patron.pk]], 'still-unknown')]);
    expect(client.lastOk()?.[0]).toBe(false);
    expect(db.calls()).toBe(afterFlush);
  });

  it('does not run CREATE TABLE batches on EVENT or REQ when migrations are already applied', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    const creates: string[] = [];
    const origPrepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      if (/CREATE TABLE/i.test(sql)) creates.push(sql);
      return origPrepare(sql);
    };
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]])]);
    await client.send(['REQ', 'mine', { kinds: [1059], '#p': [patron.pk] }]);
    expect(creates).toEqual([]);
  });

  it('creates the D1 schema lazily when the first admission lookup finds a missing table', async () => {
    const { db, client } = await setup({}, { schema: false });
    db.raw.exec(`CREATE TABLE relay_accounts (
      pubkey TEXT PRIMARY KEY, balance_msats INTEGER NOT NULL DEFAULT 0, cap_sats INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, events_billed INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL)`);
    db.raw.exec(`CREATE TABLE registered_keys (pubkey TEXT PRIMARY KEY, patron_pubkey TEXT NOT NULL, created_at INTEGER NOT NULL)`);
    await credit(db, patron.pk, 1);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);
  });
});

describe('retention pruning on the hot store', () => {
  it('prunes expired and aged events from DO SQLite on alarm and mirrors the prune to D1', async () => {
    const db = makeD1();
    await ensureSchema(db);
    const now = Math.floor(Date.now() / 1000);
    const day = 86400;
    const insert = (id: string, kind: number, created: number, exp: number | null = null) => {
      db.raw.prepare('INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, 'a'.repeat(64), created, kind, '[]', '', 's', exp);
      db.raw.prepare('INSERT INTO tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)').run(id, 'p', 'b'.repeat(64));
    };
    insert('wrap-old', 1059, now - 8 * day);
    insert('wrap-new', 1059, now - 6 * day);
    insert('dvm-old', 6500, now - 2 * day);
    insert('nip40', 1059, now - 60, now - 1);

    const state = fakeState();
    const relay: any = new RelayDO(state, { RELAY_DATABASE: db } as any);
    const client = connect(relay, state);
    await client.send(['REQ', 'warm', { kinds: [1059], '#p': ['b'.repeat(64)] }]);
    expect(countHot(state)).toBe(3);
    await relay.alarm();
    const left = state.storage.sql.raw.prepare('SELECT id FROM events ORDER BY id').all().map((r: any) => r.id);
    expect(left).toEqual(['wrap-new']);
    await state.flushWaitUntil();
    const d1Left = db.raw.prepare('SELECT id FROM events ORDER BY id').all().map((r: any) => r.id);
    expect(d1Left).toEqual(['wrap-new']);
  });
});

describe('NIP-11 edge cache', () => {
  const url = 'https://performant.tollbooth-dpyc.org/';

  it('caches NIP-11 responses with Cache-Control and Vary and serves the second fetch from cache', async () => {
    const cache = fakeCaches();
    vi.stubGlobal('caches', cache);
    const { db, relay } = await setup();
    const env = {
      RELAY_DATABASE: db,
      OPERATOR_PUBKEY: operator.pk,
      RELAY_DO: { idFromName: (n: string) => n, get: () => ({ fetch: (u: string) => relay.fetch(new Request(u)) }) },
    };
    const ctx = fakeCtx();
    const first = await worker.fetch(new Request(url, { headers: { Accept: 'application/nostr+json' } }), env as any, ctx as any);
    expect(first.headers.get('Cache-Control')).toBe('public, max-age=300, s-maxage=300');
    expect(first.headers.get('Vary')).toBe('Accept');
    expect((await first.json() as any).name).toBe('PerformantRelay');
    await ctx.flush();
    expect(cache.store.size).toBe(1);

    const second = await worker.fetch(new Request(url, { headers: { Accept: 'application/nostr+json' } }), env as any, ctx as any);
    expect(second.headers.get('Cache-Control')).toBe('public, max-age=300, s-maxage=300');
    expect((await second.json() as any).name).toBe('PerformantRelay');
  });
});

describe('RelayDO placement', () => {
  const url = 'https://performant.tollbooth-dpyc.org/';

  it('obtains the rotated RelayDO stub with locationHint enam for metrics and cron paths', async () => {
    const { db, relay } = await setup();
    const gets: { id: string; opts: unknown }[] = [];
    const names: string[] = [];
    const env = {
      RELAY_DATABASE: db,
      OPERATOR_PUBKEY: operator.pk,
      RELAY_DO: {
        idFromName: (n: string) => { names.push(n); return n; },
        get: (id: string, opts: unknown) => {
          gets.push({ id, opts });
          return { fetch: (input: RequestInfo) => relay.fetch(input instanceof Request ? input : new Request(String(input))) };
        },
      },
    };

    const body = JSON.stringify({ method: 'relay_metrics', params: [] });
    await worker.fetch(new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/nostr+json+rpc', Authorization: await nip98Header(operator.sk, url, 'POST', body) },
      body,
    }), env as any, fakeCtx() as any);
    await worker.scheduled({} as any, env as any);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every(n => n === RELAY_DO_NAME)).toBe(true);
    expect(RELAY_DO_NAME).toBe('relay-enam-v2');
    expect(RELAY_DO_LOCATION_HINT).toBe('enam');
    expect(gets.length).toBeGreaterThan(0);
    for (const call of gets) expect(call.opts).toEqual({ locationHint: 'enam' });
  });
});
