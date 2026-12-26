// RelayDO: the single hibernatable Durable Object that terminates every WebSocket.
// Idle hibernated sockets cost no duration; subscriptions are persisted so they survive hibernation.
import {
  AUTH_TIMEOUT_MS, DELETION_KIND, EVENT_RATE_LIMIT, GIFT_WRAP_KIND, MAX_QUERY_LIMIT, MSG_KIND_NOT_ALLOWED,
  REQ_RATE_LIMIT, expirationOf, isEphemeralKind, isProtocolKind, perMs, resolveConfig, type RelayConfig,
} from './config';
import { verifyEventSignature } from './crypto';
import { RateLimiter, type Env, type NostrEvent, type NostrFilter, type WebSocketSession } from './types';
import { applyDeletion, ensureSchema, queryEvents, saveEvent } from './store';
import { AdmissionControl } from './admission';
import { CreditMeter } from './metering';
import { RelayMetrics } from './metrics';

interface SessionAttachment {
  sessionId: string;
  bookmark: string;
  host: string;
  authenticatedPubkeys?: string[];
  challenge?: string;
  ip?: string;
}

const STARTED_KEY = 'metrics:started_at';
const COUNTERS_KEY = 'metrics:counters';
const EPHEMERAL_DEDUPE_MS = 5 * 60_000;

export const INTERNAL_METRICS_PATH = '/internal/metrics';
export const INTERNAL_FLUSH_PATH = '/internal/flush';

export class RelayDO implements DurableObject {
  private sessions = new Map<string, WebSocketSession>();
  private seenEphemeral = new Map<string, number>();
  private readonly config: RelayConfig;
  private readonly admission: AdmissionControl;
  private readonly meter: CreditMeter;
  private readonly metrics = new RelayMetrics();
  private startedAt: number | null = null;
  private countersLoaded = false;
  private ready: Promise<void>;

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {
    this.config = resolveConfig(env);
    this.meter = new CreditMeter(state.storage, env.RELAY_DATABASE, this.config.msatsPerEvent, this.config.flushThreshold);
    this.admission = new AdmissionControl(env.RELAY_DATABASE, this.config, p => this.meter.pendingFor(p));
    this.ready = state.blockConcurrencyWhile(async () => {
      await this.meter.load();
      this.startedAt = (await state.storage.get<number>(STARTED_KEY)) ?? null;
      if (this.startedAt === null) {
        this.startedAt = Date.now();
        await state.storage.put(STARTED_KEY, this.startedAt);
      }
      const counters = await state.storage.get<RelayMetrics['counters']>(COUNTERS_KEY);
      if (counters) this.metrics.counters = counters;
      this.countersLoaded = true;
    });
  }

