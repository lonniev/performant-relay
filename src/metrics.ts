// Accept-latency samples and relay counters, reported by relay_metrics, and the merge of every
// regional RelayDO's snapshot into the one relay-wide view the management API returns.

export function percentile(samples: readonly number[], p: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

export interface Counters {
  accepted: number;
  billed: number;
  inbound_unbilled: number;
  rejected: number;
  /** Events accepted by another region and delivered here; never billed or archived here. */
  relayed_in: number;
}

export const ZERO_COUNTERS: Readonly<Counters> = { accepted: 0, billed: 0, inbound_unbilled: 0, rejected: 0, relayed_in: 0 };

export interface LatencySummary { samples: number; p50_ms: number | null; p95_ms: number | null }

export function summarizeLatency(samples: readonly number[]): LatencySummary {
  const round = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
  return { samples: samples.length, p50_ms: round(percentile(samples, 50)), p95_ms: round(percentile(samples, 95)) };
}

export class RelayMetrics {
  private samples: number[] = [];
  private next = 0;
  counters: Counters = { ...ZERO_COUNTERS };

  constructor(private readonly capacity = 2048) {}

  /** Restore persisted counters; counters added since they were saved start at zero. */
  restore(saved: Partial<Counters>): void {
    this.counters = { ...ZERO_COUNTERS, ...saved };
  }

  recordLatency(ms: number): void {
    if (this.samples.length < this.capacity) this.samples.push(ms);
    else {
      this.samples[this.next] = ms;
      this.next = (this.next + 1) % this.capacity;
    }
  }

  latencySamples(): number[] {
    return [...this.samples];
  }

  latency(): LatencySummary {
    return summarizeLatency(this.samples);
  }
}

/** One regional RelayDO's internal metrics snapshot. */
export interface RegionSnapshot {
  region: string | null;
  started_at: number | null;
  uptime_seconds: number | null;
  active_sockets: number;
  accept_latency: LatencySummary;
  accept_latency_samples: number[];
  events: Counters;
  pending_usage: Record<string, number>;
  msats_per_event: number;
  hot_events: number;
  peer_pending: number;
}

/**
 * Relay-wide metrics: sockets, counters and pending usage are summed; latency percentiles are
 * computed over every region's samples; uptime is the oldest region's. Each region also reports
 * on its own, and an unreachable region is listed with its error instead of failing the call.
 */
export function aggregateRegions(results: ReadonlyMap<string, PromiseSettledResult<RegionSnapshot>>) {
  const ok: RegionSnapshot[] = [];
  const regions: Record<string, unknown> = {};
  for (const [region, result] of results) {
    if (result.status === 'rejected') {
      regions[region] = { error: String(result.reason?.message ?? result.reason) };
      continue;
    }
    const s = result.value;
    ok.push(s);
    regions[region] = {
      active_sockets: s.active_sockets, accept_latency: s.accept_latency, events: s.events,
      hot_events: s.hot_events, peer_pending: s.peer_pending, uptime_seconds: s.uptime_seconds,
    };
  }
  const events = { ...ZERO_COUNTERS };
  const pending: Record<string, number> = {};
  for (const s of ok) {
    for (const key of Object.keys(events) as (keyof Counters)[]) events[key] += s.events[key] ?? 0;
    for (const [patron, n] of Object.entries(s.pending_usage)) pending[patron] = (pending[patron] ?? 0) + n;
  }
  const started = ok.map(s => s.started_at).filter((v): v is number => v !== null);
  const uptimes = ok.map(s => s.uptime_seconds).filter((v): v is number => v !== null);
  return {
    started_at: started.length > 0 ? Math.min(...started) : null,
    uptime_seconds: uptimes.length > 0 ? Math.max(...uptimes) : null,
    active_sockets: ok.reduce((a, s) => a + s.active_sockets, 0),
    accept_latency: summarizeLatency(ok.flatMap(s => s.accept_latency_samples)),
    events,
    pending_usage: pending,
    msats_per_event: ok[0]?.msats_per_event ?? null,
    hot_events: ok.length > 0 ? Math.max(...ok.map(s => s.hot_events)) : null,
    regions,
  };
}
