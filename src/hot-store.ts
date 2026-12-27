// RelayDO SQLite hot store: local events/event_tags, D1 hydration, the D1 archive outbox, and
// the peer outbox of stored events not yet forwarded to the other regions.
// REQ reads and EVENT writes hit this store; D1 is an asynchronous archive.
import { expirationOf, isReplaceableKind } from './config';
import {
  buildQuery, canDelete, deletionTargetIds, indexableTags, mergeQueryRows, prunePredicates,
  type PruneResult, type RetentionSeconds, type StoreResult,
} from './store';
import type { NostrEvent, NostrFilter, QueryResult } from './types';

export const HOT_TAG_TABLE = 'event_tags';
const HYDRATED_KEY = 'hydrated';

const HOT_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, pubkey TEXT NOT NULL, created_at INTEGER NOT NULL, kind INTEGER NOT NULL,
    tags TEXT NOT NULL, content TEXT NOT NULL, sig TEXT NOT NULL, expires_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_events_kind_created_at ON events(kind, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_events_pubkey_kind ON events(pubkey, kind, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_events_expires_at ON events(expires_at) WHERE expires_at IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS event_tags (
    event_id TEXT NOT NULL, tag_name TEXT NOT NULL, tag_value TEXT NOT NULL,
    PRIMARY KEY (event_id, tag_name, tag_value)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS idx_event_tags_name_value ON event_tags(tag_name, tag_value, event_id)`,
  `CREATE TABLE IF NOT EXISTS hot_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS archive_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT NOT NULL, payload TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS peer_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, peers TEXT NOT NULL, payload TEXT NOT NULL)`,
];

/** A queued stored event and the peer regions that have not yet taken it. */
export interface PeerOutboxRow { seq: number; peers: string[]; event: NostrEvent }

/** Peers as ',enam,weur,' so one peer is matched exactly with instr(). */
function peerList(peers: readonly string[]): string {
  return `,${peers.join(',')},`;
}

export type ArchiveOp =
  | { op: 'event'; event: NostrEvent }
  | { op: 'prune'; nowSeconds: number };

interface SqlCursor {
  toArray(): any[];
  readonly rowsWritten: number;
}

export interface SqlLike {
  exec(query: string, ...bindings: unknown[]): SqlCursor;
}

function all(sql: SqlLike, query: string, ...params: unknown[]): any[] {
  return sql.exec(query, ...params).toArray();
}

function first(sql: SqlLike, query: string, ...params: unknown[]): any | null {
  return all(sql, query, ...params)[0] ?? null;
}

function run(sql: SqlLike, query: string, ...params: unknown[]): number {
  const cursor = sql.exec(query, ...params);
  cursor.toArray();
  return cursor.rowsWritten;
}

export class HotEventStore {
  private schemaReady = false;

  constructor(private readonly storage: DurableObjectStorage) {}

  private get sql(): SqlLike {
    return this.storage.sql;
  }

  /** Create the hot-store schema once per DO lifetime. */
  init(): void {
    if (this.schemaReady) return;
    for (const stmt of HOT_SCHEMA) this.sql.exec(stmt);
    this.schemaReady = true;
  }

  isHydrated(): boolean {
    this.init();
    return first(this.sql, 'SELECT value FROM hot_meta WHERE key = ?', HYDRATED_KEY)?.value === '1';
  }

  /** Forget the hydration mark so the next hydration re-imports D1 (INSERT OR IGNORE keeps local rows). */
  markUnhydrated(): void {
    this.init();
    run(this.sql, 'DELETE FROM hot_meta WHERE key = ?', HYDRATED_KEY);
  }

  markHydrated(): void {
    this.init();
    run(this.sql, 'INSERT OR REPLACE INTO hot_meta (key, value) VALUES (?, ?)', HYDRATED_KEY, '1');
  }

  countEvents(): number {
    this.init();
    return Number(first(this.sql, 'SELECT COUNT(*) AS n FROM events')?.n ?? 0);
  }

  /** Copy non-expired D1 events into the empty (or partial) hot store, then mark hydrated. */
  importSnapshot(events: any[], tags: any[]): void {
    this.init();
    this.storage.transactionSync(() => {
      for (const row of events) {
        run(
          this.sql,
          `INSERT OR IGNORE INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id, row.pubkey, row.created_at, row.kind, row.tags, row.content, row.sig, row.expires_at ?? null,
        );
      }
      const live = new Set(events.map(e => e.id));
      for (const tag of tags) {
        if (!live.has(tag.event_id)) continue;
        run(
          this.sql,
          'INSERT OR IGNORE INTO event_tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)',
          tag.event_id, tag.tag_name, tag.tag_value,
        );
      }
      run(this.sql, 'INSERT OR REPLACE INTO hot_meta (key, value) VALUES (?, ?)', HYDRATED_KEY, '1');
    });
  }

  saveEvent(event: NostrEvent): StoreResult {
    this.init();
    try {
      return this.storage.transactionSync(() => this.saveEventLocked(event));
    } catch (error: any) {
      console.error('hot saveEvent failed:', error);
      return { success: false, message: `error: ${error?.message ?? error}` };
    }
  }

  applyDeletion(event: NostrEvent): StoreResult {
    this.init();
    try {
      return this.storage.transactionSync(() => {
        const ids = deletionTargetIds(event);
        let deleted = 0;
        if (ids.length > 0) {
          const ph = ids.map(() => '?').join(',');
          const rows = all(this.sql, `SELECT id, pubkey, kind, tags FROM events WHERE id IN (${ph})`, ...ids);
          const allowed: string[] = [];
          for (const row of rows) {
            if (!canDelete(row, event.pubkey)) {
              return { success: false, message: `blocked: cannot delete event ${row.id}: not the author or recipient` };
            }
            allowed.push(row.id);
          }
          if (allowed.length > 0) {
            this.deleteIds(allowed);
            deleted = allowed.length;
          }
        }
        const saved = this.saveEventLocked(event);
        if (!saved.success) return saved;
        return { success: true, message: deleted > 0 ? `deleted ${deleted} event(s)` : '' };
      });
    } catch (error: any) {
      console.error('hot applyDeletion failed:', error);
      return { success: false, message: `error: ${error?.message ?? error}` };
    }
  }

  queryEvents(filters: NostrFilter[], nowSeconds = Math.floor(Date.now() / 1000)): QueryResult {
    this.init();
    const batches = filters.map(f => {
      const q = buildQuery(f, nowSeconds, HOT_TAG_TABLE);
      return all(this.sql, q.sql, ...q.params);
    });
    return { events: mergeQueryRows(batches), bookmark: null };
  }

  pruneEvents(retention: RetentionSeconds, nowSeconds = Math.floor(Date.now() / 1000)): PruneResult {
    this.init();
    return this.storage.transactionSync(() => {
      const predicates = prunePredicates(retention, nowSeconds);
      const expired = this.deleteWhere(predicates.expired.cond, predicates.expired.params);
      let byAge = 0;
      for (const p of predicates.byAge) byAge += this.deleteWhere(p.cond, p.params);
      return { expired, byAge };
    });
  }

  enqueue(op: ArchiveOp): void {
    this.init();
    run(this.sql, 'INSERT INTO archive_outbox (op, payload) VALUES (?, ?)', op.op, JSON.stringify(op));
  }

  peekOutbox(): { seq: number; op: ArchiveOp }[] {
    this.init();
    return all(this.sql, 'SELECT seq, payload FROM archive_outbox ORDER BY seq ASC').map(row => ({
      seq: row.seq,
      op: JSON.parse(row.payload) as ArchiveOp,
    }));
  }

  ackOutbox(seq: number): void {
    run(this.sql, 'DELETE FROM archive_outbox WHERE seq = ?', seq);
  }

  outboxSize(): number {
    this.init();
    return Number(first(this.sql, 'SELECT COUNT(*) AS n FROM archive_outbox')?.n ?? 0);
  }

  /**
   * Queue one accepted stored event for its peer regions (ephemeral kinds never come here): one row
   * per event, listing the peers that still need it, so a forward every peer takes costs one insert
   * and one delete.
   */
  enqueuePeers(peers: readonly string[], event: NostrEvent): void {
    this.init();
    run(this.sql, 'INSERT INTO peer_outbox (peers, payload) VALUES (?, ?)', peerList(peers), JSON.stringify(event));
  }

  /** The oldest queued events that `peer` still needs. */
  peekPeerOutbox(peer: string, limit: number): PeerOutboxRow[] {
    this.init();
    return all(this.sql, 'SELECT seq, peers, payload FROM peer_outbox WHERE instr(peers, ?) > 0 ORDER BY seq ASC LIMIT ?', `,${peer},`, limit)
      .map(row => ({ seq: row.seq, peers: String(row.peers).split(',').filter(Boolean), event: JSON.parse(row.payload) as NostrEvent }));
  }

  /** Record which peers still need each row; a row no peer needs is deleted. */
  settlePeerOutbox(rows: readonly { seq: number; remaining: readonly string[] }[]): void {
    if (rows.length === 0) return;
    this.storage.transactionSync(() => {
      for (const row of rows) {
        if (row.remaining.length === 0) run(this.sql, 'DELETE FROM peer_outbox WHERE seq = ?', row.seq);
        else run(this.sql, 'UPDATE peer_outbox SET peers = ? WHERE seq = ?', peerList(row.remaining), row.seq);
      }
    });
  }

  peerOutboxSize(): number {
    this.init();
    return Number(first(this.sql, 'SELECT COUNT(*) AS n FROM peer_outbox')?.n ?? 0);
  }

  private saveEventLocked(event: NostrEvent): StoreResult {
    if (first(this.sql, 'SELECT 1 AS ok FROM events WHERE id = ? LIMIT 1', event.id)) {
      return { success: false, message: 'duplicate: event already exists' };
    }
    if (isReplaceableKind(event.kind)) {
      const prev = first(
        this.sql,
        'SELECT id, created_at FROM events WHERE kind = ? AND pubkey = ? ORDER BY created_at DESC LIMIT 1',
        event.kind, event.pubkey,
      );
      if (prev) {
        if (event.created_at <= prev.created_at) {
          return { success: false, message: 'duplicate: a newer or equal replaceable event already exists' };
        }
        this.deleteIds([prev.id]);
      }
    }
    const inserted = run(
      this.sql,
      `INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      event.id, event.pubkey, event.created_at, event.kind, JSON.stringify(event.tags), event.content, event.sig, expirationOf(event.tags),
    );
    if (inserted === 0) return { success: false, message: 'duplicate: event already exists' };
    for (const tag of indexableTags(event)) {
      run(this.sql, 'INSERT OR IGNORE INTO event_tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)', event.id, tag.name, tag.value);
    }
    return { success: true, message: '' };
  }

  private deleteIds(ids: string[]): void {
    if (ids.length === 0) return;
    const ph = ids.map(() => '?').join(',');
    run(this.sql, `DELETE FROM event_tags WHERE event_id IN (${ph})`, ...ids);
    run(this.sql, `DELETE FROM events WHERE id IN (${ph})`, ...ids);
  }

  private deleteWhere(cond: string, params: unknown[]): number {
    const ids = all(this.sql, `SELECT id FROM events WHERE ${cond}`, ...params).map(r => r.id);
    for (let i = 0; i < ids.length; i += 40) this.deleteIds(ids.slice(i, i + 40));
    return ids.length;
  }
}
