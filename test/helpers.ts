// Test helpers: a D1 adapter over node:sqlite, signed events, and a fake hibernatable DO state.
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createHash } from 'node:crypto';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  let calls = 0;
  const stmt = (sql: string, params: unknown[] = []): any => ({
    bind: (...values: unknown[]) => stmt(sql, values),
    run: async () => {
      calls++;
      const r = db.prepare(sql).run(...(params as any[]));
      return { success: true, meta: { changes: Number(r.changes) } };
    },
    all: async () => { calls++; return { success: true, results: db.prepare(sql).all(...(params as any[])) }; },
    first: async () => { calls++; return db.prepare(sql).get(...(params as any[])) ?? null; },
    __exec: () => {
      calls++;
      const s = db.prepare(sql);
      if (/^\s*(select|pragma)/i.test(sql)) return { success: true, results: s.all(...(params as any[])) };
      const r = s.run(...(params as any[]));
      return { success: true, results: [], meta: { changes: Number(r.changes) } };
    },
  });
  const d1: any = {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => stmts.map(s => s.__exec()),
    withSession: () => d1,
    getBookmark: () => null,
    raw: db,
    calls: () => calls,
  };
  return d1;
}

function makeSqlCursor(rows: any[], rowsWritten = 0) {
  const list = rows.map(r => ({ ...r }));
  return {
    toArray: () => list,
    one: () => {
      if (list.length !== 1) throw new Error('Expected exactly one row');
      return list[0];
    },
    next: () => ({ done: true as const }),
    raw: function* () { for (const row of list) yield Object.values(row); },
    columnNames: list[0] ? Object.keys(list[0]) : [],
    rowsRead: list.length,
    rowsWritten,
    [Symbol.iterator]: function* () { yield* list; },
  };
}

/** Minimal SqlStorage stand-in backed by node:sqlite. */
export function makeSqlStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query: string, ...bindings: unknown[]) {
      const sql = query.trim();
      const stmt = db.prepare(sql);
      if (/^\s*(select|pragma|with)\b/i.test(sql)) return makeSqlCursor(stmt.all(...(bindings as any[])));
      const result = stmt.run(...(bindings as any[]));
      return makeSqlCursor([], Number(result.changes));
    },
    get databaseSize() { return 0; },
    raw: db,
  };
}

export function keypair() {
  const sk = schnorr.utils.randomPrivateKey();
  return { sk, pk: hex(schnorr.getPublicKey(sk)) };
}

export function signEvent(sk: Uint8Array, kind: number, tags: string[][] = [], content = 'x', created_at = Math.floor(Date.now() / 1000)) {
  const pubkey = hex(schnorr.getPublicKey(sk));
  const id = createHash('sha256').update(JSON.stringify([0, pubkey, created_at, kind, tags, content])).digest('hex');
  return { id, pubkey, created_at, kind, tags, content, sig: hex(schnorr.sign(id, sk)) };
}

export function fakeSocket() {
  let attachment: any = null;
  const sent: any[] = [];
  return {
    sent,
    send: (m: string) => sent.push(JSON.parse(m)),
    close: () => {},
    serializeAttachment: (a: any) => { attachment = structuredClone(a); },
    deserializeAttachment: () => attachment,
  } as any;
}

export function fakeState() {
  const store = new Map<string, any>();
  const sockets: any[] = [];
  const pending: Promise<unknown>[] = [];
  const puts: string[] = [];
  let alarm: number | null = null;
  const sql = makeSqlStorage();
  return {
    sockets,
    puts,
    pending,
    storage: {
      sql,
      get: async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : undefined),
      put: async (k: string, v: any) => { puts.push(k); store.set(k, structuredClone(v)); },
      delete: async (k: string) => store.delete(k),
      setAlarm: async (t: number) => { alarm = t; },
      getAlarm: async () => alarm,
      deleteAlarm: async () => { alarm = null; },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async (fn: any) => fn(),
    acceptWebSocket: (ws: any) => { sockets.push(ws); },
    getWebSockets: () => sockets,
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise); },
    flushWaitUntil: async () => {
      while (pending.length > 0) {
        const batch = pending.splice(0, pending.length);
        await Promise.all(batch);
      }
    },
  } as any;
}

/** Connect a fake client socket to the DO through the hibernation message handler. */
export function connect(relay: any, state: any, ip = '203.0.113.7') {
  const ws = fakeSocket();
  state.acceptWebSocket(ws);
  ws.serializeAttachment({ sessionId: crypto.randomUUID(), bookmark: 'first-unconstrained', host: 'performant.tollbooth-dpyc.org', authenticatedPubkeys: [], ip });
  const sendNow = (msg: any) => relay.webSocketMessage(ws, JSON.stringify(msg));
  const send = async (msg: any) => {
    await sendNow(msg);
    if (state.flushWaitUntil) await state.flushWaitUntil();
  };
  const oks = () => ws.sent.filter((m: any) => m[0] === 'OK').map((m: any) => [m[2], m[3]]);
  return { ws, send, sendNow, oks, lastOk: () => oks().at(-1) };
}

/** NIP-98 Authorization header for a management call. */
export async function nip98Header(sk: Uint8Array, url: string, method: string, body: string) {
  const payload = createHash('sha256').update(body).digest('hex');
  const ev = signEvent(sk, 27235, [['u', url], ['method', method], ['payload', payload]], '');
  return 'Nostr ' + Buffer.from(JSON.stringify(ev)).toString('base64');
}

export function fakeCaches() {
  const store = new Map<string, Response>();
  const keyOf = (req: RequestInfo | URL) => {
    const request = req instanceof Request ? req : new Request(req);
    return `${request.method} ${request.url} ${request.headers.get('Accept') || ''}`;
  };
  return {
    default: {
      match: async (req: RequestInfo | URL) => {
        const hit = store.get(keyOf(req));
        return hit ? hit.clone() : undefined;
      },
      put: async (req: RequestInfo | URL, res: Response) => { store.set(keyOf(req), res.clone()); },
    },
    store,
  };
}

export function fakeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    waitUntil: (p: Promise<unknown>) => { pending.push(p); },
    passThroughOnException: () => {},
    flush: async () => { await Promise.all(pending.splice(0, pending.length)); },
  };
}
