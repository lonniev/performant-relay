import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EPHEMERAL_FORWARD_TTL_MS, REGION_ROUTES, RELAY_REGIONS, RELAY_REGION_HEADER, type RelayRegion,
} from '../src/config';
import { HotEventStore } from '../src/hot-store';
import { PeerForwarder } from '../src/peers';
import { ALL_REGIONS, regionFetch, regionFor } from '../src/regions';
import worker from '../src/relay-worker';
import { RETIRED_CLOSE_REASON } from '../src/durable-object';
import { ensureSchema } from '../src/store';
import { fakeState, keypair, makeD1, nip98Header, regionalRelays, signEvent } from './helpers';

const patron = keypair();
const recipient = keypair();
const operator = keypair();
const url = 'https://performant.tollbooth-dpyc.org/';

async function setup() {
  const db = makeD1();
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  db.raw.prepare('INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at) VALUES (?, ?, ?, NULL, 0, 0, ?)')
    .run(patron.pk, 1_000_000, 1000, now);
  return { db, relays: regionalRelays(db, { OPERATOR_PUBKEY: operator.pk }) };
}

const hotCount = (state: any, kind: number) => state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE kind = ?').get(kind).n;
const peerOutbox = (state: any) => state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM peer_outbox').get().n;
const d1Count = (db: any, kind: number) => db.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE kind = ?').get(kind).n;
const delivered = (client: any, subId: string) => client.ws.sent.filter((m: any) => m[0] === 'EVENT' && m[1] === subId).map((m: any) => m[2].id);

async function snapshot(env: any, region: RelayRegion) {
  return (await regionFetch(env, region, 'https://relay-do/internal/metrics')).json() as Promise<any>;
}

function postPeerEvents(env: any, region: RelayRegion, events: unknown[]) {
  return regionFetch(env, region, 'https://relay-do/internal/peer-events', { method: 'POST', body: JSON.stringify({ events }) });
}

/** Create (and so hydrate) every regional object before traffic, as a running relay would have. */
async function wakeAll(relays: ReturnType<typeof regionalRelays>) {
  for (const r of ALL_REGIONS) await snapshot(relays.env, r);
}

function withCf(request: Request, cf: Record<string, unknown>): Request {
  Object.defineProperty(request, 'cf', { value: cf });
  return request;
}

afterEach(() => vi.restoreAllMocks());

describe('regional routing table', () => {
  it.each([
    ['Vermont', { continent: 'NA', longitude: '-72.58' }, 'enam'],
    ['New York', { continent: 'NA', longitude: '-74.0' }, 'enam'],
    ['Dallas', { continent: 'NA', longitude: '-96.8' }, 'enam'],
    ['Denver', { continent: 'NA', longitude: '-104.99' }, 'wnam'],
    ['Los Angeles', { continent: 'NA', longitude: '-118.24' }, 'wnam'],
    ['North America without longitude', { continent: 'NA' }, 'enam'],
    ['São Paulo', { continent: 'SA', longitude: '-46.6' }, 'enam'],
    ['London', { continent: 'EU', longitude: '-0.12' }, 'weur'],
    ['Lagos', { continent: 'AF', longitude: '3.4' }, 'weur'],
    ['Dubai', { continent: 'AS', longitude: '55.3' }, 'weur'],
    ['Mumbai', { continent: 'AS', longitude: '72.9' }, 'apac'],
    ['Tokyo', { continent: 'AS', longitude: '139.7' }, 'apac'],
    ['Sydney', { continent: 'OC', longitude: '151.2' }, 'apac'],
    ['lowercase continent', { continent: 'eu', longitude: '2.35' }, 'weur'],
    ['Antarctica', { continent: 'AN', longitude: '166.7' }, 'enam'],
    ['no cf at all', undefined, 'enam'],
  ] as const)('%s routes to %s', (_place, cf, region) => {
    expect(regionFor(cf as any)).toBe(region);
  });

  it('names four fresh objects, each hinted to its own region, and routes to every one of them', () => {
    expect(ALL_REGIONS.sort()).toEqual(['apac', 'enam', 'weur', 'wnam']);
    for (const r of ALL_REGIONS) expect(RELAY_REGIONS[r].locationHint).toBe(r);
    const names = ALL_REGIONS.map(r => RELAY_REGIONS[r].name);
    expect(new Set(names).size).toBe(4);
    expect(names).not.toContain('relay-enam-v2');
    expect(new Set(REGION_ROUTES.map(r => r.region))).toEqual(new Set(ALL_REGIONS));
  });

  it('sends a WebSocket to its region with the region header set by the Worker, overwriting a client copy', async () => {
    const seen: { name: string; hint: unknown; header: string | null; upgrade: string | null }[] = [];
    const env: any = {
      RELAY_DATABASE: makeD1(),
      RELAY_DO: {
        idFromName: (name: string) => name,
        get: (name: string, opts: { locationHint: string }) => ({
          fetch: async (req: Request) => {
            seen.push({ name, hint: opts.locationHint, header: req.headers.get(RELAY_REGION_HEADER), upgrade: req.headers.get('Upgrade') });
            return new Response('upgraded');
          },
        }),
      },
    };
    const req = withCf(new Request(url, { headers: { Upgrade: 'websocket', [RELAY_REGION_HEADER]: 'apac' } }), { continent: 'EU', longitude: '-0.12' });
    expect(await (await worker.fetch(req, env)).text()).toBe('upgraded');
    expect(seen).toEqual([{ name: 'relay-weur', hint: 'weur', header: 'weur', upgrade: 'websocket' }]);
  });
});

