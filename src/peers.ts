// Cross-region fan-out. The region that accepts an event forwards it to every peer region once
// (a full mesh, so a received event is never forwarded again and cannot loop). Stored kinds wait
// in the SQLite peer outbox until each peer acknowledges them, so a failed forward is retried by
// the next flush or the DO alarm. Ephemeral kinds are never written to storage: they wait in memory
// and are retried for EPHEMERAL_FORWARD_TTL_MS, then dropped, like any live-only Nostr delivery.
import { EPHEMERAL_FORWARD_TTL_MS, PEER_BATCH_LIMIT, isEphemeralKind, type RelayRegion } from './config';
import type { HotEventStore, PeerOutboxRow } from './hot-store';
import type { NostrEvent } from './types';

/** Delivers a batch to one peer; resolves only when the peer has accepted it. */
export type PeerSend = (peer: RelayRegion, events: NostrEvent[]) => Promise<void>;

interface EphemeralEntry { event: NostrEvent; at: number; peers: Set<RelayRegion> }

export class PeerForwarder {
  private ephemeral: EphemeralEntry[] = [];
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly hot: HotEventStore,
    private readonly send: PeerSend,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Queue an accepted event for its peers. Synchronous, so a stored event is durable before OK is sent. */
  enqueue(event: NostrEvent, peers: readonly RelayRegion[]): void {
    if (peers.length === 0) return;
    if (isEphemeralKind(event.kind)) this.ephemeral.push({ event, at: this.now(), peers: new Set(peers) });
    else this.hot.enqueuePeers(peers, event);
  }

  /** Events still waiting for at least one peer. */
  pending(): number {
    return this.hot.peerOutboxSize() + this.ephemeral.length;
  }

  /**
   * Drain the queues to `peers`, every peer concurrently. One drain runs at a time; a caller
   * arriving mid-drain joins it, and the drain picks up its event. Never rejects.
   */
  flush(peers: readonly RelayRegion[]): Promise<void> {
    if (this.inflight) return this.inflight;
    const task = Promise.resolve().then(() => this.drain(peers));
    this.inflight = task;
    return task;
  }

  private async drain(peers: readonly RelayRegion[]): Promise<void> {
    const down = new Set<RelayRegion>();
    for (;;) {
      this.dropExpiredEphemeral();
      const batches = peers.filter(p => !down.has(p)).map(peer => {
        const rows = this.hot.peekPeerOutbox(peer, PEER_BATCH_LIMIT);
        const live = this.ephemeral.filter(e => e.peers.has(peer)).slice(0, PEER_BATCH_LIMIT - rows.length);
        return { peer, rows, live };
      }).filter(b => b.rows.length + b.live.length > 0);
      if (batches.length === 0) {
        this.inflight = null;
        return;
      }
      const results = await Promise.allSettled(batches.map(b => this.send(b.peer, [...b.rows.map(r => r.event), ...b.live.map(e => e.event)])));
      const taken = new Map<number, { row: PeerOutboxRow; by: Set<string> }>();
      batches.forEach((b, i) => {
        const result = results[i];
        for (const row of b.rows) if (!taken.has(row.seq)) taken.set(row.seq, { row, by: new Set() });
        if (result.status === 'rejected') {
          down.add(b.peer);
          console.error(`peer forward to ${b.peer} failed; will retry:`, result.reason);
          return;
        }
        for (const row of b.rows) taken.get(row.seq)!.by.add(b.peer);
        for (const e of b.live) e.peers.delete(b.peer);
      });
      this.hot.settlePeerOutbox([...taken.values()]
        .filter(({ by }) => by.size > 0)
        .map(({ row, by }) => ({ seq: row.seq, remaining: row.peers.filter(p => !by.has(p)) })));
      this.ephemeral = this.ephemeral.filter(e => e.peers.size > 0);
    }
  }

  private dropExpiredEphemeral(): void {
    const cutoff = this.now() - EPHEMERAL_FORWARD_TTL_MS;
    this.ephemeral = this.ephemeral.filter(e => e.at > cutoff);
  }
}
