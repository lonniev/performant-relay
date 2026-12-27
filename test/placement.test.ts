import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EASTERN_TARGET_COLO, PLACEMENT_MAX_ATTEMPTS } from '../src/config';
import { candidateName, parseTraceColo, runProbe } from '../src/placement';
import { regionFor, regionObjectName } from '../src/regions';
import worker from '../src/relay-worker';
import { ensureSchema } from '../src/store';
import { keypair, makeD1, nip98Header, regionalRelays, signEvent } from './helpers';

const patron = keypair();
const recipient = keypair();
const operator = keypair();
const url = 'https://performant.tollbooth-dpyc.org/';

/** Colo each object name reports; unknown names report ORD, like the live relay-enam did. */
let colos: Record<string, string | null> = {};
let traceCalls = 0;

beforeEach(() => {
  colos = {};
  traceCalls = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const u = String(input instanceof Request ? input.url : input);
    if (!u.includes('/cdn-cgi/trace')) throw new Error(`unexpected fetch ${u}`);
    traceCalls++;
    const colo = currentColo();
    return new Response(colo === null ? 'fl=1\n' : `fl=1\ncolo=${colo}\nloc=US\n`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// The fake objects probe through global fetch without knowing their own name, so the probe
// records which object is being asked by wrapping the namespace below.
let asking: string | null = null;
function currentColo(): string | null {
  if (asking && asking in colos) return colos[asking];
  return 'ORD';
}

async function setup() {
  const db = makeD1();
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  db.raw.prepare('INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at) VALUES (?, ?, ?, NULL, 0, 0, ?)')
    .run(patron.pk, 1_000_000, 1000, now);
  const relays = regionalRelays(db, { OPERATOR_PUBKEY: operator.pk });
  const ns = relays.env.RELAY_DO;
  const get = ns.get;
  ns.get = (name: string, opts?: unknown) => {
    const stub = get(name, opts);
    return { fetch: async (input: any, init?: any) => { asking = name; try { return await stub.fetch(input, init); } finally { asking = null; } } };
  };
  return { db, relays };
}

const placementRows = (db: any) => db.raw.prepare('SELECT name, version, state, colo FROM relay_placement ORDER BY version').all();

async function manage(env: any, method: string) {
  const body = JSON.stringify({ method, params: [] });
  const res = await worker.fetch(new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/nostr+json+rpc', Authorization: await nip98Header(operator.sk, url, 'POST', body) },
    body,
  }), env);
  return ((await res.json()) as any).result;
}

/** Names of objects that received a WebSocket upgrade, in order. */
function recordUpgrades(relays: ReturnType<typeof regionalRelays>): string[] {
  const seen: string[] = [];
  const ns = relays.env.RELAY_DO;
  const get = ns.get;
  ns.get = (name: string, opts?: unknown) => {
    const stub = get(name, opts);
    return {
      fetch: async (input: any, init?: any) => {
        const req = input instanceof Request ? input : new Request(input, init);
        if (req.headers.get('Upgrade') === 'websocket') {
          seen.push(name);
          return new Response('upgraded', { status: 200 });
        }
        return stub.fetch(req);
      },
    };
  };
  return seen;
}

function wsFrom(cf: Record<string, unknown>): Request {
  const req = new Request(url, { headers: { Upgrade: 'websocket' } });
  Object.defineProperty(req, 'cf', { value: cf });
  return req;
}

describe('colo probe parsing', () => {
  it('reads colo= from a trace body and rejects junk', () => {
    expect(parseTraceColo('fl=1\nh=www.cloudflare.com\ncolo=EWR\nloc=US\n')).toBe('EWR');
    expect(parseTraceColo('colo=ewr')).toBe('EWR');
    expect(parseTraceColo('colo=\n')).toBeNull();
    expect(parseTraceColo('nothing here')).toBeNull();
  });

  it('stores the colo a candidate reports in its own storage', async () => {
    const { db, relays } = await setup();
    colos[candidateName(1)] = 'IAD';
    await runProbe(relays.env);
    // The rejected candidate's storage is deleted; the registry keeps what it reported.
    expect(placementRows(db).find((r: any) => r.name === candidateName(1))).toMatchObject({ colo: 'IAD', state: 'rejected' });
    const next = candidateName(PLACEMENT_MAX_ATTEMPTS + 1);
    colos[next] = 'EWR';
    await runProbe(relays.env);
    expect(await relays.objectFor(next).state.storage.get('placement:colo')).toBe('EWR');
  });
});

describe('adopt or retry', () => {
  it('keeps relay-enam live until a candidate reports EWR, rejecting and retiring the others', async () => {
    const { db, relays } = await setup();
    colos[candidateName(1)] = 'ORD';
    colos[candidateName(2)] = 'IAD';
    colos[candidateName(3)] = 'EWR';
    expect(await regionObjectName(relays.env, 'enam')).toBe('relay-enam');

    const result = await manage(relays.env, 'placement_probe');
    expect(result.outcome).toBe('adopted');
    expect(result.adopted).toBe(candidateName(3));
    expect(result.attempts.map((a: any) => [a.name, a.colo, a.adopted])).toEqual([
      [candidateName(1), 'ORD', false], [candidateName(2), 'IAD', false], [candidateName(3), 'EWR', true],
    ]);
    expect(await regionObjectName(relays.env, 'enam')).toBe(candidateName(3));
    expect(relays.hints.get(candidateName(3))).toBe('enam');

    const rows = placementRows(db);
    expect(rows.find((r: any) => r.name === candidateName(1))).toMatchObject({ state: 'rejected', colo: 'ORD' });
    expect(rows.find((r: any) => r.name === candidateName(2))).toMatchObject({ state: 'rejected', colo: 'IAD' });
    expect(rows.find((r: any) => r.name === candidateName(3))).toMatchObject({ state: 'live', colo: 'EWR' });

    for (const n of [1, 2]) {
      const rejected = relays.objectFor(candidateName(n));
      expect(await rejected.state.storage.getAlarm()).toBeNull();
      expect(await rejected.state.storage.get('placement:retired')).toBe(true);
      expect(await rejected.state.storage.get('metrics:started_at')).toBeUndefined();
    }
  });

  it('stops after the bounded number of attempts and leaves the live object unchanged', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { db, relays } = await setup();
    const result = await manage(relays.env, 'placement_probe');
    expect(result.outcome).toBe('exhausted');
    expect(result.attempts).toHaveLength(PLACEMENT_MAX_ATTEMPTS);
    expect(await regionObjectName(relays.env, 'enam')).toBe('relay-enam');
    expect(placementRows(db).filter((r: any) => r.state === 'rejected')).toHaveLength(PLACEMENT_MAX_ATTEMPTS);

    // A later run continues with fresh versions instead of reusing retired names.
    colos[candidateName(PLACEMENT_MAX_ATTEMPTS + 2)] = 'EWR';
    const again = await manage(relays.env, 'placement_probe');
    expect(again.adopted).toBe(candidateName(PLACEMENT_MAX_ATTEMPTS + 2));
    expect(again.attempts[0].name).toBe(candidateName(PLACEMENT_MAX_ATTEMPTS + 1));
  });

  it('treats an unreadable colo as a rejection, never as EWR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { relays } = await setup();
    for (let n = 1; n <= PLACEMENT_MAX_ATTEMPTS; n++) colos[candidateName(n)] = null;
    const result = await manage(relays.env, 'placement_probe');
    expect(result.outcome).toBe('exhausted');
    expect(result.attempts.every((a: any) => a.colo === null && !a.adopted)).toBe(true);
  });

  it('does nothing when the live eastern object is already pinned to EWR', async () => {
    const { relays } = await setup();
    colos[candidateName(1)] = 'EWR';
    await manage(relays.env, 'placement_probe');
    const before = traceCalls;
    const again = await manage(relays.env, 'placement_probe');
    expect(again.outcome).toBe('already_pinned');
    expect(again.attempts).toEqual([]);
    expect(traceCalls).toBe(before);
  });

  it('lists the placement methods among the supported management methods', async () => {
    const { relays } = await setup();
    const methods = await manage(relays.env, 'supportedmethods');
    expect(methods).toEqual(expect.arrayContaining(['placement_probe', 'placement_status']));
  });
});