describe('cross-region fan-out', () => {
  it('delivers a billed event in every region, archives it once, and bills it once', async () => {
    const { db, relays } = await setup();
    await wakeAll(relays);
    const weur = await relays.join('weur');
    await weur.client.send(['REQ', 'inbox', { kinds: [1059], '#p': [recipient.pk] }]);
    const enam = await relays.join('enam');
    const wrap = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    await enam.client.send(['EVENT', wrap]);
    await relays.settle();

    expect(enam.client.lastOk()).toEqual([true, '']);
    expect(delivered(weur.client, 'inbox')).toEqual([wrap.id]);
    for (const r of ALL_REGIONS) expect(hotCount(relays.of(r).state, 1059)).toBe(1);
    expect(d1Count(db, 1059)).toBe(1);
    for (const r of ALL_REGIONS) expect(peerOutbox(relays.of(r).state)).toBe(0);

    expect((await snapshot(relays.env, 'enam')).pending_usage).toEqual({ [patron.pk]: 1 });
    for (const r of ['weur', 'wnam', 'apac'] as const) {
      const s = await snapshot(relays.env, r);
      expect(s.pending_usage).toEqual({});
      expect(s.events).toMatchObject({ accepted: 0, billed: 0, relayed_in: 1 });
    }
    await worker.scheduled({} as any, relays.env);
    const account = db.raw.prepare('SELECT balance_msats, events_billed FROM relay_accounts WHERE pubkey = ?').get(patron.pk);
    expect(account).toEqual({ balance_msats: 1_000_000 - 10, events_billed: 1 });
  });

  it('does not echo a relayed event back or deliver a retried batch twice', async () => {
    const { relays } = await setup();
    const weur = await relays.join('weur');
    await weur.client.send(['REQ', 'inbox', { kinds: [1059], '#p': [recipient.pk] }]);
    const enam = await relays.join('enam');
    const wrap = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    await enam.client.send(['EVENT', wrap]);
    await relays.settle();

    expect((await snapshot(relays.env, 'enam')).events.relayed_in).toBe(0);
    const retry = await postPeerEvents(relays.env, 'weur', [wrap]);
    expect(await retry.json()).toEqual({ relayed: 0 });
    await relays.settle();
    expect(delivered(weur.client, 'inbox')).toEqual([wrap.id]);
    expect(peerOutbox(relays.of('weur').state)).toBe(0);
  });

  it('fans out ephemeral kinds live without storing them anywhere', async () => {
    const { db, relays } = await setup();
    const wnam = await relays.join('wnam');
    await wnam.client.send(['REQ', 'nwc', { kinds: [23194], '#p': [recipient.pk] }]);
    const enam = await relays.join('enam');
    const request = signEvent(patron.sk, 23194, [['p', recipient.pk]]);
    await enam.client.send(['EVENT', request]);
    await relays.settle();

    expect(enam.client.lastOk()).toEqual([true, 'ephemeral: broadcast only']);
    expect(delivered(wnam.client, 'nwc')).toEqual([request.id]);
    for (const r of ALL_REGIONS) {
      expect(hotCount(relays.of(r).state, 23194)).toBe(0);
      expect(peerOutbox(relays.of(r).state)).toBe(0);
    }
    expect(d1Count(db, 23194)).toBe(0);
    expect(await (await postPeerEvents(relays.env, 'wnam', [request])).json()).toEqual({ relayed: 0 });
    expect(delivered(wnam.client, 'nwc')).toEqual([request.id]);
  });

  it('applies a NIP-09 deletion in every region', async () => {
    const { db, relays } = await setup();
    const enam = await relays.join('enam');
    const wrap = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    await enam.client.send(['EVENT', wrap]);
    await enam.client.send(['EVENT', signEvent(patron.sk, 5, [['e', wrap.id]])]);
    await relays.settle();
    for (const r of ALL_REGIONS) {
      expect(hotCount(relays.of(r).state, 1059)).toBe(0);
      expect(hotCount(relays.of(r).state, 5)).toBe(1);
    }
    expect(d1Count(db, 1059)).toBe(0);
  });

  it('keeps a stored event queued for an unreachable peer and delivers it on the next alarm', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { relays } = await setup();
    const enam = await relays.join('enam');
    relays.failing.add(RELAY_REGIONS.apac.name);
    const wrap = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    await enam.client.send(['EVENT', wrap]);
    await relays.settle();
    expect(enam.client.lastOk()?.[0]).toBe(true);
    expect(peerOutbox(enam.state)).toBe(1);
    expect(hotCount(relays.of('weur').state, 1059)).toBe(1);
    expect(await enam.state.storage.getAlarm()).not.toBeNull();

    relays.failing.clear();
    await enam.relay.alarm();
    expect(peerOutbox(enam.state)).toBe(0);
    expect(hotCount(relays.of('apac').state, 1059)).toBe(1);
  });

  it('does not forward from an object that was never given a region (the retired singleton)', async () => {
    const { relays } = await setup();
    const legacy = relays.objectFor('relay-enam-v2');
    const { connect } = await import('./helpers');
    const client = connect(legacy.relay, legacy.state);
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', recipient.pk]])]);
    expect(client.lastOk()?.[0]).toBe(true);
    expect([...relays.objects.keys()]).toEqual(['relay-enam-v2']);
    expect(peerOutbox(legacy.state)).toBe(0);
  });

  it('flushes the retired singleton on its alarm and then closes its sockets so clients reconnect regionally', async () => {
    const { db, relays } = await setup();
    const { connect } = await import('./helpers');
    const legacy = relays.objectFor('relay-enam-v2');
    const client = connect(legacy.relay, legacy.state);
    client.ws.close = vi.fn();
    await client.send(['EVENT', signEvent(patron.sk, 1059, [['p', recipient.pk]])]);
    await legacy.relay.alarm();
    expect(db.raw.prepare('SELECT events_billed FROM relay_accounts WHERE pubkey = ?').get(patron.pk).events_billed).toBe(1);
    expect(client.ws.close).toHaveBeenCalledWith(1012, RETIRED_CLOSE_REASON);

    const enam = await relays.join('enam');
    enam.client.ws.close = vi.fn();
    await enam.relay.alarm();
    expect(enam.client.ws.close).not.toHaveBeenCalled();
  });
});

