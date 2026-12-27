// PerformantRelay configuration. The protocol-kind allowlist, retention, pricing and
// rate limits each live here once; runtime overrides come from wrangler.toml [vars].
import type { Env } from './types';

export const RELAY_VERSION = '0.1.0';
export const RELAY_HOST = 'performant.tollbooth-dpyc.org';
export const CONSOLE_URL = 'https://performantrelay.tollbooth-dpyc.com';
/** Fresh singleton name so the DO is created next to the ENAM D1 database. */
export const RELAY_DO_NAME = 'relay-enam-v2';
export const RELAY_DO_LOCATION_HINT = 'enam' as const;
/** Cloudflare hibernation attachment cap; subscriptions spill to DO storage above this. */
export const WS_ATTACHMENT_LIMIT_BYTES = 16_384;

// ---------------------------------------------------------------------------
// Protocol kinds
// ---------------------------------------------------------------------------

export const DELETION_KIND = 5;     // NIP-09
export const GIFT_WRAP_KIND = 1059; // NIP-59 gift wrap (Secure Courier, NIP-17)

/** The ONLY kinds this relay accepts. Anything else is rejected. */
const PROTOCOL_KINDS: ReadonlyArray<number | readonly [number, number]> = [
  DELETION_KIND,
  GIFT_WRAP_KIND,
  13194,         // NIP-47 wallet info (replaceable)
  23194,         // NIP-47 request (ephemeral)
  23195,         // NIP-47 response (ephemeral)
  24133,         // NIP-46 Nostr Connect (ephemeral)
  [5000, 5999],  // NIP-90 job requests
  [6000, 6999],  // NIP-90 job results
  7000,          // NIP-90 job feedback
];

export function isProtocolKind(kind: number): boolean {
  return PROTOCOL_KINDS.some(k => (typeof k === 'number' ? k === kind : kind >= k[0] && kind <= k[1]));
}

/** NIP-16 ephemeral kinds are fanned out live and never written to D1. */
export function isEphemeralKind(kind: number): boolean {
  return kind >= 20000 && kind < 30000;
}

/** NIP-16 replaceable kinds: only the newest per (kind, pubkey) is kept. */
export function isReplaceableKind(kind: number): boolean {
  return kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000);
}

/**
 * Kinds a counterparty (wallet service, signer, DVM) may send to a funded recipient
 * without being funded itself. Admitted unbilled when a p tag names an active account.
 */
export function isCounterpartyReplyKind(kind: number): boolean {
  return kind === GIFT_WRAP_KIND || kind === 23195 || kind === 24133
    || (kind >= 6000 && kind <= 7000);
}

// ---------------------------------------------------------------------------
// OK / CLOSED messages
// ---------------------------------------------------------------------------

export const MSG_KIND_NOT_ALLOWED = 'blocked: kind not allowed on performant protocol relay';
export const MSG_NOT_FUNDED = `blocked: pubkey not funded — purchase relay usage at ${CONSOLE_URL.replace('https://', '')}`;
export const MSG_EXHAUSTED = `blocked: credits exhausted — top up at ${CONSOLE_URL.replace('https://', '')}`;
export const MSG_REVOKED = 'blocked: account revoked';

// ---------------------------------------------------------------------------
// Limits and defaults
// ---------------------------------------------------------------------------

// Protocol traffic is bursty (NWC bursts, DVM fan-in), so allow far more than a social relay.
export const EVENT_RATE_LIMIT = { perMinute: 600, burst: 200 };
export const REQ_RATE_LIMIT = { perMinute: 300, burst: 100 };
export const perMs = (perMinute: number) => perMinute / 60_000;

export const DEFAULT_MSATS_PER_EVENT = 10; // 10 sats per 1,000 billed events
export const DEFAULT_FLUSH_INTERVAL_MS = 60_000;
export const DEFAULT_FLUSH_THRESHOLD = 500; // pending billed events before an early flush
export const DEFAULT_ACCOUNT_CACHE_TTL_MS = 15_000;
export const DEFAULT_INBOUND_IP_LIMIT_PER_MIN = 60;
export const DEFAULT_INBOUND_RECIPIENT_LIMIT_PER_MIN = 120;

export const DEFAULT_RETENTION_DAYS = {
  giftWrap: 7,   // 1059
  dvm: 1,        // 5000-7000
  nwcInfo: 30,   // 13194
  other: 7,      // kind 5 deletions
};

export const AUTH_TIMEOUT_MS = 600_000;
export const MAX_QUERY_LIMIT = 500;

export interface RelayConfig {
  authRequired: boolean;
  msatsPerEvent: number;
  flushIntervalMs: number;
  flushThreshold: number;
  accountCacheTtlMs: number;
  inboundIpLimitPerMin: number;
  inboundRecipientLimitPerMin: number;
  retentionSeconds: { giftWrap: number; dvm: number; nwcInfo: number; other: number };
}

function num(value: string | undefined, fallback: number, min = 0): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

const DAY = 86_400;

export function resolveConfig(env: Partial<Env> | undefined): RelayConfig {
  const e = env ?? {};
  return {
    authRequired: flag(e.ENABLE_AUTH, false),
    msatsPerEvent: num(e.MSATS_PER_EVENT, DEFAULT_MSATS_PER_EVENT),
    flushIntervalMs: num(e.METERING_FLUSH_INTERVAL_MS, DEFAULT_FLUSH_INTERVAL_MS, 1000),
    flushThreshold: num(e.METERING_FLUSH_THRESHOLD, DEFAULT_FLUSH_THRESHOLD, 1),
    accountCacheTtlMs: num(e.ACCOUNT_CACHE_TTL_MS, DEFAULT_ACCOUNT_CACHE_TTL_MS),
    inboundIpLimitPerMin: num(e.INBOUND_IP_LIMIT_PER_MIN, DEFAULT_INBOUND_IP_LIMIT_PER_MIN, 1),
    inboundRecipientLimitPerMin: num(e.INBOUND_RECIPIENT_LIMIT_PER_MIN, DEFAULT_INBOUND_RECIPIENT_LIMIT_PER_MIN, 1),
    retentionSeconds: {
      giftWrap: num(e.RETENTION_GIFT_WRAP_DAYS, DEFAULT_RETENTION_DAYS.giftWrap) * DAY,
      dvm: num(e.RETENTION_DVM_DAYS, DEFAULT_RETENTION_DAYS.dvm) * DAY,
      nwcInfo: num(e.RETENTION_NWC_INFO_DAYS, DEFAULT_RETENTION_DAYS.nwcInfo) * DAY,
      other: num(e.RETENTION_DEFAULT_DAYS, DEFAULT_RETENTION_DAYS.other) * DAY,
    },
  };
}

/** NIP-40 expiration tag, unix seconds, or null. */
export function expirationOf(tags: string[][]): number | null {
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === 'expiration' && typeof t[1] === 'string' && /^\d+$/.test(t[1])) {
      return Number(t[1]);
    }
  }
  return null;
}

/** Distinct lowercase p-tag pubkeys of an event. */
export function pTags(tags: string[][]): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string' && /^[0-9a-fA-F]{64}$/.test(t[1])) {
      out.add(t[1].toLowerCase());
    }
  }
  return [...out];
}