describe('cutover from relay-enam', () => {
  it('moves traffic to the adopted object, drains relay-enam, and keeps its queued peer forwards', async () => {
    const { db, relays } = await setup();
    const enam = await relays.join('enam');
    const weur = await relays.join('weur');
    await weur.client.send(['REQ', 'w', { kinds: [1059], '#p': [recipient.pk] }]);

    // A stored event accepted in the east while a peer is down stays queued in relay-enam's outbox.
    relays.failing.add(RELAY_REGIONS_NAME('weur'));
    const queued = signEvent(patron.sk, 1059, [['p', recipient.pk]], 'queued');
    await enam.client.send(['EVENT', queued]);
    await relays.settle();
    expect(enam.state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM peer_outbox').get().n).toBe(1);

    enam.client.ws.close = vi.fn();
    colos[candidateName(1)] = 'EWR';
    const result = await manage(relays.env, 'placement_probe');
    expect(result.outcome).toBe('adopted');

    // Not drained yet: the peer is still down, so relay-enam stays draining with its outbox intact.
    expect(placementRows(db).find((r: any) => r.name === 'relay-enam').state).toBe('draining');
    expect(enam.state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM peer_outbox').get().n).toBe(1);

    // New eastern connections land on the adopted object.
    const upgraded = recordUpgrades(relays);
    await worker.fetch(wsFrom({ colo: 'BTV', continent: 'NA', longitude: '-73.2' }), relays.env);
    expect(upgraded).toEqual([candidateName(1)]);
    const adopted = relays.objectFor(candidateName(1));
    expect(await adopted.state.storage.get('region')).toBe('enam');

    // The old socket is told to reconnect, and cannot publish on the replaced object.
    await enam.relay.webSocketMessage(enam.client.ws, JSON.stringify(['EVENT', signEvent(patron.sk, 1059, [['p', recipient.pk]], 'late')]));
    expect(enam.client.ws.close).toHaveBeenCalledWith(1012, expect.stringMatching(/reconnect/));

    // Peer recovers: the drain (alarm or status check) delivers the queued event, then retires relay-enam.
    relays.failing.clear();
    enam.state.sockets.splice(0, enam.state.sockets.length);
    await enam.relay.alarm();
    const status = await manage(relays.env, 'placement_status');
    expect(enam.state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM peer_outbox').get().n).toBe(0);
    expect(weur.state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(queued.id).n).toBe(1);
    expect(placementRows(db).find((r: any) => r.name === 'relay-enam').state).toBe('retired');
    expect(status.live).toBe(candidateName(1));
  });

  it('gives the adopted object every event relay-enam archived before the switch', async () => {
    const { relays } = await setup();
    const enam = await relays.join('enam');
    const stored = signEvent(patron.sk, 1059, [['p', recipient.pk]], 'before');
    await enam.client.send(['EVENT', stored]);
    await relays.settle();
    colos[candidateName(1)] = 'EWR';
    await manage(relays.env, 'placement_probe');
    const adopted = relays.objectFor(candidateName(1));
    expect(adopted.state.storage.sql.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE id = ?').get(stored.id).n).toBe(1);
  });
});

function RELAY_REGIONS_NAME(region: 'weur') {
  return `relay-${region}`;
}

describe('colo routing', () => {
  it.each([
    ['EWR', 'enam'], ['BOS', 'enam'], ['BTV', 'enam'], ['YUL', 'enam'], ['IAD', 'enam'], ['MIA', 'enam'], ['bos', 'enam'],
  ])('edge %s routes east', (colo, region) => {
    expect(regionFor({ colo, continent: 'NA', longitude: '-118' } as any)).toBe(region);
  });

  it.each([
    ['SJC', { continent: 'NA', longitude: '-121.9' }, 'wnam'],
    ['ORD', { continent: 'NA', longitude: '-87.9' }, 'enam'],
    ['LHR', { continent: 'EU', longitude: '-0.4' }, 'weur'],
    ['NRT', { continent: 'AS', longitude: '140.4' }, 'apac'],
  ] as const)('edge %s falls back to the continent rules', (colo, cf, region) => {
    expect(regionFor({ colo, ...cf } as any)).toBe(region);
  });

  it('routes a Northeast WebSocket to the adopted eastern object', async () => {
    const { relays } = await setup();
    colos[candidateName(1)] = 'EWR';
    await manage(relays.env, 'placement_probe');
    const upgraded = recordUpgrades(relays);
    await worker.fetch(wsFrom({ colo: 'YUL', continent: 'NA', longitude: '-73.6' }), relays.env);
    await worker.fetch(wsFrom({ colo: 'SJC', continent: 'NA', longitude: '-121.9' }), relays.env);
    expect(upgraded).toEqual([candidateName(1), 'relay-wnam']);
  });
});

describe('drift detection', () => {
  it('reports where relay-enam runs before any adoption, without calling it drift', async () => {
    const { relays } = await setup();
    const status = await manage(relays.env, 'placement_status');
    expect(status).toMatchObject({ live: 'relay-enam', pinned: false, colo: 'ORD', target: EASTERN_TARGET_COLO, drift: false });
  });

  it('flags an adopted object that no longer reports EWR, in status, metrics and the daily cron', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { relays } = await setup();
    colos[candidateName(1)] = 'EWR';
    await manage(relays.env, 'placement_probe');
    expect(await manage(relays.env, 'placement_status')).toMatchObject({ live: candidateName(1), pinned: true, colo: 'EWR', drift: false });

    colos[candidateName(1)] = 'ORD';
    const status = await manage(relays.env, 'placement_status');
    expect(status).toMatchObject({ pinned: true, colo: 'ORD', drift: true });
    expect(errors.mock.calls.some(c => String(c[0]).includes('DRIFT'))).toBe(true);

    const metrics = await manage(relays.env, 'relay_metrics');
    expect(metrics.placement).toMatchObject({ live: candidateName(1), drift: true });

    await worker.scheduled({} as any, relays.env);

    // Drift lets the probe run again and adopt a fresh EWR candidate; the drifted one drains.
    colos[candidateName(2)] = 'EWR';
    const rerun = await manage(relays.env, 'placement_probe');
    expect(rerun.adopted).toBe(candidateName(2));
  });
});

