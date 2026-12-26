// Batched credit metering.
//
// Billed events increment per-patron deltas in DO memory, mirrored to DO storage so a
// hibernation or eviction loses nothing. Deltas are flushed to D1 on the DO alarm
// (every flushIntervalMs) or when the pending total reaches flushThreshold.
import { applyUsage } from './accounts';

const PENDING_KEY = 'metering:pending';

export class CreditMeter {
  private pending: Record<string, number> = {};
  private loaded = false;
  private flushing: Promise<void> | null = null;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly db: D1Database,
    private readonly msatsPerEvent: number,
    private readonly threshold: number,
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.pending = (await this.storage.get<Record<string, number>>(PENDING_KEY)) ?? {};
    this.loaded = true;
  }

  pendingFor(patron: string): number {
    return this.pending[patron] ?? 0;
  }

  totalPending(): number {
    return Object.values(this.pending).reduce((a, b) => a + b, 0);
  }

  snapshot(): Record<string, number> {
    return { ...this.pending };
  }

  /** Record one billed event and persist the delta before the OK is sent. */
  async record(patron: string): Promise<boolean> {
    await this.load();
    this.pending[patron] = (this.pending[patron] ?? 0) + 1;
    await this.storage.put(PENDING_KEY, this.pending);
    return this.totalPending() >= this.threshold;
  }

  /** Write pending deltas to D1. Deltas recorded during the write are kept for the next flush. */
  async flush(nowSeconds = Math.floor(Date.now() / 1000)): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      await this.load();
      const batch = { ...this.pending };
      if (this.totalPending() === 0) return;
      await applyUsage(this.db, batch, this.msatsPerEvent, nowSeconds);
      for (const [patron, n] of Object.entries(batch)) {
        const left = (this.pending[patron] ?? 0) - n;
        if (left > 0) this.pending[patron] = left;
        else delete this.pending[patron];
      }
      await this.storage.put(PENDING_KEY, this.pending);
    })().finally(() => { this.flushing = null; });
    return this.flushing;
  }
}
