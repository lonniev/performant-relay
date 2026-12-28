// NIP-86 management API for the PerformantRelay control plane (the MCP signs with the
// operator key it already holds; no new shared secret).
//
// POST / with Content-Type: application/nostr+json+rpc, body {"method": ..., "params": [...]},
// Authorization: Nostr <base64 kind-27235 event> signed by OPERATOR_PUBKEY.
//
// Methods:
//   supportedmethods
//   credit_account        [patron_pubkey, amount_sats, grant_id, expires_at?]
//   revoke_account        [patron_pubkey]
//   register_child_key    [child_pubkey, patron_pubkey]
//   unregister_child_key  [child_pubkey]
//   account_status        [pubkey]            (patron or child key)
//   relay_metrics         []
//   leaderboard_submit    [submitter_pubkey, results, race?]   (one race the MCP ran; see leaderboard.ts;
//                         results may be empty when race is given and no lane was eligible)
//   leaderboard_top       []   (answers { board, latest_race })
import { HEX64 } from './crypto';
import { verifyNip98 } from './nip98';
import {
  creditAccount, getAccount, listChildKeys, resolveKeys, revokeAccount, registerChildKey, unregisterChildKey,
} from './accounts';
import { checkSnapshot, latestRace, saveLatestRace, submitResults, topLeaderboard } from './leaderboard';
import { ensureSchema } from './store';
import type { Env } from './types';

export const NIP86_CONTENT_TYPE = 'application/nostr+json+rpc';
// Fits a leaderboard submission plus a race snapshot of up to 64 KB.
const MAX_BODY_BYTES = 96 * 1024;

const MANAGEMENT_METHODS = [
  'supportedmethods', 'credit_account', 'revoke_account', 'register_child_key',
  'unregister_child_key', 'account_status', 'relay_metrics', 'leaderboard_submit', 'leaderboard_top',
] as const;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function isManagementRequest(request: Request): boolean {
  const types = [request.headers.get('Content-Type') || '', request.headers.get('Accept') || ''];
  return types.some(h => h.toLowerCase().split(',').some(p => p.trim().split(';')[0] === NIP86_CONTENT_TYPE));
}

export function managementPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

function rpc(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
}

type Outcome = { result: unknown } | { error: string; status?: number };

function pubkeyParam(params: unknown[], i: number, name: string): string | { error: string } {
  const v = params[i];
  if (typeof v !== 'string' || !HEX64.test(v.toLowerCase())) return { error: `${name} must be a 64-char lowercase hex pubkey` };
  return v.toLowerCase();
}

const isErr = (v: unknown): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v;

export interface ManagementDeps {
  /** Live metrics from the single RelayDO, including unflushed usage. */
  relayMetrics: () => Promise<Record<string, unknown> & { pending_usage?: Record<string, number> }>;
  now?: () => number;
}

export async function handleManagement(request: Request, env: Env, deps: ManagementDeps): Promise<Response> {
  if (request.method !== 'POST') return rpc({ error: 'method not allowed' }, 405);
  const operator = (env.OPERATOR_PUBKEY || '').trim().toLowerCase();
  if (!HEX64.test(operator)) return rpc({ error: 'management API disabled: OPERATOR_PUBKEY is not configured' }, 503);

  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BODY_BYTES) return rpc({ error: 'request body too large' }, 413);
  const nowMs = deps.now ? deps.now() : Date.now();
  const auth = await verifyNip98(request, body, Math.floor(nowMs / 1000));
  if (!auth.ok) return rpc({ error: auth.error }, auth.status);
  if (auth.event.pubkey !== operator) return rpc({ error: 'forbidden: only the operator pubkey may manage this relay' }, 403);

  let call: any;
  try { call = JSON.parse(new TextDecoder().decode(body)); } catch { return rpc({ error: 'request body is not valid JSON' }, 400); }
  if (!call || typeof call !== 'object' || typeof call.method !== 'string') {
    return rpc({ error: 'request body must be a JSON-RPC object with a method' }, 400);
  }
  const params: unknown[] = Array.isArray(call.params) ? call.params : [];
  const idPart = call.id !== undefined ? { id: call.id } : {};
  const now = Math.floor(nowMs / 1000);
  const db = env.RELAY_DATABASE;
  await ensureSchema(db);

  const out = await dispatch(call.method, params, db, now, deps);
  if ('error' in out) return rpc({ ...idPart, error: out.error }, out.status ?? 200);
  return rpc({ ...idPart, result: out.result });
}

