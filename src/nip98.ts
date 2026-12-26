// NIP-98 (kind 27235) HTTP auth verification, carried over from tollbooth-relay.
import { HEX64, hexToBytes, sha256Hex, serializeForId } from './crypto';
import { schnorr } from '@noble/curves/secp256k1.js';

export const NIP98_KIND = 27235;
export const NIP98_MAX_SKEW_SECONDS = 60;

export interface Nip98Event {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export type Nip98Result = { ok: true; event: Nip98Event } | { ok: false; status: number; error: string };

function decodeBase64(value: string): string | null {
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Root path '' and '/' compare equal. */
function normalizeAuthUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${u.pathname === '' ? '/' : u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

function tagValue(tags: unknown, name: string): string | null {
  if (!Array.isArray(tags)) return null;
  for (const t of tags) if (Array.isArray(t) && t[0] === name && typeof t[1] === 'string') return t[1];
  return null;
}

/** Verify `Authorization: Nostr <base64>`: kind, id, signature, skew, u, method, payload hash. */
export async function verifyNip98(request: Request, bodyBytes: Uint8Array, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Nip98Result> {
  const fail = (error: string): Nip98Result => ({ ok: false, status: 401, error });
  const match = /^Nostr\s+(\S+)\s*$/i.exec(request.headers.get('Authorization') || '');
  if (!match) return fail('missing NIP-98 Authorization header');
  const json = decodeBase64(match[1]);
  if (json === null) return fail('malformed NIP-98 Authorization header');

  let event: any;
  try { event = JSON.parse(json); } catch { return fail('NIP-98 event is not valid JSON'); }
  if (!event || typeof event !== 'object' || Array.isArray(event)) return fail('NIP-98 event is not an object');
  if (event.kind !== NIP98_KIND) return fail('NIP-98 event must be kind 27235');
  if (typeof event.pubkey !== 'string' || !HEX64.test(event.pubkey)) return fail('invalid pubkey');
  if (typeof event.id !== 'string' || !HEX64.test(event.id)) return fail('invalid id');
  if (typeof event.sig !== 'string' || !/^[0-9a-f]{128}$/.test(event.sig)) return fail('invalid sig');
  if (!Number.isInteger(event.created_at)) return fail('invalid created_at');
  if (typeof event.content !== 'string') return fail('invalid content');
  if (!Array.isArray(event.tags) || !event.tags.every((t: unknown) => Array.isArray(t) && t.every(v => typeof v === 'string'))) {
    return fail('invalid tags');
  }

  if ((await sha256Hex(new TextEncoder().encode(serializeForId(event)))) !== event.id) return fail('NIP-98 event id does not match its contents');
  let sigOk = false;
  try { sigOk = schnorr.verify(hexToBytes(event.sig), hexToBytes(event.id), hexToBytes(event.pubkey)); } catch { sigOk = false; }
  if (!sigOk) return fail('invalid NIP-98 signature');
  if (Math.abs(nowSeconds - event.created_at) > NIP98_MAX_SKEW_SECONDS) return fail('NIP-98 event created_at is outside the allowed window');

  const u = tagValue(event.tags, 'u');
  const want = normalizeAuthUrl(request.url);
  if (!u || !want || normalizeAuthUrl(u) !== want) return fail('NIP-98 u tag does not match the request URL');
  const method = tagValue(event.tags, 'method');
  if (!method || method.toUpperCase() !== request.method.toUpperCase()) return fail('NIP-98 method tag does not match the request method');
  const payload = tagValue(event.tags, 'payload');
  if (!payload || payload !== (await sha256Hex(bodyBytes))) return fail('NIP-98 payload tag does not match the request body');
  return { ok: true, event: event as Nip98Event };
}
