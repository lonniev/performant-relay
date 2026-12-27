// RelayDO: one hibernatable Durable Object per region terminates that region's WebSockets.
// Idle hibernated sockets cost no duration; subscriptions survive hibernation in the
// WebSocket attachment when they fit, otherwise in DO storage. The region that accepts an
// event admits, bills, stores and archives it, then forwards it to the peer regions, which
// only store it in their hot store (stored kinds) and deliver it to their own subscribers.
import {
  AUTH_TIMEOUT_MS, DELETION_KIND, EVENT_RATE_LIMIT, GIFT_WRAP_KIND, MAX_QUERY_LIMIT, MSG_KIND_NOT_ALLOWED,
  RELAY_REGION_HEADER, REQ_RATE_LIMIT, WS_ATTACHMENT_LIMIT_BYTES, expirationOf, isEphemeralKind, isProtocolKind,
  perMs, resolveConfig, type RelayConfig, type RelayRegion,
} from './config';
import { verifyEventSignature } from './crypto';
import { RateLimiter, type Env, type NostrEvent, type NostrFilter, type WebSocketSession } from './types';
import { applyDeletion, pruneEvents, saveEvent, withD1Schema } from './store';
import { HotEventStore } from './hot-store';
import { AdmissionControl } from './admission';
import { CreditMeter } from './metering';
import { RelayMetrics, type Counters, type RegionSnapshot } from './metrics';
import { PeerForwarder } from './peers';
import type { DrainReport } from './placement';
import { isRelayRegion, peersOf, regionFetch } from './regions';
import {
  INTERNAL_DRAIN_PATH, INTERNAL_PLACEMENT_PATH, INTERNAL_REHYDRATE_PATH, INTERNAL_RETIRE_PATH, probeColo,
} from './placement';

interface SessionAttachment {
  sessionId: string;
  bookmark: string;
  host: string;
  authenticatedPubkeys?: string[];
  challenge?: string;
  ip?: string;
  subscriptions?: Record<string, NostrFilter[]>;
  subsInStorage?: boolean;
}

const STARTED_KEY = 'metrics:started_at';
const COUNTERS_KEY = 'metrics:counters';
const REGION_KEY = 'region';
const COLO_KEY = 'placement:colo';
const DRAINING_KEY = 'placement:draining';
const RETIRED_KEY = 'placement:retired';
export const MOVED_CLOSE_REASON = 'eastern relay moved to Newark; reconnect';
export const RETIRED_CLOSE_REASON = 'relay moved to regional objects; reconnect';
const EPHEMERAL_DEDUPE_MS = 5 * 60_000;

export const INTERNAL_METRICS_PATH = '/internal/metrics';
export const INTERNAL_FLUSH_PATH = '/internal/flush';
export const INTERNAL_PRUNE_PATH = '/internal/prune';
/** Peer regions POST accepted events here. Reachable only through a DO stub, never from the Worker's public routes. */
export const INTERNAL_PEER_EVENTS_PATH = '/internal/peer-events';

export class RelayDO implements DurableObject {
  private sessions = new Map<string, WebSocketSession>();
  private seenEphemeral = new Map<string, number>();
  private readonly config: RelayConfig;
  private readonly admission: AdmissionControl;
  private readonly meter: CreditMeter;
  private readonly metrics = new RelayMetrics();
  private readonly hot: HotEventStore;
  private readonly peers: PeerForwarder;
  /** This object's region, learned from the Worker's header and kept in storage; null for the retired singleton. */
  private region: RelayRegion | null = null;
  private startedAt: number | null = null;
  private countersLoaded = false;
  /** Colo this object reported for itself, kept in storage. */
  private colo: string | null = null;
  /** A replaced eastern object: flushes its outboxes, then closes its sockets. */
  private draining = false;
  /** A rejected candidate: refuses everything and holds no storage. */
  private retired = false;
  private hydrating: Promise<void> | null = null;
  private archiving: Promise<void> | null = null;
  private ready: Promise<void>;

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {
    this.config = resolveConfig(env);
    this.meter = new CreditMeter(state.storage, env.RELAY_DATABASE, this.config.msatsPerEvent, this.config.flushThreshold);
    this.admission = new AdmissionControl(env.RELAY_DATABASE, this.config, p => this.meter.pendingFor(p));
    this.hot = new HotEventStore(state.storage);
    this.hot.init();
    this.peers = new PeerForwarder(this.hot, (peer, events) => this.sendToPeer(peer, events));
    this.ready = state.blockConcurrencyWhile(async () => {
      await this.meter.load();
      this.startedAt = (await state.storage.get<number>(STARTED_KEY)) ?? null;
      if (this.startedAt === null) {
        this.startedAt = Date.now();
        await state.storage.put(STARTED_KEY, this.startedAt);
      }
      const counters = await state.storage.get<Partial<Counters>>(COUNTERS_KEY);
      if (counters) this.metrics.restore(counters);
      const region = await state.storage.get<string>(REGION_KEY);
      if (isRelayRegion(region)) this.region = region;
      this.colo = (await state.storage.get<string>(COLO_KEY)) ?? null;
      this.draining = (await state.storage.get<boolean>(DRAINING_KEY)) === true;
      this.retired = (await state.storage.get<boolean>(RETIRED_KEY)) === true;
      this.countersLoaded = true;
      if (this.retired) return;
      await this.hydrateHotStore();
      await this.restoreSessions();
    });
  }