describe('peer-forward endpoint is internal only', () => {
  it('is not reachable through any public Worker route', async () => {
    const { relays } = await setup();
    const wrap = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    const body = JSON.stringify({ events: [wrap] });
    const direct = await worker.fetch(new Request(url + 'internal/peer-events', { method: 'POST', body }), relays.env);
    expect(direct.status).toBe(404);
    const upgrade = await worker.fetch(new Request(url + 'internal/peer-events', { headers: { Upgrade: 'websocket' } }), relays.env);
    expect(upgrade.status).toBe(404);
    const root = await worker.fetch(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }), relays.env);
    expect(root.status).toBe(405);
    expect(relays.objects.size).toBe(0);
  });
});

describe('PeerForwarder', () => {
  function forwarder(send: (peer: RelayRegion, events: any[]) => Promise<void>) {
    let now = 1_000_000;
    const state = fakeState();
    const f = new PeerForwarder(new HotEventStore(state.storage), send, () => now);
    return { f, state, advance: (ms: number) => { now += ms; } };
  }

  it('batches events enqueued while a drain is starting into one request per peer', async () => {
    const send = vi.fn(async () => {});
    const { f } = forwarder(send);
    const a = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    const b = signEvent(patron.sk, 23194, [['p', recipient.pk]]);
    f.enqueue(a, ['weur']);
    const first = f.flush(['weur']);
    f.enqueue(b, ['weur']);
    await Promise.all([first, f.flush(['weur'])]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('weur', [a, b]);
    expect(f.pending()).toBe(0);
  });

  it('keeps a queued row only for the peer that has not taken it yet', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent: string[] = [];
    const { f, state } = forwarder(async peer => {
      if (peer === 'apac') throw new Error('down');
      sent.push(peer);
    });
    const stored = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    f.enqueue(stored, ['wnam', 'weur', 'apac']);
    await f.flush(['wnam', 'weur', 'apac']);
    expect(sent.sort()).toEqual(['weur', 'wnam']);
    expect(state.storage.sql.raw.prepare('SELECT peers FROM peer_outbox').all()).toEqual([{ peers: ',apac,' }]);
  });

  it('retries stored events until acknowledged and drops ephemeral ones after their window', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let up = false;
    const sent: string[][] = [];
    const { f, advance } = forwarder(async (_peer, events) => {
      if (!up) throw new Error('down');
      sent.push(events.map(e => e.id));
    });
    const stored = signEvent(patron.sk, 1059, [['p', recipient.pk]]);
    const ephemeral = signEvent(patron.sk, 23194, [['p', recipient.pk]]);
    f.enqueue(stored, ['apac']);
    f.enqueue(ephemeral, ['apac']);
    await f.flush(['apac']);
    expect(f.pending()).toBe(2);

    advance(EPHEMERAL_FORWARD_TTL_MS + 1);
    up = true;
    await f.flush(['apac']);
    expect(sent).toEqual([[stored.id]]);
    expect(f.pending()).toBe(0);
  });
});

