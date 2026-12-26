// Accept-latency samples and relay counters, reported by relay_metrics.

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
}

export class RelayMetrics {
  private samples: number[] = [];
  private next = 0;
  counters: Counters = { accepted: 0, billed: 0, inbound_unbilled: 0, rejected: 0 };

  constructor(private readonly capacity = 2048) {}

  recordLatency(ms: number): void {
    if (this.samples.length < this.capacity) this.samples.push(ms);
    else {
      this.samples[this.next] = ms;
      this.next = (this.next + 1) % this.capacity;
    }
  }

  latency(): { samples: number; p50_ms: number | null; p95_ms: number | null } {
    const round = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
    return { samples: this.samples.length, p50_ms: round(percentile(this.samples, 50)), p95_ms: round(percentile(this.samples, 95)) };
  }
}