  // -----------------------------------------------------------------------
  // HTTP entry: WebSocket upgrade, internal metrics/flush/prune from the Worker, peer events
  // -----------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname === INTERNAL_RETIRE_PATH && request.method === 'POST') {
      // Only a candidate that never served traffic may be wiped.
      if (this.draining || this.state.getWebSockets().length > 0 || this.hot.outboxSize() > 0 || this.peers.pending() > 0 || this.meter.totalPending() > 0) {
        return new Response('refusing to retire an object that has served traffic', { status: 409 });
      }
      return Response.json(await this.retire());
    }
    if (this.retired) return new Response('retired candidate', { status: 410 });
    await this.learnRegion(request.headers.get(RELAY_REGION_HEADER));
    if (url.pathname === INTERNAL_PLACEMENT_PATH) return Response.json({ colo: await this.reportColo() });
    if (url.pathname === INTERNAL_REHYDRATE_PATH && request.method === 'POST') {
      this.hot.markUnhydrated();
      await this.hydrateHotStore();
      return Response.json({ hot_events: this.hot.countEvents() });
    }
    if (url.pathname === INTERNAL_DRAIN_PATH && request.method === 'POST') {
      return Response.json(await this.drain(url.searchParams.get('prepare') !== '1'));
    }
    if (url.pathname === INTERNAL_PEER_EVENTS_PATH && request.method === 'POST') {
      const body = await request.json<{ events?: NostrEvent[] }>();
      const relayed = await this.receivePeerEvents(Array.isArray(body.events) ? body.events : []);
      return Response.json({ relayed });
    }
    if (url.pathname === INTERNAL_METRICS_PATH) return Response.json(await this.metricsSnapshot());
    if (url.pathname === INTERNAL_FLUSH_PATH) {
      await this.flushMeter();
      await this.flushArchive();
      await this.flushPeers();
      return Response.json({ flushed: true, pending: this.meter.snapshot() });
    }
    if (url.pathname === INTERNAL_PRUNE_PATH) {
      const result = this.hot.pruneEvents(this.config.retentionSeconds);
      this.deferArchive({ op: 'prune', nowSeconds: Math.floor(Date.now() / 1000) });
      return Response.json(result);
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected Upgrade: websocket', { status: 426 });
    if (this.draining) return new Response('relay moved; reconnect', { status: 503 });

    const [client, server] = Object.values(new WebSocketPair());
    const session: WebSocketSession = {
      id: crypto.randomUUID(),
      webSocket: server,
      subscriptions: new Map(),
      eventRateLimiter: new RateLimiter(perMs(EVENT_RATE_LIMIT.perMinute), EVENT_RATE_LIMIT.burst),
      reqRateLimiter: new RateLimiter(perMs(REQ_RATE_LIMIT.perMinute), REQ_RATE_LIMIT.burst),
      bookmark: 'first-unconstrained',
      host: request.headers.get('host') || url.host,
      challenge: this.config.authRequired ? randomChallenge() : undefined,
      authenticatedPubkeys: new Set(),
      ip: request.headers.get('CF-Connecting-IP') || 'unknown',
    };
    this.sessions.set(session.id, session);
    server.serializeAttachment(this.attachmentOf(session));
    this.state.acceptWebSocket(server);
    if (session.challenge) server.send(JSON.stringify(['AUTH', session.challenge]));
    await this.ensureAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Periodic flush of batched usage to D1, hot-store prune, and archive retry. */
  async alarm(): Promise<void> {
    await this.ready;
    if (this.retired) {
      await this.state.storage.deleteAlarm();
      return;
    }
    await this.flushMeter();
    await this.persistCounters();
    const pruned = this.hot.pruneEvents(this.config.retentionSeconds);
    if (pruned.expired + pruned.byAge > 0) {
      this.hot.enqueue({ op: 'prune', nowSeconds: Math.floor(Date.now() / 1000) });
    }
    await this.flushArchive();
    await this.flushPeers();
    this.closeIfRetired();
    if (this.draining) {
      await this.drain(true);
      return;
    }
    if (this.state.getWebSockets().length > 0 || this.meter.totalPending() > 0 || this.hot.outboxSize() > 0 || this.peers.pending() > 0) {
      await this.state.storage.setAlarm(Date.now() + this.config.flushIntervalMs);
    }
  }

  private async ensureAlarm(): Promise<void> {
    if ((await this.state.storage.getAlarm()) === null) {
      await this.state.storage.setAlarm(Date.now() + this.config.flushIntervalMs);
    }
  }

  private async flushMeter(): Promise<void> {
    try {
      await this.meter.flush();
      this.admission.invalidate();
    } catch (error) {
      console.error('metering flush failed; deltas kept for the next flush:', error);
    }
  }

  private async persistCounters(): Promise<void> {
    if (this.countersLoaded) await this.state.storage.put(COUNTERS_KEY, this.metrics.counters);
  }

  private async metricsSnapshot(): Promise<RegionSnapshot> {
    const now = Date.now();
    return {
      region: this.region,
      started_at: this.startedAt === null ? null : Math.floor(this.startedAt / 1000),
      uptime_seconds: this.startedAt === null ? null : Math.floor((now - this.startedAt) / 1000),
      active_sockets: this.state.getWebSockets().length,
      accept_latency: this.metrics.latency(),
      accept_latency_samples: this.metrics.latencySamples(),
      events: { ...this.metrics.counters },
      pending_usage: this.meter.snapshot(),
      msats_per_event: this.config.msatsPerEvent,
      hot_events: this.hot.countEvents(),
      peer_pending: this.peers.pending(),
    };
  }

  // -----------------------------------------------------------------------
  // Placement: colo probe, drain of a replaced eastern object, retirement of a rejected candidate
  // -----------------------------------------------------------------------

  private async reportColo(): Promise<string | null> {
    const colo = await probeColo();
    if (colo && colo !== this.colo) {
      this.colo = colo;
      await this.state.storage.put(COLO_KEY, colo);
    }
    return colo ?? this.colo;
  }

  private pendingWork(): { pending_usage: number; archive_pending: number; peer_pending: number } {
    return {
      pending_usage: this.meter.totalPending(),
      archive_pending: this.hot.outboxSize(),
      peer_pending: this.peers.pending(),
    };
  }

  /**
   * Flush usage, the D1 archive and the peer outbox. With `close`, this object is being replaced:
   * it stops accepting sockets and messages, and once nothing is pending it closes its sockets
   * (1012) so clients reconnect through the Worker to the live eastern object. Work still pending
   * keeps the alarm running, so nothing queued is dropped.
   */
  private async drain(close: boolean): Promise<DrainReport> {
    if (close && !this.draining) {
      this.draining = true;
      await this.state.storage.put(DRAINING_KEY, true);
    }
    await this.flushMeter();
    await this.flushArchive();
    await this.flushPeers();
    const pending = this.pendingWork();
    const flushed = pending.pending_usage + pending.archive_pending + pending.peer_pending === 0;
    if (this.draining && flushed) this.closeSockets(MOVED_CLOSE_REASON);
    const active = this.state.getWebSockets().length;
    if (this.draining && !(flushed && active === 0)) await this.ensureAlarm();
    if (this.draining && flushed && active === 0) await this.state.storage.deleteAlarm();
    return { drained: this.draining && flushed && active === 0, ...pending, active_sockets: active };
  }

  /** A rejected candidate: close sockets, stop the alarm, and delete all storage. */
  private async retire(): Promise<{ retired: true }> {
    this.closeSockets(MOVED_CLOSE_REASON);
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    this.retired = true;
    this.draining = false;
    this.colo = null;
    await this.state.storage.put(RETIRED_KEY, true);
    return { retired: true };
  }

  private closeSockets(reason: string): void {
    for (const ws of this.state.getWebSockets()) {
      try { ws.close(1012, reason); } catch (error) { console.error('socket close failed:', error); }
    }
  }

  // -----------------------------------------------------------------------
  // Regions and peer fan-out
  // -----------------------------------------------------------------------

  private async learnRegion(header: string | null): Promise<void> {
    if (!isRelayRegion(header) || header === this.region) return;
    this.region = header;
    await this.state.storage.put(REGION_KEY, header);
  }

  /**
   * An object never stamped with a region is the retired singleton. Hibernated sockets survive a
   * deploy, so once its usage and archive are flushed it closes them (1012, service restart) and
   * clients reconnect through the Worker to their regional object.
   */
  private closeIfRetired(): void {
    if (this.region !== null) return;
    for (const ws of this.state.getWebSockets()) {
      try { ws.close(1012, RETIRED_CLOSE_REASON); } catch (error) { console.error('retired socket close failed:', error); }
    }
  }

  private peerRegions(): RelayRegion[] {
    return this.region === null ? [] : peersOf(this.region);
  }

  private flushPeers(): Promise<void> {
    return this.peers.flush(this.peerRegions());
  }

  private async sendToPeer(peer: RelayRegion, events: NostrEvent[]): Promise<void> {
    const res = await regionFetch(this.env, peer, `https://relay-do${INTERNAL_PEER_EVENTS_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    });
    if (!res.ok) throw new Error(`peer ${peer} answered ${res.status}`);
  }

  /** Forward an accepted event to every peer after the local broadcast, without holding up the OK. */
  private forwardToPeers(event: NostrEvent): void {
    const peers = this.peerRegions();
    if (peers.length === 0) return;
    this.peers.enqueue(event, peers);
    this.defer(this.peers.flush(peers).then(() => (this.peers.pending() > 0 ? this.ensureAlarm() : undefined)));
  }

  /**
   * Events another region already admitted and billed: no admission, billing, archive or
   * re-forwarding here. Stored kinds go into this hot store (a duplicate is skipped, so a retried
   * batch is not delivered twice); ephemeral kinds are only broadcast, deduplicated by id.
   */
  private async receivePeerEvents(events: NostrEvent[]): Promise<number> {
    let relayed = 0;
    for (const event of events) {
      if (!event || typeof event.id !== 'string' || !Number.isInteger(event.kind)) continue;
      if (isEphemeralKind(event.kind)) {
        if (!this.markEphemeralSeen(event.id)) continue;
      } else {
        await this.hydrateHotStore();
        const result = event.kind === DELETION_KIND ? this.hot.applyDeletion(event) : this.hot.saveEvent(event);
        if (!result.success) continue;
      }
      this.metrics.counters.relayed_in++;
      relayed++;
      await this.broadcast(event);
    }
    return relayed;
  }

  // -----------------------------------------------------------------------
  // Hot store hydration and D1 archive
  // -----------------------------------------------------------------------

  private async hydrateHotStore(): Promise<void> {
    if (this.hot.isHydrated()) return;
    if (this.hydrating) return this.hydrating;
    this.hydrating = (async () => {
      try {
        const now = Math.floor(Date.now() / 1000);
        const snapshot = await withD1Schema(this.env.RELAY_DATABASE, async () => {
          const events = await this.env.RELAY_DATABASE.prepare(
            `SELECT id, pubkey, created_at, kind, tags, content, sig, expires_at FROM events
             WHERE expires_at IS NULL OR expires_at > ?`,
          ).bind(now).all<any>();
          const tags = await this.env.RELAY_DATABASE.prepare(
            'SELECT event_id, tag_name, tag_value FROM tags',
          ).all<any>();
          return { events: events.results ?? [], tags: tags.results ?? [] };
        });
        this.hot.importSnapshot(snapshot.events, snapshot.tags);
      } catch (error) {
        console.error('hot store hydration from D1 failed:', error);
        throw error;
      } finally {
        this.hydrating = null;
      }
    })();
    return this.hydrating;
  }

  private defer(task: Promise<void>): void {
    try {
      this.state.waitUntil(task);
    } catch {
      void task;
    }
  }

  private deferArchive(op: { op: 'event'; event: NostrEvent } | { op: 'prune'; nowSeconds: number }): void {
    this.hot.enqueue(op);
    this.defer(this.flushArchive());
  }

  private async flushArchive(): Promise<void> {
    if (this.archiving) return this.archiving;
    this.archiving = (async () => {
      for (const item of this.hot.peekOutbox()) {
        try {
          if (item.op.op === 'event') {
            const event = item.op.event;
            const result = await withD1Schema(this.env.RELAY_DATABASE, () =>
              event.kind === DELETION_KIND ? applyDeletion(event, this.env) : saveEvent(event, this.env));
            if (!result.success && !result.message.startsWith('duplicate:')) {
              throw new Error(result.message);
            }
          } else {
            await pruneEvents(this.env.RELAY_DATABASE, this.config.retentionSeconds, item.op.nowSeconds);
          }
          this.hot.ackOutbox(item.seq);
        } catch (error) {
          console.error('D1 archive failed; will retry:', error);
          break;
        }
      }
    })().finally(() => { this.archiving = null; });
    return this.archiving;
  }

  // -----------------------------------------------------------------------
  // Hibernation handlers
  // -----------------------------------------------------------------------

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    await this.ready;
    if (this.draining || this.retired) {
      try { ws.close(1012, MOVED_CLOSE_REASON); } catch (error) { console.error('draining socket close failed:', error); }
      return;
    }
    const attachment = ws.deserializeAttachment() as SessionAttachment | null;
    if (!attachment) {
      ws.close(1011, 'session not found');
      return;
    }
    let session = this.sessions.get(attachment.sessionId);
    if (!session) {
      session = await this.sessionFromAttachment(ws, attachment);
      this.sessions.set(session.id, session);
    }
    try {
      const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        ws.send(JSON.stringify(['NOTICE', 'invalid: expected a JSON array']));
        return;
      }
      await this.handleMessage(session, parsed);
      await this.persistSession(session);
    } catch (error) {
      ws.send(JSON.stringify(['NOTICE', error instanceof SyntaxError ? 'invalid: JSON format' : 'error: failed to process message']));
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const attachment = ws.deserializeAttachment() as SessionAttachment | null;
    if (!attachment) return;
    this.sessions.delete(attachment.sessionId);
    await this.state.storage.delete(`subs:${attachment.sessionId}`);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private attachmentOf(s: WebSocketSession, extras: Partial<SessionAttachment> = {}): SessionAttachment {
    return {
      sessionId: s.id, bookmark: s.bookmark, host: s.host, challenge: s.challenge,
      authenticatedPubkeys: [...s.authenticatedPubkeys], ip: s.ip, ...extras,
    };
  }

  private subscriptionPayload(s: WebSocketSession): Record<string, NostrFilter[]> {
    return Object.fromEntries(s.subscriptions);
  }

  private subscriptionFingerprint(s: WebSocketSession): string {
    return JSON.stringify([...s.subscriptions.entries()]);
  }

  private attachmentBytes(attachment: SessionAttachment): number {
    return new TextEncoder().encode(JSON.stringify(attachment)).length;
  }

  private async persistSession(session: WebSocketSession): Promise<void> {
    const fingerprint = this.subscriptionFingerprint(session);
    const previous = (session.webSocket.deserializeAttachment() as SessionAttachment | null) ?? this.attachmentOf(session);
    const subsChanged = previous.subscriptions
      ? JSON.stringify(Object.entries(previous.subscriptions)) !== fingerprint
      : fingerprint !== JSON.stringify([]);
    const payload = this.subscriptionPayload(session);
    const withSubs = this.attachmentOf(session, { subscriptions: payload, subsInStorage: false });
    if (this.attachmentBytes(withSubs) <= WS_ATTACHMENT_LIMIT_BYTES) {
      session.webSocket.serializeAttachment(withSubs);
      if (previous.subsInStorage) await this.state.storage.delete(`subs:${session.id}`);
      return;
    }
    if (subsChanged || !previous.subsInStorage) {
      await this.state.storage.put(`subs:${session.id}`, payload);
    }
    session.webSocket.serializeAttachment(this.attachmentOf(session, { subsInStorage: true }));
  }

  private async loadSubscriptions(sessionId: string): Promise<Map<string, NostrFilter[]>> {
    const stored = await this.state.storage.get<Record<string, NostrFilter[]>>(`subs:${sessionId}`);
    return new Map(Object.entries(stored ?? {}));
  }

  private async sessionFromAttachment(ws: WebSocket, attachment: SessionAttachment): Promise<WebSocketSession> {
    const subscriptions = attachment.subscriptions
      ? new Map(Object.entries(attachment.subscriptions))
      : await this.loadSubscriptions(attachment.sessionId);
    return {
      id: attachment.sessionId,
      webSocket: ws,
      subscriptions,
      eventRateLimiter: new RateLimiter(perMs(EVENT_RATE_LIMIT.perMinute), EVENT_RATE_LIMIT.burst),
      reqRateLimiter: new RateLimiter(perMs(REQ_RATE_LIMIT.perMinute), REQ_RATE_LIMIT.burst),
      bookmark: attachment.bookmark,
      host: attachment.host,
      challenge: attachment.challenge ?? (this.config.authRequired ? randomChallenge() : undefined),
      authenticatedPubkeys: new Set(attachment.authenticatedPubkeys ?? []),
      ip: attachment.ip ?? 'unknown',
    };
  }

  private async restoreSessions(): Promise<void> {
    for (const ws of this.state.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as SessionAttachment | null;
      if (!attachment || this.sessions.has(attachment.sessionId)) continue;
      this.sessions.set(attachment.sessionId, await this.sessionFromAttachment(ws, attachment));
    }
  }

  // -----------------------------------------------------------------------
  // Nostr messages
  // -----------------------------------------------------------------------

  private async handleMessage(session: WebSocketSession, message: any[]): Promise<void> {
    const [type, ...args] = message;
    switch (type) {
      case 'EVENT': return this.handleEvent(session, args[0]);
      case 'REQ': return this.handleReq(session, message);
      case 'CLOSE': return this.handleClose(session, args[0]);
      case 'AUTH': return this.handleAuth(session, args[0]);
      default: session.webSocket.send(JSON.stringify(['NOTICE', `unknown message type: ${type}`]));
    }
  }

  private async handleEvent(session: WebSocketSession, event: NostrEvent): Promise<void> {
    const started = performance.now();
    const ok = (id: string, success: boolean, message: string) => {
      if (!success) this.metrics.counters.rejected++;
      session.webSocket.send(JSON.stringify(['OK', id, success, message]));
    };
    try {
      if (!event || typeof event !== 'object') return ok('', false, 'invalid: event object required');
      if (!event.id || !event.pubkey || !event.sig || !Number.isInteger(event.created_at) ||
          !Number.isInteger(event.kind) || !Array.isArray(event.tags) || typeof event.content !== 'string') {
        return ok(typeof event.id === 'string' ? event.id : '', false, 'invalid: missing required fields');
      }
      if (!isProtocolKind(event.kind)) return ok(event.id, false, MSG_KIND_NOT_ALLOWED);
      if (!session.eventRateLimiter.removeToken()) return ok(event.id, false, 'rate-limited: too many events');
      if (!(await verifyEventSignature(event))) return ok(event.id, false, 'invalid: signature verification failed');

      const nowSec = Math.floor(Date.now() / 1000);
      const expiration = expirationOf(event.tags);
      if (expiration !== null && expiration <= nowSec) return ok(event.id, false, 'invalid: event already expired');

      if (this.config.authRequired && event.kind !== GIFT_WRAP_KIND && !session.authenticatedPubkeys.has(event.pubkey)) {
        return ok(event.id, false, 'auth-required: authenticate as the event pubkey to publish');
      }

      const admission = await this.admission.admit(event, session.ip);
      if (!admission.ok) return ok(event.id, false, admission.message);

      const ephemeral = isEphemeralKind(event.kind);
      let message = '';
      if (ephemeral) {
        if (!this.markEphemeralSeen(event.id)) return ok(event.id, false, 'duplicate: event already seen');
        message = 'ephemeral: broadcast only';
      } else {
        await this.hydrateHotStore();
        const result = event.kind === DELETION_KIND
          ? this.hot.applyDeletion(event)
          : this.hot.saveEvent(event);
        if (!result.success) return ok(event.id, false, result.message);
        message = result.message;
        this.deferArchive({ op: 'event', event });
      }

      if (admission.bill) {
        const thresholdReached = await this.meter.record(admission.bill);
        this.metrics.counters.billed++;
        if (thresholdReached) await this.flushMeter();
        else await this.ensureAlarm();
      } else {
        this.metrics.counters.inbound_unbilled++;
      }
      this.metrics.counters.accepted++;
      this.metrics.recordLatency(performance.now() - started);
      await this.broadcast(event);
      this.forwardToPeers(event);
      ok(event.id, true, message);
    } catch (error: any) {
      console.error('handleEvent failed:', error);
      ok(event?.id ?? '', false, `error: ${error?.message ?? error}`);
    }
  }

  /** Record an ephemeral id; false when it was already seen within the dedupe window. */
  private markEphemeralSeen(id: string): boolean {
    const now = Date.now();
    if (this.seenEphemeral.size >= 10_000) {
      for (const [seen, t] of this.seenEphemeral) if (now - t > EPHEMERAL_DEDUPE_MS) this.seenEphemeral.delete(seen);
    }
    if (this.seenEphemeral.has(id)) return false;
    this.seenEphemeral.set(id, now);
    return true;
  }

  private async handleReq(session: WebSocketSession, message: any[]): Promise<void> {
    const [, subId, ...filters] = message;
    const closed = (reason: string) => session.webSocket.send(JSON.stringify(['CLOSED', typeof subId === 'string' ? subId : '', reason]));
    if (typeof subId !== 'string' || subId === '' || subId.length > 64) {
      return session.webSocket.send(JSON.stringify(['NOTICE', 'invalid: subscription id must be 1-64 chars']));
    }
    if (this.config.authRequired && session.authenticatedPubkeys.size === 0) return closed('auth-required: authenticate to subscribe');
    if (!session.reqRateLimiter.removeToken()) return closed('rate-limited: too many requests');
    if (filters.length === 0) return closed('invalid: at least one filter required');
    for (const f of filters) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) return closed('invalid: filter must be an object');
      for (const id of f.ids ?? []) if (!/^[a-f0-9]{64}$/.test(id)) return closed(`invalid: event id ${id}`);
      for (const a of f.authors ?? []) if (!/^[a-f0-9]{64}$/.test(a)) return closed(`invalid: author ${a}`);
      if (Array.isArray(f.kinds)) {
        const bad = f.kinds.filter((k: unknown) => typeof k !== 'number' || !isProtocolKind(k));
        if (bad.length > 0) return closed(MSG_KIND_NOT_ALLOWED);
        // Gift wraps are readable only by naming the recipient.
        if (f.kinds.includes(GIFT_WRAP_KIND) && !hasPFilter(f)) return closed('restricted: kind 1059 subscriptions require a #p filter');
      }
      if (this.config.authRequired && (!Array.isArray(f.kinds) || f.kinds.includes(GIFT_WRAP_KIND))) {
        const ps: string[] = Array.isArray(f['#p']) ? f['#p'] : [];
        if (ps.some(p => !session.authenticatedPubkeys.has(p))) return closed('restricted: authenticate as the #p recipient to read gift wraps');
      }
      f.limit = typeof f.limit === 'number' && f.limit >= 0 ? Math.min(f.limit, MAX_QUERY_LIMIT) : MAX_QUERY_LIMIT;
    }

    const before = this.subscriptionFingerprint(session);
    session.subscriptions.set(subId, filters);
    if (this.subscriptionFingerprint(session) !== before) await this.persistSession(session);
    try {
      await this.hydrateHotStore();
      const stored = filters.filter(f => !Array.isArray(f.kinds) || f.kinds.some((k: number) => !isEphemeralKind(k)));
      const result = stored.length > 0 ? this.hot.queryEvents(stored) : { events: [], bookmark: null };
      for (const event of result.events) {
        if (this.deliverable(event, filters, session)) session.webSocket.send(JSON.stringify(['EVENT', subId, event]));
      }
      session.webSocket.send(JSON.stringify(['EOSE', subId]));
    } catch (error) {
      console.error('REQ failed:', error);
      closed('error: could not query events');
    }
  }

  private async handleClose(session: WebSocketSession, subId: string): Promise<void> {
    if (typeof subId !== 'string' || !session.subscriptions.delete(subId)) {
      return session.webSocket.send(JSON.stringify(['CLOSED', typeof subId === 'string' ? subId : '', 'subscription not found']));
    }
    await this.persistSession(session);
    session.webSocket.send(JSON.stringify(['CLOSED', subId, '']));
  }

  /** NIP-42 optional read auth (ENABLE_AUTH). */
  private async handleAuth(session: WebSocketSession, auth: NostrEvent): Promise<void> {
    const ok = (msg: string, success = false) => session.webSocket.send(JSON.stringify(['OK', auth?.id ?? '', success, msg]));
    if (!this.config.authRequired) return ok('AUTH not required on this relay', true);
    if (!auth || typeof auth !== 'object' || !Array.isArray(auth.tags)) return ok('invalid: auth event object required');
    if (auth.kind !== 22242) return ok('invalid: auth event must be kind 22242');
    if (!(await verifyEventSignature(auth))) return ok('invalid: signature verification failed');
    if (Math.abs(Math.floor(Date.now() / 1000) - auth.created_at) > AUTH_TIMEOUT_MS / 1000) return ok('invalid: auth event created_at is too far from now');
    const challenge = auth.tags.find(t => t[0] === 'challenge')?.[1];
    if (!session.challenge || challenge !== session.challenge) return ok('invalid: challenge mismatch');
    const relay = auth.tags.find(t => t[0] === 'relay')?.[1];
    try {
      if (!relay || new URL(relay).host.toLowerCase() !== session.host.toLowerCase()) return ok('invalid: relay URL mismatch');
    } catch {
      return ok('invalid: malformed relay URL');
    }
    session.authenticatedPubkeys.add(auth.pubkey);
    ok('', true);
  }

  // -----------------------------------------------------------------------
  // Fan-out
  // -----------------------------------------------------------------------

  private async broadcast(event: NostrEvent): Promise<void> {
    for (const ws of this.state.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as SessionAttachment | null;
      if (!attachment) continue;
      let session = this.sessions.get(attachment.sessionId);
      if (!session) {
        session = await this.sessionFromAttachment(ws, attachment);
        this.sessions.set(session.id, session);
      }
      for (const [subId, filters] of session.subscriptions) {
        if (this.deliverable(event, filters, session)) {
          try { ws.send(JSON.stringify(['EVENT', subId, event])); } catch (error) { console.error('broadcast failed:', error); }
        }
      }
    }
  }

  /** Matches any filter; gift wraps only reach subscriptions that name their recipient in #p. */
  private deliverable(event: NostrEvent, filters: NostrFilter[], session: WebSocketSession): boolean {
    const recipients = event.kind === GIFT_WRAP_KIND
      ? new Set(event.tags.filter(t => Array.isArray(t) && t[0] === 'p').map(t => t[1]))
      : null;
    return filters.some(f => {
      if (!matchesFilter(event, f)) return false;
      if (!recipients) return true;
      const ps: string[] = Array.isArray(f['#p']) ? f['#p'] : [];
      return ps.some(p => recipients.has(p) && (!this.config.authRequired || session.authenticatedPubkeys.has(p)));
    });
  }
}

function hasPFilter(f: NostrFilter): boolean {
  return Array.isArray(f['#p']) && f['#p'].length > 0;
}

function matchesFilter(event: NostrEvent, f: NostrFilter): boolean {
  if (f.ids && !f.ids.some(id => event.id.startsWith(id))) return false;
  if (f.authors && !f.authors.some(a => event.pubkey.startsWith(a))) return false;
  if (f.kinds && !f.kinds.includes(event.kind)) return false;
  if (typeof f.since === 'number' && event.created_at < f.since) return false;
  if (typeof f.until === 'number' && event.created_at > f.until) return false;
  for (const [key, values] of Object.entries(f)) {
    if (!key.startsWith('#') || key.length !== 2 || !Array.isArray(values)) continue;
    if (!event.tags.some(t => Array.isArray(t) && t[0] === key[1] && values.includes(t[1]))) return false;
  }
  return true;
}

function randomChallenge(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}
