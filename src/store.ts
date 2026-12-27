// D1 access: schema bootstrap, event storage/queries/deletion, retention pruning.
import { expirationOf, isReplaceableKind, GIFT_WRAP_KIND } from './config';
import { LEADERBOARD_SCHEMA } from './leaderboard';
import { PLACEMENT_SCHEMA } from './config';
import type { Env, NostrEvent, NostrFilter, QueryResult } from './types';

export type D1Like = D1Database;

/** Mirrors migrations/ (0001 relay tables, 0002 Speedometer leaderboard, 0003 eastern placement); idempotent, run once per isolate. */
const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, pubkey TEXT NOT NULL, created_at INTEGER NOT NULL, kind INTEGER NOT NULL,
    tags TEXT NOT NULL, content TEXT NOT NULL, sig TEXT NOT NULL, expires_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_events_kind_created_at ON events(kind, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_events_pubkey_kind ON events(pubkey, kind, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_events_expires_at ON events(expires_at) WHERE expires_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS tags (
    event_id TEXT NOT NULL, tag_name TEXT NOT NULL, tag_value TEXT NOT NULL,
    PRIMARY KEY (event_id, tag_name, tag_value)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idx_tags_name_value ON tags(tag_name, tag_value, event_id)`,
  `CREATE TABLE IF NOT EXISTS relay_accounts (
    pubkey TEXT PRIMARY KEY, balance_msats INTEGER NOT NULL DEFAULT 0, cap_sats INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, events_billed INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS registered_keys (
    pubkey TEXT PRIMARY KEY, patron_pubkey TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_registered_keys_patron ON registered_keys(patron_pubkey)`,
  `CREATE TABLE IF NOT EXISTS credit_grants (
    grant_id TEXT PRIMARY KEY, patron_pubkey TEXT NOT NULL, amount_sats INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  ...LEADERBOARD_SCHEMA,
  ...PLACEMENT_SCHEMA,
];

const schemaReady = new WeakMap<object, Promise<void>>();

export function ensureSchema(db: D1Like): Promise<void> {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db.batch(SCHEMA.map(sql => db.prepare(sql))).then(() => undefined).catch(err => {
      schemaReady.delete(db);
      throw err;
    });
    schemaReady.set(db, ready);
  }
  return ready;
}

/** True when D1 rejected a statement because migrations have not created the table yet. */
export function isMissingRelationError(error: unknown): boolean {
  const message = String((error as { message?: unknown })?.message ?? error);
  return /no such table/i.test(message);
}

/**
 * Run a D1 operation assuming migrations are already applied. Create the schema
 * only when SQLite reports a missing table, then retry once.
 */
export async function withD1Schema<T>(db: D1Like, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    await ensureSchema(db);
    return await op();
  }
}

export interface StoreResult {
  success: boolean;
  message: string;
  bookmark?: string;
}

export const EVENT_COLS = 'e.id, e.pubkey, e.created_at, e.kind, e.tags, e.content, e.sig';

export function rowToEvent(row: any): NostrEvent {
  return {
    id: row.id, pubkey: row.pubkey, created_at: row.created_at, kind: row.kind,
    tags: JSON.parse(row.tags), content: row.content, sig: row.sig,
  };
}

function deleteStatements(db: D1Like, ids: string[]): D1PreparedStatement[] {
  if (ids.length === 0) return [];
  const ph = ids.map(() => '?').join(',');
  return [
    db.prepare(`DELETE FROM tags WHERE event_id IN (${ph})`).bind(...ids),
    db.prepare(`DELETE FROM events WHERE id IN (${ph})`).bind(...ids),
  ];
}

/** Persist a non-ephemeral event. Returns duplicate when the id (or a newer replaceable) exists. */
export async function saveEvent(event: NostrEvent, env: Env): Promise<StoreResult> {
  const db = env.RELAY_DATABASE;
  try {
    const session = db.withSession('first-primary');
    const existing = await session.prepare('SELECT 1 AS ok FROM events WHERE id = ? LIMIT 1').bind(event.id).first();
    if (existing) return { success: false, message: 'duplicate: event already exists' };

    if (isReplaceableKind(event.kind)) {
      const prev = await session.prepare(
        'SELECT id, created_at FROM events WHERE kind = ? AND pubkey = ? ORDER BY created_at DESC LIMIT 1',
      ).bind(event.kind, event.pubkey).first<{ id: string; created_at: number }>();
      if (prev) {
        if (event.created_at <= prev.created_at) {
          return { success: false, message: 'duplicate: a newer or equal replaceable event already exists' };
        }
        await session.batch(deleteStatements(session as any, [prev.id]));
      }
    }

    const stmts: D1PreparedStatement[] = [
      session.prepare(
        `INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      ).bind(event.id, event.pubkey, event.created_at, event.kind, JSON.stringify(event.tags), event.content, event.sig, expirationOf(event.tags)),
    ];
    for (const tag of indexableTags(event)) {
      stmts.push(session.prepare('INSERT OR IGNORE INTO tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)').bind(event.id, tag.name, tag.value));
    }
    const results = await session.batch(stmts);
    if ((results[0]?.meta?.changes ?? 1) === 0) return { success: false, message: 'duplicate: event already exists' };
    return { success: true, message: '', bookmark: session.getBookmark() ?? undefined };
  } catch (error: any) {
    if (isMissingRelationError(error)) throw error;
    console.error('saveEvent failed:', error);
    return { success: false, message: `error: ${error?.message ?? error}` };
  }
}

/**
 * NIP-09: the author may delete its events. NIP-59: the p-tagged recipient of a gift wrap
 * may delete it too.
 */
export function canDelete(target: { pubkey: string; kind: number; tags: string }, deleter: string): boolean {
  if (target.pubkey === deleter) return true;
  if (target.kind !== GIFT_WRAP_KIND) return false;
  try {
    const tags = JSON.parse(target.tags);
    return Array.isArray(tags) && tags.some((t: any) => Array.isArray(t) && t[0] === 'p' && t[1] === deleter);
  } catch {
    return false;
  }
}

/** Apply a kind-5 deletion, then store the deletion event itself. */
export async function applyDeletion(event: NostrEvent, env: Env): Promise<StoreResult> {
  const ids = deletionTargetIds(event);
  const session = env.RELAY_DATABASE.withSession('first-primary');
  let deleted = 0;
  if (ids.length > 0) {
    const ph = ids.map(() => '?').join(',');
    const rows = await session.prepare(`SELECT id, pubkey, kind, tags FROM events WHERE id IN (${ph})`).bind(...ids)
      .all<{ id: string; pubkey: string; kind: number; tags: string }>();
    const allowed: string[] = [];
    for (const row of rows.results) {
      if (!canDelete(row, event.pubkey)) {
        return { success: false, message: `blocked: cannot delete event ${row.id}: not the author or recipient` };
      }
      allowed.push(row.id);
    }
    if (allowed.length > 0) {
      await session.batch(deleteStatements(session as any, allowed));
      deleted = allowed.length;
    }
  }
  const saved = await saveEvent(event, env);
  if (!saved.success) return saved;
  return { success: true, message: deleted > 0 ? `deleted ${deleted} event(s)` : '', bookmark: saved.bookmark };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const STANDARD_KEYS = new Set(['ids', 'authors', 'kinds', 'since', 'until', 'limit']);

/** Build one SELECT for a filter. Tag filters use EXISTS on the given tag table. */
export function buildQuery(filter: NostrFilter, nowSeconds: number, tagTable = 'tags'): { sql: string; params: unknown[] } {
  const where: string[] = ['(e.expires_at IS NULL OR e.expires_at > ?)'];
  const params: unknown[] = [nowSeconds];
  const inClause = (col: string, values: unknown[]) => {
    where.push(`${col} IN (${values.map(() => '?').join(',')})`);
    params.push(...values);
  };
  if (filter.ids?.length) inClause('e.id', filter.ids);
  if (filter.authors?.length) inClause('e.pubkey', filter.authors);
  if (filter.kinds?.length) inClause('e.kind', filter.kinds);
  if (typeof filter.since === 'number') { where.push('e.created_at >= ?'); params.push(filter.since); }
  if (typeof filter.until === 'number') { where.push('e.created_at <= ?'); params.push(filter.until); }
  for (const [key, values] of Object.entries(filter)) {
    if (STANDARD_KEYS.has(key) || !key.startsWith('#') || key.length !== 2 || !Array.isArray(values)) continue;
    if (values.length === 0) { where.push('0'); continue; }
    where.push(`EXISTS (SELECT 1 FROM ${tagTable} t WHERE t.event_id = e.id AND t.tag_name = ? AND t.tag_value IN (${values.map(() => '?').join(',')}))`);
    params.push(key[1], ...values);
  }
  const limit = Math.max(0, Math.min(filter.limit ?? 500, 500));
  params.push(limit);
  return {
    sql: `SELECT ${EVENT_COLS} FROM events e WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC, e.id ASC LIMIT ?`,
    params,
  };
}

/** Collect unique stored events for a filter set, newest first. */
export function mergeQueryRows(rows: Iterable<any>[]): NostrEvent[] {
  const found = new Map<string, NostrEvent>();
  for (const list of rows) for (const row of list) found.set(row.id, rowToEvent(row));
  return [...found.values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
}

export async function queryEvents(filters: NostrFilter[], bookmark: string, env: Env, nowSeconds = Math.floor(Date.now() / 1000)): Promise<QueryResult> {
  try {
    const session = env.RELAY_DATABASE.withSession(bookmark || 'first-unconstrained');
    const batches: any[][] = [];
    if (filters.length > 0) {
      const stmts = filters.map(f => {
        const q = buildQuery(f, nowSeconds);
        return session.prepare(q.sql).bind(...q.params);
      });
      const results = await session.batch(stmts);
      for (const r of results) batches.push((r.results ?? []) as any[]);
    }
    return { events: mergeQueryRows(batches), bookmark: session.getBookmark() ?? null };
  } catch (error: any) {
    console.error('queryEvents failed:', error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Retention pruning (daily cron)
// ---------------------------------------------------------------------------

export interface RetentionSeconds {
  giftWrap: number;
  dvm: number;
  nwcInfo: number;
  other: number;
}

export interface PruneResult {
  expired: number;
  byAge: number;
}

/** Shared NIP-40 + per-kind age predicates used by D1 and the DO hot store. */
export function prunePredicates(retention: RetentionSeconds, nowSeconds: number): {
  expired: { cond: string; params: unknown[] };
  byAge: { cond: string; params: unknown[] }[];
} {
  return {
    expired: { cond: 'expires_at IS NOT NULL AND expires_at <= ?', params: [nowSeconds] },
    byAge: [
      { cond: 'kind = ? AND created_at < ?', params: [GIFT_WRAP_KIND, nowSeconds - retention.giftWrap] },
      { cond: 'kind BETWEEN 5000 AND 7000 AND created_at < ?', params: [nowSeconds - retention.dvm] },
      { cond: 'kind = 13194 AND created_at < ?', params: [nowSeconds - retention.nwcInfo] },
      { cond: 'kind NOT IN (1059, 13194) AND kind NOT BETWEEN 5000 AND 7000 AND created_at < ?', params: [nowSeconds - retention.other] },
    ],
  };
}

/**
 * Delete stored events past their NIP-40 expiration, then events older than their
 * kind's retention. Age is measured from created_at.
 */
export async function pruneEvents(db: D1Like, retention: RetentionSeconds, nowSeconds = Math.floor(Date.now() / 1000)): Promise<PruneResult> {
  await ensureSchema(db);
  const run = async (cond: string, params: unknown[]) => {
    const ids = (await db.prepare(`SELECT id FROM events WHERE ${cond}`).bind(...params).all<{ id: string }>()).results.map(r => r.id);
    for (let i = 0; i < ids.length; i += 40) {
      await db.batch(deleteStatements(db, ids.slice(i, i + 40)));
    }
    return ids.length;
  };
  const predicates = prunePredicates(retention, nowSeconds);
  const expired = await run(predicates.expired.cond, predicates.expired.params);
  let byAge = 0;
  for (const p of predicates.byAge) byAge += await run(p.cond, p.params);
  return { expired, byAge };
}

/** Distinct e-tag ids from a kind-5 deletion event. */
export function deletionTargetIds(event: NostrEvent): string[] {
  return [...new Set(event.tags.filter(t => Array.isArray(t) && t[0] === 'e' && typeof t[1] === 'string').map(t => t[1]))];
}

/** Single-letter tags stored in the tag index. */
export function indexableTags(event: NostrEvent): { name: string; value: string }[] {
  const seen = new Set<string>();
  const out: { name: string; value: string }[] = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || typeof tag[0] !== 'string' || tag[0].length === 0 || tag[0].length > 1) continue;
    const value = typeof tag[1] === 'string' ? tag[1] : '';
    const key = tag[0] + '\u0000' + value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: tag[0], value });
  }
  return out;
}
