import { describe, it, expect, vi, afterEach } from 'vitest';
import { RelayDO } from '../src/durable-object';
import worker from '../src/relay-worker';
import { RateLimiter } from '../src/types';
import { isProtocolKind, MSG_KIND_NOT_ALLOWED, MSG_EXHAUSTED, MSG_NOT_FUNDED } from '../src/config';
import { percentile } from '../src/metrics';
import { ensureSchema, pruneEvents } from '../src/store';
import { makeD1, keypair, signEvent, fakeState, connect, nip98Header, regionalRelays } from './helpers';

const patron = keypair();
const child = keypair();
const stranger = keypair();
const operator = keypair();

async function setup(vars: Record<string, string> = {}) {
  const db = makeD1();
  const state = fakeState();
  await ensureSchema(db);
  const relay: any = new RelayDO(state, { RELAY_DATABASE: db, ...vars } as any);
  const client = connect(relay, state);
  return { db, state, relay, client };
}

async function credit(db: any, pk: string, sats: number, grant = crypto.randomUUID(), expires: number | null = null) {
  const now = Math.floor(Date.now() / 1000);
  db.raw.prepare('INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?) ON CONFLICT(pubkey) DO UPDATE SET balance_msats = balance_msats + excluded.balance_msats')
    .run(pk, sats * 1000, sats, expires, now);
  void grant;
}

const balance = (db: any, pk: string) => db.raw.prepare('SELECT balance_msats FROM relay_accounts WHERE pubkey = ?').get(pk)?.balance_msats;
const countEvents = (db: any, kind?: number) =>
  kind === undefined
    ? db.raw.prepare('SELECT COUNT(*) AS n FROM events').get().n
    : db.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE kind = ?').get(kind).n;

afterEach(() => vi.useRealTimers());

describe('protocol kind allowlist', () => {
  it('allows only the protocol kinds', () => {
    for (const k of [5, 1059, 13194, 23194, 23195, 24133, 5000, 5500, 5999, 6000, 6999, 7000]) expect(isProtocolKind(k)).toBe(true);
    for (const k of [0, 1, 3, 4, 7, 1059 + 1, 9735, 22242, 30023, 4999, 7001, 23196]) expect(isProtocolKind(k)).toBe(false);
  });

  it('rejects a social kind with the blocked message even from a funded patron', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 100);
    await client.send(['EVENT', signEvent(patron.sk, 1)]);
    expect(client.lastOk()).toEqual([false, MSG_KIND_NOT_ALLOWED]);
    expect(MSG_KIND_NOT_ALLOWED).toBe('blocked: kind not allowed on performant protocol relay');
  });
});

