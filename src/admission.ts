// Write admission for the protocol relay.
//
//   0. An official Speedometer race ping (kind 24133 signed by OPERATOR_PUBKEY): accept WITHOUT billing.
//   1. Author is a patron key or a registered child key of a patron:
//      revoked -> blocked; expired or out of credit -> credits exhausted; else accept and bill the patron.
//   2. Otherwise, a gift wrap (1059) or counterparty reply (23195, 24133, 6000-7000) whose p tag
//      names an active patron or registered child key: accept WITHOUT billing, under per-IP and
//      per-recipient limits, so strangers cannot drain or flood a patron.
//   3. Otherwise: pubkey not funded.
import {
  MSG_EXHAUSTED, MSG_NOT_FUNDED, MSG_REVOKED, OFFICIAL_RACE_PROBE_KIND, isCounterpartyReplyKind, pTags, type RelayConfig,
} from './config';
import { isActive, isExpired, resolveKeys, type ResolvedKey } from './accounts';
import { FixedWindowLimiter } from './limiter';
import type { NostrEvent } from './types';

export type Admission =
  | { ok: true; bill: string | null }
  | { ok: false; message: string };

export class AdmissionControl {
  private cache = new Map<string, { value: ResolvedKey | null; at: number }>();
  private ipLimiter: FixedWindowLimiter;
  private recipientLimiter: FixedWindowLimiter;

  constructor(
    private readonly db: D1Database,
    private readonly config: RelayConfig,
    /** Unflushed billed events per patron, held by the meter. */
    private readonly pendingFor: (patron: string) => number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.ipLimiter = new FixedWindowLimiter(config.inboundIpLimitPerMin, 60_000, now);
    this.recipientLimiter = new FixedWindowLimiter(config.inboundRecipientLimitPerMin, 60_000, now);
  }

  /**
   * Drop cached funded-account state after a flush. Unknown / unfunded pubkey
   * misses stay cached for the TTL so a metering flush does not re-query D1.
   */
  invalidate(): void {
    for (const [pk, hit] of this.cache) if (hit.value !== null) this.cache.delete(pk);
  }

  private async resolve(pubkeys: string[], fresh = false): Promise<Map<string, ResolvedKey | null>> {
    const t = this.now();
    const out = new Map<string, ResolvedKey | null>();
    const missing: string[] = [];
    for (const pk of pubkeys) {
      const hit = this.cache.get(pk);
      if (!fresh && hit && t - hit.at < this.config.accountCacheTtlMs) out.set(pk, hit.value);
      else missing.push(pk);
    }
    if (missing.length > 0) {
      // A cache refill may read the nearest replica; a forced re-read (before refusing) reads the primary.
      const found = await resolveKeys(this.db, missing, !fresh);
      for (const pk of missing) {
        const value = found.get(pk) ?? null;
        this.cache.set(pk, { value, at: t });
        out.set(pk, value);
      }
    }
    return out;
  }

  private pendingMsats(patron: string): number {
    return this.pendingFor(patron) * this.config.msatsPerEvent;
  }

  async admit(event: NostrEvent, ip: string): Promise<Admission> {
    if (event.kind === OFFICIAL_RACE_PROBE_KIND && this.config.operatorPubkey !== null && event.pubkey === this.config.operatorPubkey) {
      return { ok: true, bill: null };
    }
    const nowSec = Math.floor(this.now() / 1000);
    let author = (await this.resolve([event.pubkey])).get(event.pubkey) ?? null;

    if (author) {
      // Re-read before refusing, so a fresh top-up or un-revoke is seen without waiting for the TTL.
      if (this.authorProblem(author, nowSec)) {
        author = (await this.resolve([event.pubkey], true)).get(event.pubkey) ?? author;
      }
      const problem = this.authorProblem(author, nowSec);
      if (problem) return { ok: false, message: problem };
      return { ok: true, bill: author.patron };
    }

    if (isCounterpartyReplyKind(event.kind)) {
      const recipients = pTags(event.tags).filter(p => p !== event.pubkey);
      if (recipients.length > 0) {
        const resolved = await this.resolve(recipients);
        const active = recipients
          .map(p => resolved.get(p))
          .find((r): r is ResolvedKey => !!r && isActive(r.account, nowSec, this.pendingMsats(r.patron), this.config.msatsPerEvent));
        if (active) {
          if (!this.ipLimiter.allow(ip)) {
            return { ok: false, message: 'rate-limited: too many unfunded deliveries from this address' };
          }
          if (!this.recipientLimiter.allow(active.patron)) {
            return { ok: false, message: 'rate-limited: too many unfunded deliveries to this recipient' };
          }
          return { ok: true, bill: null };
        }
      }
    }

    return { ok: false, message: MSG_NOT_FUNDED };
  }

  private authorProblem(author: ResolvedKey, nowSec: number): string | null {
    const a = author.account;
    if (a.revoked) return MSG_REVOKED;
    if (isExpired(a, nowSec)) return MSG_EXHAUSTED;
    if (a.balance_msats - this.pendingMsats(author.patron) < this.config.msatsPerEvent) return MSG_EXHAUSTED;
    return null;
  }
}