describe('cron and metrics span every region', () => {
  async function relayMetrics(env: any) {
    const body = JSON.stringify({ method: 'relay_metrics', params: [] });
    const res = await worker.fetch(new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/nostr+json+rpc', Authorization: await nip98Header(operator.sk, url, 'POST', body) },
      body,
    }), env);
    return ((await res.json()) as any).result;
  }

  it('flushes, prunes and reports every regional object, each with its own hint, never the retired one', async () => {
    const { relays } = await setup();
    await worker.scheduled({} as any, relays.env);
    await relayMetrics(relays.env);
    expect(Object.fromEntries(relays.hints)).toEqual({
      'relay-enam': 'enam', 'relay-wnam': 'wnam', 'relay-weur': 'weur', 'relay-apac': 'apac',
    });
  });

  it('sums sockets and pending usage across regions and reports an unreachable region without failing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { relays } = await setup();
    await wakeAll(relays);
    const enam = await relays.join('enam');
    const weur = await relays.join('weur');
    await enam.client.send(['EVENT', signEvent(patron.sk, 1059, [['p', recipient.pk]])]);
    await weur.client.send(['EVENT', signEvent(patron.sk, 1059, [['p', recipient.pk]], 'again')]);
    await relays.settle();
    relays.failing.add(RELAY_REGIONS.apac.name);

    const m = await relayMetrics(relays.env);
    expect(m.active_sockets).toBe(2);
    expect(m.pending_unflushed_events).toBe(2);
    expect(m.events).toMatchObject({ accepted: 2, billed: 2, relayed_in: 4 });
    expect(m.accept_latency.samples).toBe(2);
    expect(m.stored_events).toBe(2);
    expect(m.regions.apac.error).toMatch(/unreachable/);
    expect(m.regions.enam.active_sockets).toBe(1);
  });
});

describe('admission reads in far regions', () => {
  it('fills the account cache from the nearest D1 replica but re-reads the primary before refusing', async () => {
    const db = makeD1();
    await ensureSchema(db);
    const sessions: string[] = [];
    const withSession = db.withSession;
    db.withSession = (mode: string) => { sessions.push(mode); return withSession(mode); };
    const relays = regionalRelays(db);
    const apac = await relays.join('apac');
    const broke = keypair();
    const now = Math.floor(Date.now() / 1000);
    db.raw.prepare('INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at) VALUES (?, 0, 0, NULL, 0, 0, ?)').run(broke.pk, now);

    await apac.client.send(['EVENT', signEvent(broke.sk, 1059, [['p', recipient.pk]])]);
    expect(apac.client.lastOk()?.[0]).toBe(false);
    expect(sessions.filter(s => s === 'first-unconstrained')).toHaveLength(1);

    db.raw.prepare('UPDATE relay_accounts SET balance_msats = 100000 WHERE pubkey = ?').run(broke.pk);
    await apac.client.send(['EVENT', signEvent(broke.sk, 1059, [['p', recipient.pk]], 'topped up')]);
    expect(apac.client.lastOk()).toEqual([true, '']);
    expect(sessions.filter(s => s === 'first-unconstrained')).toHaveLength(1);
  });
});