async function dispatch(method: string, params: unknown[], db: D1Database, now: number, deps: ManagementDeps): Promise<Outcome> {
  switch (method) {
    case 'supportedmethods':
      return { result: [...MANAGEMENT_METHODS] };

    case 'credit_account': {
      const patron = pubkeyParam(params, 0, 'patron_pubkey');
      if (isErr(patron)) return patron;
      const amount = params[1];
      if (!Number.isInteger(amount) || (amount as number) <= 0) return { error: 'amount_sats must be a positive integer' };
      const grantId = params[2];
      if (typeof grantId !== 'string' || grantId.length === 0 || grantId.length > 128) return { error: 'grant_id must be a non-empty string (max 128 chars)' };
      let expiresAt: number | null | undefined = undefined;
      if (params.length > 3 && params[3] !== undefined) {
        if (params[3] === null) expiresAt = null;
        else if (Number.isInteger(params[3]) && (params[3] as number) > 0) expiresAt = params[3] as number;
        else return { error: 'expires_at must be unix seconds, or null for no expiry' };
      }
      const child = await db.prepare('SELECT patron_pubkey FROM registered_keys WHERE pubkey = ?').bind(patron).first();
      if (child) return { error: 'patron_pubkey is registered as a child key of another account' };
      const r = await creditAccount(db, patron, amount as number, grantId, expiresAt, now);
      if (!r.ok) return { error: r.error };
      return { result: { duplicate: r.duplicate, account: r.account } };
    }

    case 'revoke_account': {
      const patron = pubkeyParam(params, 0, 'patron_pubkey');
      if (isErr(patron)) return patron;
      return { result: { revoked: await revokeAccount(db, patron, now) } };
    }

    case 'register_child_key': {
      const child = pubkeyParam(params, 0, 'child_pubkey');
      if (isErr(child)) return child;
      const patron = pubkeyParam(params, 1, 'patron_pubkey');
      if (isErr(patron)) return patron;
      const r = await registerChildKey(db, child, patron, now);
      return r.ok ? { result: { registered: true, child_pubkey: child, patron_pubkey: patron } } : { error: r.error };
    }

    case 'unregister_child_key': {
      const child = pubkeyParam(params, 0, 'child_pubkey');
      if (isErr(child)) return child;
      return { result: { unregistered: await unregisterChildKey(db, child) } };
    }

    case 'account_status': {
      const key = pubkeyParam(params, 0, 'pubkey');
      if (isErr(key)) return key;
      const resolved = (await resolveKeys(db, [key])).get(key);
      if (!resolved) return { result: { found: false, pubkey: key } };
      const account = (await getAccount(db, resolved.patron))!;
      const metrics = await deps.relayMetrics().catch(() => ({} as { pending_usage?: Record<string, number> }));
      const pendingEvents = metrics.pending_usage?.[resolved.patron] ?? 0;
      return {
        result: {
          found: true,
          pubkey: key,
          patron_pubkey: resolved.patron,
          is_child_key: resolved.child,
          balance_msats: account.balance_msats,
          pending_events: pendingEvents,
          cap_sats: account.cap_sats,
          expires_at: account.expires_at,
          expired: account.expires_at !== null && account.expires_at <= now,
          revoked: account.revoked === 1,
          events_billed: account.events_billed,
          child_keys: await listChildKeys(db, resolved.patron),
          updated_at: account.updated_at,
        },
      };
    }

    case 'relay_metrics': {
      const m = await deps.relayMetrics();
      const { pending_usage, ...rest } = m;
      const totals = await db.prepare(
        'SELECT COUNT(*) AS accounts, COALESCE(SUM(events_billed), 0) AS events_billed, COALESCE(SUM(balance_msats), 0) AS balance_msats FROM relay_accounts',
      ).first<{ accounts: number; events_billed: number; balance_msats: number }>();
      const stored = await db.prepare('SELECT COUNT(*) AS n FROM events').first<{ n: number }>();
      return {
        result: {
          ...rest,
          pending_unflushed_events: Object.values(pending_usage ?? {}).reduce((a, b) => a + b, 0),
          accounts: totals?.accounts ?? 0,
          events_billed_flushed: totals?.events_billed ?? 0,
          outstanding_balance_msats: totals?.balance_msats ?? 0,
          stored_events: (m as { hot_events?: number }).hot_events ?? stored?.n ?? 0,
        },
      };
    }

    case 'leaderboard_submit': {
      const submitter = pubkeyParam(params, 0, 'submitter_pubkey');
      if (isErr(submitter)) return submitter;
      const snapshot = params[2] === undefined || params[2] === null ? null : checkSnapshot(params[2]);
      if (snapshot !== null && typeof snapshot !== 'string') return snapshot;
      const results = params[1];
      // A race where no lane delivered every ping has nothing for the leaderboard, but is still the latest race.
      if (snapshot !== null && Array.isArray(results) && results.length === 0) {
        await saveLatestRace(db, snapshot, now);
        return { result: { board: await topLeaderboard(db, now), ranked: {} } };
      }
      const r = await submitResults(db, submitter, results, now);
      if (!r.ok) return { error: r.error };
      if (snapshot !== null) await saveLatestRace(db, snapshot, now);
      return { result: { board: r.board, ranked: r.ranked } };
    }

    case 'leaderboard_top':
      return { result: { board: await topLeaderboard(db, now), latest_race: await latestRace(db) } };

    default:
      return { error: `unsupported method: ${method}` };
  }
}
