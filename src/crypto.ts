// Schnorr event verification and small encoding helpers shared by the relay and NIP-98.
import { schnorr } from '@noble/curves/secp256k1.js';
import type { NostrEvent } from './types';

export const HEX64 = /^[0-9a-f]{64}$/;

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('invalid hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let s = '';
  for (const b of hash) s += b.toString(16).padStart(2, '0');
  return s;
}

export function serializeForId(e: { pubkey: string; created_at: number; kind: number; tags: string[][]; content: string }): string {
  return JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]);
}

/** True when the id matches the serialized event and the Schnorr signature verifies. */
export async function verifyEventSignature(event: NostrEvent): Promise<boolean> {
  try {
    if (!HEX64.test(event.id) || !HEX64.test(event.pubkey) || !/^[0-9a-f]{128}$/.test(event.sig)) return false;
    const id = await sha256Hex(new TextEncoder().encode(serializeForId(event)));
    if (id !== event.id) return false;
    return schnorr.verify(hexToBytes(event.sig), hexToBytes(event.id), hexToBytes(event.pubkey));
  } catch {
    return false;
  }
}