  // -----------------------------------------------------------------------
  // HTTP entry: WebSocket upgrade, internal metrics/flush from the Worker
  // -----------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname === INTERNAL_METRICS_PATH) return Response.json(await this.metricsSnapshot());
    if (url.pathname === INTERNAL_FLUSH_PATH) {
      await this.flushMeter();
      return Response.json({ flushed: true, pending: this.meter.snapshot() });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected Upgrade: websocket', { status: 426 });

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

  /** Periodic flush of batched usage to D1. */
  async alarm(): Promise<void> {
    await this.ready;
    await this.flushMeter();
    await this.persistCounters();
    if (this.state.getWebSockets().length > 0 || this.meter.totalPending() > 0) {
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

  private async metricsSnapshot(): Promise<Record<string, unknown>> {
    const now = Date.now();
    return {
      started_at: this.startedAt === null ? null : Math.floor(this.startedAt / 1000),
      uptime_seconds: this.startedAt === null ? null : Math.floor((now - this.startedAt) / 1000),
      active_sockets: this.state.getWebSockets().length,
      accept_latency: this.metrics.latency(),
      events: { ...this.metrics.counters },
      pending_usage: this.meter.snapshot(),
      msats_per_event: this.config.msatsPerEvent,
    };
  }

  // -----------------------------------------------------------------------
  // Hibernation handlers
  // -----------------------------------------------------------------------

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    await this.ready;
    const attachment = ws.deserializeAttachment() as SessionAttachment | null;
    if (!attachment) {
      ws.close(1011, 'session not found');
      return;
    }
    let session = this.sessions.get(attachment.sessionId);
    if (!session) {
      session = {
        id: attachment.sessionId,
        webSocket: ws,
        subscriptions: await this.loadSubscriptions(attachment.sessionId),
        eventRateLimiter: new RateLimiter(perMs(EVENT_RATE_LIMIT.perMinute), EVENT_RATE_LIMIT.burst),
        reqRateLimiter: new RateLimiter(perMs(REQ_RATE_LIMIT.perMinute), REQ_RATE_LIMIT.burst),
        bookmark: attachment.bookmark,
        host: attachment.host,
        challenge: attachment.challenge ?? (this.config.authRequired ? randomChallenge() : undefined),
        authenticatedPubkeys: new Set(attachment.authenticatedPubkeys ?? []),
        ip: attachment.ip ?? 'unknown',
      };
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
      ws.serializeAttachment(this.attachmentOf(session));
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

  private attachmentOf(s: WebSocketSession): SessionAttachment {
    return {
      sessionId: s.id, bookmark: s.bookmark, host: s.host, challenge: s.challenge,
      authenticatedPubkeys: [...s.authenticatedPubkeys], ip: s.ip,
    };
  }

  private async loadSubscriptions(sessionId: string): Promise<Map<string, NostrFilter[]>> {
    const stored = await this.state.storage.get<Record<string, NostrFilter[]>>(`subs:${sessionId}`);
    return new Map(Object.entries(stored ?? {}));
  }

  private async saveSubscriptions(s: WebSocketSession): Promise<void> {
    await this.state.storage.put(`subs:${s.id}`, Object.fromEntries(s.subscriptions));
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

      await ensureSchema(this.env.RELAY_DATABASE);
      const admission = await this.admission.admit(event, session.ip);
      if (!admission.ok) return ok(event.id, false, admission.message);

      const ephemeral = isEphemeralKind(event.kind);
      let message = '';
      if (ephemeral) {
        this.pruneSeen(Date.now());
        if (this.seenEphemeral.has(event.id)) return ok(event.id, false, 'duplicate: event already seen');
        this.seenEphemeral.set(event.id, Date.now());
        message = 'ephemeral: broadcast only';
      } else {
        const result = event.kind === DELETION_KIND
          ? await applyDeletion(event, this.env)
          : await saveEvent(event, this.env);
        if (!result.success) return ok(event.id, false, result.message);
        if (result.bookmark) session.bookmark = result.bookmark;
        message = result.message;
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
      ok(event.id, true, message);
      await this.broadcast(event);
    } catch (error: any) {
      console.error('handleEvent failed:', error);
      ok(event?.id ?? '', false, `error: ${error?.message ?? error}`);
    }
  }

  private pruneSeen(now: number): void {
    if (this.seenEphemeral.size < 10_000) return;
    for (const [id, t] of this.seenEphemeral) if (now - t > EPHEMERAL_DEDUPE_MS) this.seenEphemeral.delete(id);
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

    session.subscriptions.set(subId, filters);
    await this.saveSubscriptions(session);
    try {
      await ensureSchema(this.env.RELAY_DATABASE);
      const stored = filters.filter(f => !Array.isArray(f.kinds) || f.kinds.some((k: number) => !isEphemeralKind(k)));
      const result = stored.length > 0 ? await queryEvents(stored, session.bookmark, this.env) : { events: [], bookmark: null };
      if (result.bookmark) session.bookmark = result.bookmark;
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
    await this.saveSubscriptions(session);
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
        session = {
          id: attachment.sessionId, webSocket: ws,
          subscriptions: await this.loadSubscriptions(attachment.sessionId),
          eventRateLimiter: new RateLimiter(perMs(EVENT_RATE_LIMIT.perMinute), EVENT_RATE_LIMIT.burst),
          reqRateLimiter: new RateLimiter(perMs(REQ_RATE_LIMIT.perMinute), REQ_RATE_LIMIT.burst),
          bookmark: attachment.bookmark, host: attachment.host,
          authenticatedPubkeys: new Set(attachment.authenticatedPubkeys ?? []),
          ip: attachment.ip ?? 'unknown',
        };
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
