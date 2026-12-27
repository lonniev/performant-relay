// PerformantRelay data plane: wss://performant.tollbooth-dpyc.org
// Routes each WebSocket client to its nearest regional RelayDO, serves NIP-11, and hosts the
// operator NIP-86 management API. No apex or NIP-05 duties.
import { CONSOLE_URL, RELAY_HOST, RELAY_VERSION, resolveConfig } from './config';
import { RelayDO, INTERNAL_FLUSH_PATH, INTERNAL_METRICS_PATH, INTERNAL_PRUNE_PATH } from './durable-object';
import { pruneLeaderboard } from './leaderboard';
import { checkPlacement, runProbe, type DriftReport } from './placement';
import { handleManagement, isManagementRequest, managementPreflight } from './management';
import { aggregateRegions, type RegionSnapshot } from './metrics';
import { eachRegion, regionFetch, regionFor } from './regions';
import { ensureSchema, pruneEvents } from './store';
import type { Env } from './types';

export { RelayDO };

const NIP11_CACHE_CONTROL = 'public, max-age=300, s-maxage=300';

/** GET an internal path on every regional object; a failing region is reported, not thrown. */
function eachRegionCall<T>(env: Env, path: string): Promise<Map<string, PromiseSettledResult<T>>> {
  return eachRegion(async region => {
    const res = await regionFetch(env, region, `https://relay-do${path}`);
    if (!res.ok) throw new Error(`${region} ${path} answered ${res.status}`);
    return await res.json<T>();
  });
}

async function relayMetrics(env: Env) {
  const regions = aggregateRegions(await eachRegionCall<RegionSnapshot>(env, INTERNAL_METRICS_PATH));
  let placement: DriftReport | { error: string };
  try {
    placement = await checkPlacement(env);
  } catch (error: any) {
    placement = { error: String(error?.message ?? error) };
  }
  return { ...regions, placement };
}

function logFailures(what: string, results: Map<string, PromiseSettledResult<unknown>>): void {
  for (const [region, r] of results) if (r.status === 'rejected') console.error(`${what} failed in ${region}:`, r.reason);
}

function relayInfo(env: Env) {
  const cfg = resolveConfig(env);
  return {
    name: 'PerformantRelay',
    description: `Managed, zero-spam Nostr protocol bus for machine-to-machine protocols (NIP-47 NWC, NIP-46 remote signing, NIP-59 gift wraps / Secure Courier, NIP-90 DVMs). Writes require a funded pubkey or a registered child key; counterparty replies to funded recipients are accepted unbilled. Purchase relay usage (a 100-sat trial tranche is enough to start) at ${CONSOLE_URL}.`,
    contact: 'lonnie-patron@tollbooth-dpyc.org',
    supported_nips: [1, 9, 11, 40, ...(cfg.authRequired ? [42] : []), 59, 86],
    software: 'https://github.com/lonniev/performant-relay',
    version: RELAY_VERSION,
    limitation: {
      auth_required: cfg.authRequired,
      payment_required: true,
      restricted_writes: true,
      max_limit: 500,
    },
  };
}

const LANDING = `PerformantRelay — wss://${RELAY_HOST}

A Nostr protocol bus for machine-to-machine protocols. Not a social relay.
Join or top up: ${CONSOLE_URL}
`;

function nip11CacheKey(request: Request): Request {
  const url = new URL(request.url);
  return new Request(`${url.origin}/`, { method: 'GET', headers: { Accept: 'application/nostr+json' } });
}

function nip11Headers(): HeadersInit {
  return {
    'Content-Type': 'application/nostr+json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': NIP11_CACHE_CONTROL,
    Vary: 'Accept',
  };
}

async function serveNip11(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = nip11CacheKey(request);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const response = new Response(JSON.stringify(relayInfo(env)), { headers: nip11Headers() });
  if (cache) {
    const put = cache.put(key, response.clone());
    if (ctx) ctx.waitUntil(put);
    else await put;
  }
  return response;
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname !== '/') return new Response('Not found', { status: 404 });

      if (request.method === 'OPTIONS' && request.headers.has('Access-Control-Request-Method')) return managementPreflight();
      if (request.method === 'POST' && isManagementRequest(request)) {
        return await handleManagement(request, env, {
          relayMetrics: () => relayMetrics(env),
          placementProbe: () => runProbe(env),
          placementStatus: () => checkPlacement(env),
        });
      }
      if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
        return await regionFetch(env, regionFor(request.cf as IncomingRequestCfProperties | undefined), request);
      }
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      if ((request.headers.get('Accept') || '').includes('application/nostr+json')) {
        return await serveNip11(request, env, ctx);
      }
      return new Response(LANDING, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    } catch (error) {
      console.error('fetch failed:', error);
      return new Response('Internal Server Error', { status: 500 });
    }
  },

  /** Daily retention in every region: NIP-40 expirations, then per-kind age limits, then the leaderboard. Also flushes pending usage. */
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    await ensureSchema(env.RELAY_DATABASE);
    logFailures('pre-prune flush', await eachRegionCall(env, INTERNAL_FLUSH_PATH));
    logFailures('hot-store prune', await eachRegionCall(env, INTERNAL_PRUNE_PATH));
    const result = await pruneEvents(env.RELAY_DATABASE, resolveConfig(env).retentionSeconds);
    console.log(`retention prune: ${result.expired} expired (NIP-40), ${result.byAge} past retention`);
    try {
      await pruneLeaderboard(env.RELAY_DATABASE, Math.floor(Date.now() / 1000));
    } catch (error) {
      console.error('leaderboard prune failed:', error);
    }
    try {
      const placement = await checkPlacement(env);
      console.log(`eastern placement: ${placement.live} in ${placement.colo ?? 'unknown'}, pinned=${placement.pinned}, drift=${placement.drift}`);
    } catch (error) {
      console.error('eastern placement check failed:', error);
    }
  },
};