describe('funded author billing', () => {
  it('accepts and bills a funded patron, and bills a registered child key to its patron', async () => {
    const { db, relay, client } = await setup();
    await credit(db, patron.pk, 1); // 1000 msats = 100 events at 10 msats
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(relay.meter.pendingFor(patron.pk)).toBe(1);

    db.raw.prepare('INSERT INTO registered_keys (pubkey, patron_pubkey, created_at) VALUES (?, ?, 0)').run(child.pk, patron.pk);
    await client.send(['EVENT', signEvent(child.sk, 23194, [['p', stranger.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(relay.meter.pendingFor(patron.pk)).toBe(2);
    // No synchronous D1 balance update per event.
    expect(balance(db, patron.pk)).toBe(1000);
  });

  it('does not bill a duplicate', async () => {
    const { db, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    const ev = signEvent(patron.sk, 1059, [['p', stranger.pk]]);
    await client.send(['EVENT', ev]);
    await client.send(['EVENT', ev]);
    expect(client.lastOk()).toEqual([false, 'duplicate: event already exists']);
    expect(relay.meter.pendingFor(patron.pk)).toBe(1);
  });

  it('flushes batched usage to D1 on the alarm and on the threshold', async () => {
    const { db, relay, client } = await setup({ METERING_FLUSH_THRESHOLD: '3' });
    await credit(db, patron.pk, 1);
    await client.send(['EVENT', signEvent(patron.sk, 7000, [['p', stranger.pk]], 'a')]);
    await client.send(['EVENT', signEvent(patron.sk, 7000, [['p', stranger.pk]], 'b')]);
    expect(balance(db, patron.pk)).toBe(1000);
    await relay.alarm();
    expect(balance(db, patron.pk)).toBe(980);
    expect(db.raw.prepare('SELECT events_billed FROM relay_accounts WHERE pubkey = ?').get(patron.pk).events_billed).toBe(2);

    await client.send(['EVENT', signEvent(patron.sk, 7000, [['p', stranger.pk]], 'c')]);
    await client.send(['EVENT', signEvent(patron.sk, 7000, [['p', stranger.pk]], 'd')]);
    await client.send(['EVENT', signEvent(patron.sk, 7000, [['p', stranger.pk]], 'e')]);
    expect(balance(db, patron.pk)).toBe(950);
    expect(relay.meter.totalPending()).toBe(0);
  });

  it('keeps pending usage across hibernation via DO storage', async () => {
    const { db, state, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]])]);
    const revived: any = new RelayDO(state, { RELAY_DATABASE: db } as any);
    await revived.alarm();
    expect(balance(db, patron.pk)).toBe(990);
  });

  it('returns the exhaustion notice when credit runs out, counting unflushed usage', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 0);
    db.raw.prepare('UPDATE relay_accounts SET balance_msats = 20 WHERE pubkey = ?').run(patron.pk);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]], '1')]);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]], '2')]);
    expect(client.oks().map((o: any) => o[0])).toEqual([true, true]);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]], '3')]);
    expect(client.lastOk()).toEqual([false, MSG_EXHAUSTED]);
    expect(MSG_EXHAUSTED).toBe('blocked: credits exhausted — top up at performantrelay.tollbooth-dpyc.com');
  });

  it('returns the exhaustion notice for an expired account and rejects unfunded pubkeys', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 10, 'g', Math.floor(Date.now() / 1000) - 5);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_EXHAUSTED]);
    await client.send(['EVENT', signEvent(stranger.sk, 23194, [['p', patron.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
    expect(MSG_NOT_FUNDED).toBe('blocked: pubkey not funded — purchase relay usage at performantrelay.tollbooth-dpyc.com');
  });

  it('never stores ephemeral kinds', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    await client.send(['EVENT', signEvent(patron.sk, 23194, [['p', stranger.pk]])]);
    await client.send(['EVENT', signEvent(patron.sk, 24133, [['p', stranger.pk]])]);
    expect(client.oks().every((o: any) => o[0] === true)).toBe(true);
    expect(countEvents(db)).toBe(0);
  });
});

