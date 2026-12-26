// Nostr protocol types, Worker environment, and the token-bucket rate limiter.
import type { RelayConfig } from './config';

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface NostrFilter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  since?: number;
  until?: number;
  limit?: number;
  [key: string]: any;
}

export interface QueryResult {
  events: NostrEvent[];
  bookmark: string | null;
}

/** Worker environment. Every [vars] entry is a string; see config.ts resolveConfig. */
export interface Env {
  RELAY_DATABASE: D1Database;
  RELAY_DO: DurableObjectNamespace;
  /** Hex pubkey allowed to call the NIP-86 management API (NIP-98 signed). Not a secret. */
  OPERATOR_PUBKEY?: string;
  ENABLE_AUTH?: string;
  MSATS_PER_EVENT?: string;
  METERING_FLUSH_INTERVAL_MS?: string;
  METERING_FLUSH_THRESHOLD?: string;
  ACCOUNT_CACHE_TTL_MS?: string;
  INBOUND_IP_LIMIT_PER_MIN?: string;
  INBOUND_RECIPIENT_LIMIT_PER_MIN?: string;
  RETENTION_GIFT_WRAP_DAYS?: string;
  RETENTION_DVM_DAYS?: string;
  RETENTION_NWC_INFO_DAYS?: string;
  RETENTION_DEFAULT_DAYS?: string;
}

export interface WebSocketSession {
  id: string;
  webSocket: WebSocket;
  subscriptions: Map<string, NostrFilter[]>;
  eventRateLimiter: RateLimiter;
  reqRateLimiter: RateLimiter;
  bookmark: string;
  host: string;
  // NIP-42 (optional read auth)
  challenge?: string;
  authenticatedPubkeys: Set<string>;
  /** Client IP (CF-Connecting-IP) for the inbound unbilled-delivery limiter. */
  ip: string;
}

/**
 * Token bucket. `rate` is tokens per millisecond, `capacity` the burst size.
 *
 * Fix over tollbooth-relay: the upstream refill() floored the accrued tokens and then reset
 * its clock, so a caller that checked more often than one token accrues (e.g. every second
 * at 10/min) never gained a token and was starved after its initial burst. Here tokens are
 * fractional and the clock only advances by the time that was actually converted.
 */
export class RateLimiter {
  private tokens: number;
  private lastRefillTime: number;

  constructor(
    private readonly rate: number,
    private readonly capacity: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.tokens = capacity;
    this.lastRefillTime = this.now();
  }

  removeToken(): boolean {
    this.refill();
    // Tolerate floating-point drift so a token that has fully accrued is spendable.
    if (this.tokens < 1 - 1e-9) return false;
    this.tokens = Math.max(0, this.tokens - 1);
    return true;
  }

  private refill(): void {
    const now = this.now();
    const elapsed = now - this.lastRefillTime;
    if (elapsed <= 0 || this.rate <= 0) return;
    if (this.tokens >= this.capacity) {
      this.tokens = this.capacity;
      this.lastRefillTime = now;
      return;
    }
    const accrued = elapsed * this.rate;
    this.tokens = Math.min(this.capacity, this.tokens + accrued);
    this.lastRefillTime = now;
  }
}

export type { RelayConfig };
