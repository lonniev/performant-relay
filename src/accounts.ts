// Relay accounts: patron balances, registered child keys, and idempotent credit grants.
// Shared by the Durable Object (admission) and the NIP-86 management API.
import { ensureSchema, withD1Schema } from './store';

export interface AccountRow {
  pubkey: string;
  balance_msats: number;
  cap_sats: number;
  expires_at: number | null;
  revoked: number;
  events_billed: number;
  updated_at: number;
}

/** A key resolved to the patron account that pays for it. */
export interface ResolvedKey {
  patron: string;
  account: AccountRow;
  child: boolean;
}

const ACCOUNT_COLS = 'a.pubkey, a.balance_msats, a.cap_sats, a.expires_at, a.revoked, a.events_billed, a.updated_at';

/**
 * Resolve pubkeys to patron accounts: a patron's own key, or a registered child key.
 * Keys with no account are absent from the result. `nearestReplica` reads through a D1 session
 * that the read replica closest to the calling region may serve, so a far region's admission skips
 * the trip to the primary; callers that must see the latest write read the primary.
 */
export async function resolveKeys(db: D1Database, pubkeys: string[], nearestReplica = false): Promise<Map<string, ResolvedKey>> {
  const out = new Map<string, ResolvedKey>();
  if (pubkeys.length === 0) return out;
  const ph = pubkeys.map(() => '?').join(',');
  const reader = nearestReplica ? db.withSession('first-unconstrained') : db;
  const rows = await withD1Schema(db, () => reader.prepare(
    `SELECT k.key AS key, k.child AS child, ${ACCOUNT_COLS} FROM (
       SELECT pubkey AS key, pubkey AS patron, 0 AS child FROM relay_accounts WHERE pubkey IN (${ph})
       UNION ALL
       SELECT pubkey AS key, patron_pubkey AS patron, 1 AS child FROM registered_keys WHERE pubkey IN (${ph})
     ) k JOIN relay_accounts a ON a.pubkey = k.patron`,
  ).bind(...pubkeys, ...pubkeys).all<any>());
  for (const r of rows.results) {
    // A patron key wins over a child registration of the same key.
    if (out.has(r.key) && !out.get(r.key)!.child) continue;
    out.set(r.key, {
      patron: r.pubkey,
      child: r.child === 1,
      account: {
        pubkey: r.pubkey, balance_msats: r.balance_msats, cap_sats: r.cap_sats, expires_at: r.expires_at,
        revoked: r.revoked, events_billed: r.events_billed, updated_at: r.updated_at,
      },
    });
  }
  return out;
}

export function isExpired(account: AccountRow, nowSeconds: number): boolean {
  return account.expires_at !== null && account.expires_at <= nowSeconds;
}

/** Active = may receive unbilled inbound traffic: not revoked, not expired, credit remaining. */
export function isActive(account: AccountRow, nowSeconds: number, pendingMsats: number, msatsPerEvent: number): boolean {
  if (account.revoked) return false;
  if (isExpired(account, nowSeconds)) return false;
  return account.balance_msats - pendingMsats >= Math.max(msatsPerEvent, 1) || msatsPerEvent === 0;
}

export type GrantOutcome =
  | { ok: true; duplicate: boolean; account: AccountRow }
  | { ok: false; error: string };

/**
 * Credit a patron account idempotently by grant_id. A repeated grant_id changes nothing.
 * cap_sats accumulates the credited sats (the patron's purchased blast-radius cap).
 * Crediting a revoked account reactivates it.
 */