describe('NIP-59 admission by p tag and anti-drain', () => {
  it('accepts a gift wrap from an ephemeral signer addressed to a funded patron, unbilled', async () => {
    const { db, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    const ephemeral = keypair();
    await client.send(['EVENT', signEvent(ephemeral.sk, 1059, [['p', patron.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(relay.meter.totalPending()).toBe(0);
    expect(countEvents(db, 1059)).toBe(1);
  });

  it('accepts a gift wrap addressed to a registered child key, and counterparty replies', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    db.raw.prepare('INSERT INTO registered_keys (pubkey, patron_pubkey, created_at) VALUES (?, ?, 0)').run(child.pk, patron.pk);
    await client.send(['EVENT', signEvent(keypair().sk, 1059, [['p', child.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    for (const kind of [23195, 24133, 6500, 7000]) {
      await client.send(['EVENT', signEvent(keypair().sk, kind, [['p', patron.pk]], String(kind))]);
      expect(client.lastOk()?.[0]).toBe(true);
    }
  });

  it('admits official race pings signed by the operator key, unbilled, and nothing else of the operator\'s', async () => {
    const { db, relay, client } = await setup({ OPERATOR_PUBKEY: operator.pk });
    await client.send(['EVENT', signEvent(operator.sk, 24133, [['p', operator.pk]], 'official race ping 1')]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(relay.meter.totalPending()).toBe(0);
    expect(countEvents(db)).toBe(0);
    // Only the probe kind: another operator-signed event is admitted by the usual rules (here: unfunded).
    await client.send(['EVENT', signEvent(operator.sk, 23194, [['p', operator.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
    // The same ping from any other key is an unfunded stranger's.
    await client.send(['EVENT', signEvent(stranger.sk, 24133, [['p', stranger.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
  });

  it('admits no operator pings when OPERATOR_PUBKEY is not configured', async () => {
    const { client } = await setup();
    await client.send(['EVENT', signEvent(operator.sk, 24133, [['p', operator.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
  });

  it('does not admit unfunded NWC requests or DVM job requests by p tag', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    await client.send(['EVENT', signEvent(stranger.sk, 23194, [['p', patron.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
    await client.send(['EVENT', signEvent(stranger.sk, 5100, [['p', patron.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
  });

  it('stranger gift wraps never decrement the recipient balance, even after flush', async () => {
    const { db, relay, client } = await setup();
    await credit(db, patron.pk, 1);
    for (let i = 0; i < 10; i++) await client.send(['EVENT', signEvent(keypair().sk, 1059, [['p', patron.pk]], String(i))]);
    await relay.alarm();
    expect(balance(db, patron.pk)).toBe(1000);
    expect(relay.meter.totalPending()).toBe(0);
  });

  it('caps unbilled inbound traffic per IP', async () => {
    const { db, client } = await setup({ INBOUND_IP_LIMIT_PER_MIN: '3' });
    await credit(db, patron.pk, 1);
    for (let i = 0; i < 3; i++) {
      await client.send(['EVENT', signEvent(keypair().sk, 1059, [['p', patron.pk]], String(i))]);
      expect(client.lastOk()?.[0]).toBe(true);
    }
    await client.send(['EVENT', signEvent(keypair().sk, 1059, [['p', patron.pk]], 'over')]);
    expect(client.lastOk()).toEqual([false, 'rate-limited: too many unfunded deliveries from this address']);
  });

  it('caps unbilled inbound traffic per recipient across IPs', async () => {
    const { db, state, relay } = await setup({ INBOUND_RECIPIENT_LIMIT_PER_MIN: '2', INBOUND_IP_LIMIT_PER_MIN: '100' });
    await credit(db, patron.pk, 1);
    const results: any[] = [];
    for (let i = 0; i < 3; i++) {
      const c = connect(relay, state, `198.51.100.${i + 1}`);
      await c.send(['EVENT', signEvent(keypair().sk, 1059, [['p', patron.pk]], String(i))]);
      results.push(c.lastOk());
    }
    expect(results.map(r => r[0])).toEqual([true, true, false]);
    expect(results[2][1]).toBe('rate-limited: too many unfunded deliveries to this recipient');
  });

  it('does not treat a revoked or exhausted recipient as active', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    db.raw.prepare('UPDATE relay_accounts SET revoked = 1 WHERE pubkey = ?').run(patron.pk);
    await client.send(['EVENT', signEvent(keypair().sk, 1059, [['p', patron.pk]])]);
    expect(client.lastOk()).toEqual([false, MSG_NOT_FUNDED]);
  });
});

describe('RateLimiter steady sender', () => {
  it('keeps serving a steady sender after the burst, where upstream starved it', () => {
    let t = 0;
    const rl = new RateLimiter(10 / 60000, 10, () => t); // 10 per minute, burst 10
    for (let i = 0; i < 10; i++) expect(rl.removeToken()).toBe(true);
    expect(rl.removeToken()).toBe(false);
    // One check per second: each second accrues 1/6 token. Upstream reset the clock and never recovered.
    let allowed = 0;
    for (let s = 1; s <= 60; s++) {
      t = s * 1000;
      if (rl.removeToken()) allowed++;
    }
    expect(allowed).toBe(10);
  });

  it('never exceeds capacity after a long idle period', () => {
    let t = 0;
    const rl = new RateLimiter(10 / 60000, 5, () => t);
    t = 3_600_000;
    let allowed = 0;
    while (rl.removeToken()) allowed++;
    expect(allowed).toBe(5);
  });
});

describe('retention pruning', () => {
  it('deletes by kind age and by NIP-40 expiration', async () => {
    const db = makeD1();
    await ensureSchema(db);
    const now = 1_800_000_000;
    const day = 86400;
    const insert = (id: string, kind: number, created: number, exp: number | null = null) => {
      db.raw.prepare('INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, 'a'.repeat(64), created, kind, '[]', '', 's', exp);
      db.raw.prepare('INSERT INTO tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)').run(id, 'p', 'b'.repeat(64));
    };
    insert('wrap-old', 1059, now - 8 * day);
    insert('wrap-new', 1059, now - 6 * day);
    insert('dvm-old', 6500, now - 2 * day);
    insert('dvm-new', 5100, now - 0.5 * day);
    insert('info-old', 13194, now - 31 * day);
    insert('info-new', 13194, now - 20 * day);
    insert('del-old', 5, now - 8 * day);
    insert('nip40', 1059, now - 60, now - 1);
    const retention = { giftWrap: 7 * day, dvm: 1 * day, nwcInfo: 30 * day, other: 7 * day };
    const result = await pruneEvents(db, retention, now);
    expect(result).toEqual({ expired: 1, byAge: 4 });
    const left = db.raw.prepare('SELECT id FROM events ORDER BY id').all().map((r: any) => r.id);
    expect(left).toEqual(['dvm-new', 'info-new', 'wrap-new']);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM tags').get().n).toBe(3);
  });

  it('rejects an event whose NIP-40 expiration has passed', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    const past = String(Math.floor(Date.now() / 1000) - 10);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk], ['expiration', past]])]);
    expect(client.lastOk()).toEqual([false, 'invalid: event already expired']);
  });
});

describe('latency percentiles', () => {
  it('computes nearest-rank p50 and p95', () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(samples, 50)).toBe(50);
    expect(percentile(samples, 95)).toBe(95);
    expect(percentile([], 50)).toBeNull();
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([5, 1, 3], 50)).toBe(3);
  });
});

describe('reads', () => {
  it('requires #p to subscribe to gift wraps and delivers stored wraps to the recipient filter', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    const wrap = signEvent(keypair().sk, 1059, [['p', patron.pk]]);
    await client.send(['EVENT', wrap]);
    await client.send(['REQ', 'all', { kinds: [1059] }]);
    expect(client.ws.sent.find((m: any) => m[0] === 'CLOSED')?.[2]).toMatch(/#p/);
    await client.send(['REQ', 'mine', { kinds: [1059], '#p': [patron.pk] }]);
    const delivered = client.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === 'mine').map((m: any) => m[2].id);
    expect(delivered).toEqual([wrap.id]);
  });

  it('lets a gift-wrap recipient delete the wrap', async () => {
    const { db, client } = await setup();
    await credit(db, patron.pk, 1);
    const wrap = signEvent(keypair().sk, 1059, [['p', patron.pk]]);
    await client.send(['EVENT', wrap]);
    await client.send(['EVENT', signEvent(patron.sk, 5, [['e', wrap.id]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect(countEvents(db, 1059)).toBe(0);
  });
});

describe('management API', () => {
  const url = 'https://performant.tollbooth-dpyc.org/';

  async function call(env: any, sk: Uint8Array, method: string, params: unknown[] = []) {
    const body = JSON.stringify({ method, params });
    const req = new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/nostr+json+rpc', Authorization: await nip98Header(sk, url, 'POST', body) },
      body,
    });
    const res = await worker.fetch(req, env, {} as any);
    return { status: res.status, body: await res.json() as any };
  }

  /** The operator's env over all four regional objects, with a client on the eastern one. */
  async function regionalSetup() {
    const db = makeD1();
    await ensureSchema(db);
    const relays = regionalRelays(db, { OPERATOR_PUBKEY: operator.pk });
    const enam = await relays.join('enam');
    return { db, env: relays.env, state: enam.state, client: enam.client, relays };
  }

  it('credits idempotently by grant_id and rejects non-operator callers', async () => {
    const { db, env } = await regionalSetup();
    const first = await call(env, operator.sk, 'credit_account', [patron.pk, 50, 'grant-1']);
    expect(first.status).toBe(200);
    expect(first.body.result.duplicate).toBe(false);
    expect(first.body.result.account.balance_msats).toBe(50_000);
    const again = await call(env, operator.sk, 'credit_account', [patron.pk, 50, 'grant-1']);
    expect(again.body.result.duplicate).toBe(true);
    expect(balance(db, patron.pk)).toBe(50_000);
    const topup = await call(env, operator.sk, 'credit_account', [patron.pk, 25, 'grant-2', 1_900_000_000]);
    expect(topup.body.result.account.balance_msats).toBe(75_000);
    expect(topup.body.result.account.expires_at).toBe(1_900_000_000);
    const conflict = await call(env, operator.sk, 'credit_account', [patron.pk, 99, 'grant-1']);
    expect(conflict.body.error).toMatch(/grant_id/);

    const denied = await call(env, stranger.sk, 'credit_account', [patron.pk, 1, 'grant-x']);
    expect(denied.status).toBe(403);
  });

  it('registers child keys, reports status, revokes, and returns metrics', async () => {
    const { db, env, relays, client } = await regionalSetup();
    await call(env, operator.sk, 'credit_account', [patron.pk, 10, 'g1']);
    const reg = await call(env, operator.sk, 'register_child_key', [child.pk, patron.pk]);
    expect(reg.body.result.registered).toBe(true);

    await client.send(['EVENT', signEvent(child.sk, 23194, [['p', stranger.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);

    const status = await call(env, operator.sk, 'account_status', [child.pk]);
    expect(status.body.result).toMatchObject({ found: true, patron_pubkey: patron.pk, is_child_key: true, pending_events: 1, child_keys: [child.pk] });

    const metrics = await call(env, operator.sk, 'relay_metrics');
    expect(metrics.body.result.events.billed).toBe(1);
    expect(metrics.body.result.active_sockets).toBe(1);
    expect(Object.keys(metrics.body.result.regions).sort()).toEqual(['apac', 'enam', 'weur', 'wnam']);
    expect(metrics.body.result.regions.enam.events.billed).toBe(1);
    expect(relays.objects.size).toBe(4);
    expect(metrics.body.result.accept_latency.samples).toBe(1);
    expect(metrics.body.result.pending_unflushed_events).toBe(1);
    expect(typeof metrics.body.result.uptime_seconds).toBe('number');

    const unreg = await call(env, operator.sk, 'unregister_child_key', [child.pk]);
    expect(unreg.body.result.unregistered).toBe(true);
    const rev = await call(env, operator.sk, 'revoke_account', [patron.pk]);
    expect(rev.body.result.revoked).toBe(true);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', stranger.pk]])]);
    expect(client.lastOk()).toEqual([false, 'blocked: account revoked']);
  });

  it('serves NIP-11 and does not serve NIP-05', async () => {
    const { env } = await regionalSetup();
    const info = await worker.fetch(new Request(url, { headers: { Accept: 'application/nostr+json' } }), env as any, {} as any);
    expect((await info.json() as any).name).toBe('PerformantRelay');
    expect(info.headers.get('Cache-Control')).toBe('public, max-age=300, s-maxage=300');
    expect(info.headers.get('Vary')).toBe('Accept');
    const nip05 = await worker.fetch(new Request(url + '.well-known/nostr.json?name=x'), env as any, {} as any);
    expect(nip05.status).toBe(404);
  });
});
