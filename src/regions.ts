// Regional RelayDO addressing: pick a client's region from request.cf, reach a region's object,
// and run one internal call against every region (cron, metrics).
import {
  DEFAULT_RELAY_REGION, REGION_ROUTES, RELAY_REGIONS, RELAY_REGION_HEADER, type RelayRegion,
} from './config';
import type { Env } from './types';

export const ALL_REGIONS = Object.keys(RELAY_REGIONS) as RelayRegion[];

export function isRelayRegion(value: unknown): value is RelayRegion {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(RELAY_REGIONS, value);
}

/** Nearest region for an edge request, from its continent and longitude. */
export function regionFor(cf: Partial<Pick<IncomingRequestCfProperties, 'continent' | 'longitude'>> | undefined): RelayRegion {
  const continent = cf?.continent?.toUpperCase() ?? '';
  const lon = cf?.longitude ? Number(cf.longitude) : NaN;
  for (const rule of REGION_ROUTES) {
    if (rule.continent !== continent) continue;
    const bounded = rule.minLon !== undefined || rule.maxLon !== undefined;
    if (bounded && !Number.isFinite(lon)) continue;
    if (rule.minLon !== undefined && lon < rule.minLon) continue;
    if (rule.maxLon !== undefined && lon >= rule.maxLon) continue;
    return rule.region;
  }
  return DEFAULT_RELAY_REGION;
}

/** Every region except `self`. */
export function peersOf(self: RelayRegion): RelayRegion[] {
  return ALL_REGIONS.filter(r => r !== self);
}

export function regionStub(env: Env, region: RelayRegion): DurableObjectStub {
  const { name, locationHint } = RELAY_REGIONS[region];
  return env.RELAY_DO.get(env.RELAY_DO.idFromName(name), { locationHint });
}

/**
 * Send a request to a region's object, stamped with that region so the object knows who it is.
 * The Worker overwrites any client-supplied copy of the header.
 */
export function regionFetch(env: Env, region: RelayRegion, input: Request | string, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  request.headers.set(RELAY_REGION_HEADER, region);
  return regionStub(env, region).fetch(request);
}

/** Run `fn` against every region concurrently; one region failing does not fail the others. */
export async function eachRegion<T>(fn: (region: RelayRegion) => Promise<T>): Promise<Map<RelayRegion, PromiseSettledResult<T>>> {
  const settled = await Promise.allSettled(ALL_REGIONS.map(fn));
  return new Map(ALL_REGIONS.map((r, i) => [r, settled[i]]));
}