export async function creditAccount(
  db: D1Database,
  patron: string,
  amountSats: number,
  grantId: string,
  expiresAt: number | null | undefined,
  nowSeconds: number,
): Promise<GrantOutcome> {
  await ensureSchema(db);
  const prior = await db.prepare('SELECT patron_pubkey, amount_sats FROM credit_grants WHERE grant_id = ?')
    .bind(grantId).first<{ patron_pubkey: string; amount_sats: number }>();
  if (prior) {
    if (prior.patron_pubkey !== patron || prior.amount_sats !== amountSats) {
      return { ok: false, error: 'grant_id already used with different parameters' };
    }
    const account = await getAccount(db, patron);
    if (!account) return { ok: false, error: 'account missing for recorded grant' };
    return { ok: true, duplicate: true, account };
  }
  const insert = await db.prepare(
    'INSERT OR IGNORE INTO credit_grants (grant_id, patron_pubkey, amount_sats, created_at) VALUES (?, ?, ?, ?)',
  ).bind(grantId, patron, amountSats, nowSeconds).run();
  if ((insert.meta?.changes ?? 1) === 0) {
    // Lost a race with the same grant_id: treat as duplicate.
    const account = await getAccount(db, patron);
    return account ? { ok: true, duplicate: true, account } : { ok: false, error: 'account missing for recorded grant' };
  }
  const setExpiry = expiresAt !== undefined;
  await db.prepare(
    `INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, ?)
     ON CONFLICT(pubkey) DO UPDATE SET
       balance_msats = balance_msats + excluded.balance_msats,
       cap_sats = cap_sats + excluded.cap_sats,
       expires_at = CASE WHEN ? THEN excluded.expires_at ELSE expires_at END,
       revoked = 0,
       updated_at = excluded.updated_at`,
  ).bind(patron, amountSats * 1000, amountSats, setExpiry ? expiresAt : null, nowSeconds, setExpiry ? 1 : 0).run();
  const account = await getAccount(db, patron);
  return account ? { ok: true, duplicate: false, account } : { ok: false, error: 'account write failed' };
}

export async function getAccount(db: D1Database, patron: string): Promise<AccountRow | null> {
  await ensureSchema(db);
  return await db.prepare(`SELECT ${ACCOUNT_COLS} FROM relay_accounts a WHERE a.pubkey = ?`).bind(patron).first<AccountRow>();
}

export async function revokeAccount(db: D1Database, patron: string, nowSeconds: number): Promise<boolean> {
  await ensureSchema(db);
  const r = await db.prepare('UPDATE relay_accounts SET revoked = 1, updated_at = ? WHERE pubkey = ?').bind(nowSeconds, patron).run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function registerChildKey(db: D1Database, child: string, patron: string, nowSeconds: number): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureSchema(db);
  if (child === patron) return { ok: false, error: 'child key must differ from the patron pubkey' };
  if (!(await getAccount(db, patron))) return { ok: false, error: 'patron account not found' };
  if (await getAccount(db, child)) return { ok: false, error: 'child key is itself a patron account' };
  await db.prepare(
    `INSERT INTO registered_keys (pubkey, patron_pubkey, created_at) VALUES (?, ?, ?)
     ON CONFLICT(pubkey) DO UPDATE SET patron_pubkey = excluded.patron_pubkey`,
  ).bind(child, patron, nowSeconds).run();
  return { ok: true };
}

export async function unregisterChildKey(db: D1Database, child: string): Promise<boolean> {
  await ensureSchema(db);
  const r = await db.prepare('DELETE FROM registered_keys WHERE pubkey = ?').bind(child).run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function listChildKeys(db: D1Database, patron: string): Promise<string[]> {
  const rows = await db.prepare('SELECT pubkey FROM registered_keys WHERE patron_pubkey = ? ORDER BY created_at').bind(patron).all<{ pubkey: string }>();
  return rows.results.map(r => r.pubkey);
}

/** Apply batched usage: one UPDATE per patron. */
export async function applyUsage(db: D1Database, usage: Record<string, number>, msatsPerEvent: number, nowSeconds: number): Promise<void> {
  const entries = Object.entries(usage).filter(([, n]) => n > 0);
  if (entries.length === 0) return;
  await ensureSchema(db);
  for (let i = 0; i < entries.length; i += 50) {
    await db.batch(entries.slice(i, i + 50).map(([patron, n]) =>
      db.prepare('UPDATE relay_accounts SET balance_msats = balance_msats - ?, events_billed = events_billed + ?, updated_at = ? WHERE pubkey = ?')
        .bind(n * msatsPerEvent, n, nowSeconds, patron)));
  }
}
