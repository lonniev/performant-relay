var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/config.ts
var RELAY_VERSION = "0.1.0";
var RELAY_HOST = "performant.tollbooth-dpyc.org";
var CONSOLE_URL = "https://performantrelay.tollbooth-dpyc.com";
var WS_ATTACHMENT_LIMIT_BYTES = 16384;
var RELAY_REGIONS = {
  enam: { name: "relay-enam", locationHint: "enam" },
  wnam: { name: "relay-wnam", locationHint: "wnam" },
  weur: { name: "relay-weur", locationHint: "weur" },
  apac: { name: "relay-apac", locationHint: "apac" }
};
var REGION_ROUTES = [
  { continent: "NA", maxLon: -100, region: "wnam" },
  // Rockies and west
  { continent: "NA", region: "enam" },
  // Central, East (NYC/Ashburn), Caribbean
  { continent: "SA", region: "enam" },
  { continent: "EU", region: "weur" },
  { continent: "AF", region: "weur" },
  { continent: "AS", maxLon: 60, region: "weur" },
  // Middle East, Caucasus
  { continent: "AS", region: "apac" },
  { continent: "OC", region: "apac" }
];
var DEFAULT_RELAY_REGION = "enam";
var LEGACY_EASTERN_NAME = RELAY_REGIONS.enam.name;
var EASTERN_CANDIDATE_PREFIX = "relay-enam-";
var EASTERN_TARGET_COLO = "EWR";
var PLACEMENT_MAX_ATTEMPTS = 6;
var EASTERN_EDGE_COLOS = /* @__PURE__ */ new Set([
  "EWR",
  "LGA",
  "JFK",
  "BOS",
  "BDL",
  "PVD",
  "MHT",
  "BTV",
  "PWM",
  "ALB",
  "BUF",
  "SYR",
  "ROC",
  // Northeast
  "PHL",
  "ABE",
  "PIT",
  "IAD",
  "DCA",
  "BWI",
  "RIC",
  "ORF",
  // Mid-Atlantic
  "CLT",
  "RDU",
  "GSO",
  "CHS",
  "ATL",
  "SAV",
  "JAX",
  "MCO",
  "TPA",
  "MIA",
  "FLL",
  // Southeast
  "YUL",
  "YOW",
  "YYZ",
  "YQB",
  "YHZ"
  // Eastern Canada
]);
var PLACEMENT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS relay_placement (
    name TEXT PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL, colo TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_relay_placement_live ON relay_placement(state) WHERE state = 'live'`
];
var RELAY_REGION_HEADER = "X-Relay-Region";
var PEER_BATCH_LIMIT = 100;
var EPHEMERAL_FORWARD_TTL_MS = 3e4;
var DELETION_KIND = 5;
var GIFT_WRAP_KIND = 1059;
var PROTOCOL_KINDS = [
  DELETION_KIND,
  GIFT_WRAP_KIND,
  13194,
  // NIP-47 wallet info (replaceable)
  23194,
  // NIP-47 request (ephemeral)
  23195,
  // NIP-47 response (ephemeral)
  24133,
  // NIP-46 Nostr Connect (ephemeral)
  [5e3, 5999],
  // NIP-90 job requests
  [6e3, 6999],
  // NIP-90 job results
  7e3
  // NIP-90 job feedback
];
function isProtocolKind(kind) {
  return PROTOCOL_KINDS.some((k) => typeof k === "number" ? k === kind : kind >= k[0] && kind <= k[1]);
}
__name(isProtocolKind, "isProtocolKind");
function isEphemeralKind(kind) {
  return kind >= 2e4 && kind < 3e4;
}
__name(isEphemeralKind, "isEphemeralKind");
function isReplaceableKind(kind) {
  return kind === 0 || kind === 3 || kind >= 1e4 && kind < 2e4;
}
__name(isReplaceableKind, "isReplaceableKind");
function isCounterpartyReplyKind(kind) {
  return kind === GIFT_WRAP_KIND || kind === 23195 || kind === 24133 || kind >= 6e3 && kind <= 7e3;
}
__name(isCounterpartyReplyKind, "isCounterpartyReplyKind");
var MSG_KIND_NOT_ALLOWED = "blocked: kind not allowed on performant protocol relay";
var MSG_NOT_FUNDED = `blocked: pubkey not funded \u2014 purchase relay usage at ${CONSOLE_URL.replace("https://", "")}`;
var MSG_EXHAUSTED = `blocked: credits exhausted \u2014 top up at ${CONSOLE_URL.replace("https://", "")}`;
var MSG_REVOKED = "blocked: account revoked";
var EVENT_RATE_LIMIT = { perMinute: 600, burst: 200 };
var REQ_RATE_LIMIT = { perMinute: 300, burst: 100 };
var perMs = /* @__PURE__ */ __name((perMinute) => perMinute / 6e4, "perMs");
var DEFAULT_MSATS_PER_EVENT = 10;
var DEFAULT_FLUSH_INTERVAL_MS = 6e4;
var DEFAULT_FLUSH_THRESHOLD = 500;
var DEFAULT_ACCOUNT_CACHE_TTL_MS = 15e3;
var DEFAULT_INBOUND_IP_LIMIT_PER_MIN = 60;
var DEFAULT_INBOUND_RECIPIENT_LIMIT_PER_MIN = 120;
var DEFAULT_RETENTION_DAYS = {
  giftWrap: 7,
  // 1059
  dvm: 1,
  // 5000-7000
  nwcInfo: 30,
  // 13194
  other: 7
  // kind 5 deletions
};
var AUTH_TIMEOUT_MS = 6e5;
var MAX_QUERY_LIMIT = 500;
function num(value, fallback, min = 0) {
  if (value === void 0 || value.trim() === "")
    return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= min ? n : fallback;
}
__name(num, "num");
function flag(value, fallback) {
  if (value === void 0 || value.trim() === "")
    return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}
__name(flag, "flag");
var DAY = 86400;
function resolveConfig(env) {
  const e = env ?? {};
  return {
    authRequired: flag(e.ENABLE_AUTH, false),
    msatsPerEvent: num(e.MSATS_PER_EVENT, DEFAULT_MSATS_PER_EVENT),
    flushIntervalMs: num(e.METERING_FLUSH_INTERVAL_MS, DEFAULT_FLUSH_INTERVAL_MS, 1e3),
    flushThreshold: num(e.METERING_FLUSH_THRESHOLD, DEFAULT_FLUSH_THRESHOLD, 1),
    accountCacheTtlMs: num(e.ACCOUNT_CACHE_TTL_MS, DEFAULT_ACCOUNT_CACHE_TTL_MS),
    inboundIpLimitPerMin: num(e.INBOUND_IP_LIMIT_PER_MIN, DEFAULT_INBOUND_IP_LIMIT_PER_MIN, 1),
    inboundRecipientLimitPerMin: num(e.INBOUND_RECIPIENT_LIMIT_PER_MIN, DEFAULT_INBOUND_RECIPIENT_LIMIT_PER_MIN, 1),
    retentionSeconds: {
      giftWrap: num(e.RETENTION_GIFT_WRAP_DAYS, DEFAULT_RETENTION_DAYS.giftWrap) * DAY,
      dvm: num(e.RETENTION_DVM_DAYS, DEFAULT_RETENTION_DAYS.dvm) * DAY,
      nwcInfo: num(e.RETENTION_NWC_INFO_DAYS, DEFAULT_RETENTION_DAYS.nwcInfo) * DAY,
      other: num(e.RETENTION_DEFAULT_DAYS, DEFAULT_RETENTION_DAYS.other) * DAY
    }
  };
}
__name(resolveConfig, "resolveConfig");
function expirationOf(tags) {
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === "expiration" && typeof t[1] === "string" && /^\d+$/.test(t[1])) {
      return Number(t[1]);
    }
  }
  return null;
}
__name(expirationOf, "expirationOf");
function pTags(tags) {
  const out = /* @__PURE__ */ new Set();
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === "p" && typeof t[1] === "string" && /^[0-9a-fA-F]{64}$/.test(t[1])) {
      out.add(t[1].toLowerCase());
    }
  }
  return [...out];
}
__name(pTags, "pTags");

// ../pr-regional-dos/node_modules/@noble/hashes/esm/crypto.js
var crypto2 = typeof globalThis === "object" && "crypto" in globalThis ? globalThis.crypto : void 0;

// ../pr-regional-dos/node_modules/@noble/hashes/esm/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
__name(isBytes, "isBytes");
function anumber(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("positive integer expected, got " + n);
}
__name(anumber, "anumber");
function abytes(b, ...lengths) {
  if (!isBytes(b))
    throw new Error("Uint8Array expected");
  if (lengths.length > 0 && !lengths.includes(b.length))
    throw new Error("Uint8Array expected of length " + lengths + ", got length=" + b.length);
}
__name(abytes, "abytes");
function ahash(h) {
  if (typeof h !== "function" || typeof h.create !== "function")
    throw new Error("Hash should be wrapped by utils.createHasher");
  anumber(h.outputLen);
  anumber(h.blockLen);
}
__name(ahash, "ahash");
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
__name(aexists, "aexists");
function aoutput(out, instance) {
  abytes(out);
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
__name(aoutput, "aoutput");
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
__name(clean, "clean");
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
__name(createView, "createView");
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
__name(rotr, "rotr");
var hasHexBuiltin = /* @__PURE__ */ (() => (
  // @ts-ignore
  typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
))();
var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
function bytesToHex(bytes) {
  abytes(bytes);
  if (hasHexBuiltin)
    return bytes.toHex();
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += hexes[bytes[i]];
  }
  return hex;
}
__name(bytesToHex, "bytesToHex");
var asciis = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
function asciiToBase16(ch) {
  if (ch >= asciis._0 && ch <= asciis._9)
    return ch - asciis._0;
  if (ch >= asciis.A && ch <= asciis.F)
    return ch - (asciis.A - 10);
  if (ch >= asciis.a && ch <= asciis.f)
    return ch - (asciis.a - 10);
  return;
}
__name(asciiToBase16, "asciiToBase16");
function hexToBytes(hex) {
  if (typeof hex !== "string")
    throw new Error("hex string expected, got " + typeof hex);
  if (hasHexBuiltin)
    return Uint8Array.fromHex(hex);
  const hl = hex.length;
  const al = hl / 2;
  if (hl % 2)
    throw new Error("hex string expected, got unpadded hex of length " + hl);
  const array = new Uint8Array(al);
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex.charCodeAt(hi));
    const n2 = asciiToBase16(hex.charCodeAt(hi + 1));
    if (n1 === void 0 || n2 === void 0) {
      const char = hex[hi] + hex[hi + 1];
      throw new Error('hex string expected, got non-hex character "' + char + '" at index ' + hi);
    }
    array[ai] = n1 * 16 + n2;
  }
  return array;
}
__name(hexToBytes, "hexToBytes");
function utf8ToBytes(str) {
  if (typeof str !== "string")
    throw new Error("string expected");
  return new Uint8Array(new TextEncoder().encode(str));
}
__name(utf8ToBytes, "utf8ToBytes");
function toBytes(data) {
  if (typeof data === "string")
    data = utf8ToBytes(data);
  abytes(data);
  return data;
}
__name(toBytes, "toBytes");
function concatBytes(...arrays) {
  let sum = 0;
  for (let i = 0; i < arrays.length; i++) {
    const a = arrays[i];
    abytes(a);
    sum += a.length;
  }
  const res = new Uint8Array(sum);
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    const a = arrays[i];
    res.set(a, pad);
    pad += a.length;
  }
  return res;
}
__name(concatBytes, "concatBytes");
var _Hash = class _Hash {
};
__name(_Hash, "Hash");
var Hash = _Hash;
function createHasher(hashCons) {
  const hashC = /* @__PURE__ */ __name((msg) => hashCons().update(toBytes(msg)).digest(), "hashC");
  const tmp = hashCons();
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = () => hashCons();
  return hashC;
}
__name(createHasher, "createHasher");
function randomBytes(bytesLength = 32) {
  if (crypto2 && typeof crypto2.getRandomValues === "function") {
    return crypto2.getRandomValues(new Uint8Array(bytesLength));
  }
  if (crypto2 && typeof crypto2.randomBytes === "function") {
    return Uint8Array.from(crypto2.randomBytes(bytesLength));
  }
  throw new Error("crypto.getRandomValues must be defined");
}
__name(randomBytes, "randomBytes");

// ../pr-regional-dos/node_modules/@noble/hashes/esm/_md.js
function setBigUint64(view, byteOffset, value, isLE) {
  if (typeof view.setBigUint64 === "function")
    return view.setBigUint64(byteOffset, value, isLE);
  const _32n = BigInt(32);
  const _u32_max = BigInt(4294967295);
  const wh = Number(value >> _32n & _u32_max);
  const wl = Number(value & _u32_max);
  const h = isLE ? 4 : 0;
  const l = isLE ? 0 : 4;
  view.setUint32(byteOffset + h, wh, isLE);
  view.setUint32(byteOffset + l, wl, isLE);
}
__name(setBigUint64, "setBigUint64");
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
__name(Chi, "Chi");
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
__name(Maj, "Maj");
var _HashMD = class _HashMD extends Hash {
  constructor(blockLen, outputLen, padOffset, isLE) {
    super();
    this.finished = false;
    this.length = 0;
    this.pos = 0;
    this.destroyed = false;
    this.blockLen = blockLen;
    this.outputLen = outputLen;
    this.padOffset = padOffset;
    this.isLE = isLE;
    this.buffer = new Uint8Array(blockLen);
    this.view = createView(this.buffer);
  }
  update(data) {
    aexists(this);
    data = toBytes(data);
    abytes(data);
    const { view, buffer, blockLen } = this;
    const len = data.length;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        const dataView = createView(data);
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(dataView, pos);
        continue;
      }
      buffer.set(data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(view, 0);
        this.pos = 0;
      }
    }
    this.length += data.length;
    this.roundClean();
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const { buffer, view, blockLen, isLE } = this;
    let { pos } = this;
    buffer[pos++] = 128;
    clean(this.buffer.subarray(pos));
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0);
      pos = 0;
    }
    for (let i = pos; i < blockLen; i++)
      buffer[i] = 0;
    setBigUint64(view, blockLen - 8, BigInt(this.length * 8), isLE);
    this.process(view, 0);
    const oview = createView(out);
    const len = this.outputLen;
    if (len % 4)
      throw new Error("_sha2: outputLen should be aligned to 32bit");
    const outLen = len / 4;
    const state = this.get();
    if (outLen > state.length)
      throw new Error("_sha2: outputLen bigger than state");
    for (let i = 0; i < outLen; i++)
      oview.setUint32(4 * i, state[i], isLE);
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
  _cloneInto(to) {
    to || (to = new this.constructor());
    to.set(...this.get());
    const { blockLen, buffer, length, finished, destroyed, pos } = this;
    to.destroyed = destroyed;
    to.finished = finished;
    to.length = length;
    to.pos = pos;
    if (length % blockLen)
      to.buffer.set(buffer);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
};
__name(_HashMD, "HashMD");
var HashMD = _HashMD;
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
]);

// ../pr-regional-dos/node_modules/@noble/hashes/esm/sha2.js
var SHA256_K = /* @__PURE__ */ Uint32Array.from([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
var _SHA256 = class _SHA256 extends HashMD {
  constructor(outputLen = 32) {
    super(64, outputLen, 8, false);
    this.A = SHA256_IV[0] | 0;
    this.B = SHA256_IV[1] | 0;
    this.C = SHA256_IV[2] | 0;
    this.D = SHA256_IV[3] | 0;
    this.E = SHA256_IV[4] | 0;
    this.F = SHA256_IV[5] | 0;
    this.G = SHA256_IV[6] | 0;
    this.H = SHA256_IV[7] | 0;
  }
  get() {
    const { A, B, C, D, E, F, G, H } = this;
    return [A, B, C, D, E, F, G, H];
  }
  // prettier-ignore
  set(A, B, C, D, E, F, G, H) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
    this.F = F | 0;
    this.G = G | 0;
    this.H = H | 0;
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA256_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 64; i++) {
      const W15 = SHA256_W[i - 15];
      const W2 = SHA256_W[i - 2];
      const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
      const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
      SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
    }
    let { A, B, C, D, E, F, G, H } = this;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
      const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const T2 = sigma0 + Maj(A, B, C) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    F = F + this.F | 0;
    G = G + this.G | 0;
    H = H + this.H | 0;
    this.set(A, B, C, D, E, F, G, H);
  }
  roundClean() {
    clean(SHA256_W);
  }
  destroy() {
    this.set(0, 0, 0, 0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
__name(_SHA256, "SHA256");
var SHA256 = _SHA256;
var sha256 = /* @__PURE__ */ createHasher(() => new SHA256());

// ../pr-regional-dos/node_modules/@noble/hashes/esm/hmac.js
var _HMAC = class _HMAC extends Hash {
  constructor(hash, _key) {
    super();
    this.finished = false;
    this.destroyed = false;
    ahash(hash);
    const key = toBytes(_key);
    this.iHash = hash.create();
    if (typeof this.iHash.update !== "function")
      throw new Error("Expected instance of class which extends utils.Hash");
    this.blockLen = this.iHash.blockLen;
    this.outputLen = this.iHash.outputLen;
    const blockLen = this.blockLen;
    const pad = new Uint8Array(blockLen);
    pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54;
    this.iHash.update(pad);
    this.oHash = hash.create();
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54 ^ 92;
    this.oHash.update(pad);
    clean(pad);
  }
  update(buf) {
    aexists(this);
    this.iHash.update(buf);
    return this;
  }
  digestInto(out) {
    aexists(this);
    abytes(out, this.outputLen);
    this.finished = true;
    this.iHash.digestInto(out);
    this.oHash.update(out);
    this.oHash.digestInto(out);
    this.destroy();
  }
  digest() {
    const out = new Uint8Array(this.oHash.outputLen);
    this.digestInto(out);
    return out;
  }
  _cloneInto(to) {
    to || (to = Object.create(Object.getPrototypeOf(this), {}));
    const { oHash, iHash, finished, destroyed, blockLen, outputLen } = this;
    to = to;
    to.finished = finished;
    to.destroyed = destroyed;
    to.blockLen = blockLen;
    to.outputLen = outputLen;
    to.oHash = oHash._cloneInto(to.oHash);
    to.iHash = iHash._cloneInto(to.iHash);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
  destroy() {
    this.destroyed = true;
    this.oHash.destroy();
    this.iHash.destroy();
  }
};
__name(_HMAC, "HMAC");
var HMAC = _HMAC;
var hmac = /* @__PURE__ */ __name((hash, key, message) => new HMAC(hash, key).update(message).digest(), "hmac");
hmac.create = (hash, key) => new HMAC(hash, key);

// ../pr-regional-dos/node_modules/@noble/curves/esm/utils.js
var _0n = /* @__PURE__ */ BigInt(0);
var _1n = /* @__PURE__ */ BigInt(1);
function _abool2(value, title = "") {
  if (typeof value !== "boolean") {
    const prefix = title && `"${title}"`;
    throw new Error(prefix + "expected boolean, got type=" + typeof value);
  }
  return value;
}
__name(_abool2, "_abool2");
function _abytes2(value, length, title = "") {
  const bytes = isBytes(value);
  const len = value?.length;
  const needsLen = length !== void 0;
  if (!bytes || needsLen && len !== length) {
    const prefix = title && `"${title}" `;
    const ofLen = needsLen ? ` of length ${length}` : "";
    const got = bytes ? `length=${len}` : `type=${typeof value}`;
    throw new Error(prefix + "expected Uint8Array" + ofLen + ", got " + got);
  }
  return value;
}
__name(_abytes2, "_abytes2");
function numberToHexUnpadded(num3) {
  const hex = num3.toString(16);
  return hex.length & 1 ? "0" + hex : hex;
}
__name(numberToHexUnpadded, "numberToHexUnpadded");
function hexToNumber(hex) {
  if (typeof hex !== "string")
    throw new Error("hex string expected, got " + typeof hex);
  return hex === "" ? _0n : BigInt("0x" + hex);
}
__name(hexToNumber, "hexToNumber");
function bytesToNumberBE(bytes) {
  return hexToNumber(bytesToHex(bytes));
}
__name(bytesToNumberBE, "bytesToNumberBE");
function bytesToNumberLE(bytes) {
  abytes(bytes);
  return hexToNumber(bytesToHex(Uint8Array.from(bytes).reverse()));
}
__name(bytesToNumberLE, "bytesToNumberLE");
function numberToBytesBE(n, len) {
  return hexToBytes(n.toString(16).padStart(len * 2, "0"));
}
__name(numberToBytesBE, "numberToBytesBE");
function numberToBytesLE(n, len) {
  return numberToBytesBE(n, len).reverse();
}
__name(numberToBytesLE, "numberToBytesLE");
function ensureBytes(title, hex, expectedLength) {
  let res;
  if (typeof hex === "string") {
    try {
      res = hexToBytes(hex);
    } catch (e) {
      throw new Error(title + " must be hex string or Uint8Array, cause: " + e);
    }
  } else if (isBytes(hex)) {
    res = Uint8Array.from(hex);
  } else {
    throw new Error(title + " must be hex string or Uint8Array");
  }
  const len = res.length;
  if (typeof expectedLength === "number" && len !== expectedLength)
    throw new Error(title + " of length " + expectedLength + " expected, got " + len);
  return res;
}
__name(ensureBytes, "ensureBytes");
var isPosBig = /* @__PURE__ */ __name((n) => typeof n === "bigint" && _0n <= n, "isPosBig");
function inRange(n, min, max) {
  return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
}
__name(inRange, "inRange");
function aInRange(title, n, min, max) {
  if (!inRange(n, min, max))
    throw new Error("expected valid " + title + ": " + min + " <= n < " + max + ", got " + n);
}
__name(aInRange, "aInRange");
function bitLen(n) {
  let len;
  for (len = 0; n > _0n; n >>= _1n, len += 1)
    ;
  return len;
}
__name(bitLen, "bitLen");
var bitMask = /* @__PURE__ */ __name((n) => (_1n << BigInt(n)) - _1n, "bitMask");
function createHmacDrbg(hashLen, qByteLen, hmacFn) {
  if (typeof hashLen !== "number" || hashLen < 2)
    throw new Error("hashLen must be a number");
  if (typeof qByteLen !== "number" || qByteLen < 2)
    throw new Error("qByteLen must be a number");
  if (typeof hmacFn !== "function")
    throw new Error("hmacFn must be a function");
  const u8n = /* @__PURE__ */ __name((len) => new Uint8Array(len), "u8n");
  const u8of = /* @__PURE__ */ __name((byte) => Uint8Array.of(byte), "u8of");
  let v = u8n(hashLen);
  let k = u8n(hashLen);
  let i = 0;
  const reset = /* @__PURE__ */ __name(() => {
    v.fill(1);
    k.fill(0);
    i = 0;
  }, "reset");
  const h = /* @__PURE__ */ __name((...b) => hmacFn(k, v, ...b), "h");
  const reseed = /* @__PURE__ */ __name((seed = u8n(0)) => {
    k = h(u8of(0), seed);
    v = h();
    if (seed.length === 0)
      return;
    k = h(u8of(1), seed);
    v = h();
  }, "reseed");
  const gen = /* @__PURE__ */ __name(() => {
    if (i++ >= 1e3)
      throw new Error("drbg: tried 1000 values");
    let len = 0;
    const out = [];
    while (len < qByteLen) {
      v = h();
      const sl = v.slice();
      out.push(sl);
      len += v.length;
    }
    return concatBytes(...out);
  }, "gen");
  const genUntil = /* @__PURE__ */ __name((seed, pred) => {
    reset();
    reseed(seed);
    let res = void 0;
    while (!(res = pred(gen())))
      reseed();
    reset();
    return res;
  }, "genUntil");
  return genUntil;
}
__name(createHmacDrbg, "createHmacDrbg");
function _validateObject(object, fields, optFields = {}) {
  if (!object || typeof object !== "object")
    throw new Error("expected valid options object");
  function checkField(fieldName, expectedType, isOpt) {
    const val = object[fieldName];
    if (isOpt && val === void 0)
      return;
    const current = typeof val;
    if (current !== expectedType || val === null)
      throw new Error(`param "${fieldName}" is invalid: expected ${expectedType}, got ${current}`);
  }
  __name(checkField, "checkField");
  Object.entries(fields).forEach(([k, v]) => checkField(k, v, false));
  Object.entries(optFields).forEach(([k, v]) => checkField(k, v, true));
}
__name(_validateObject, "_validateObject");
function memoized(fn) {
  const map = /* @__PURE__ */ new WeakMap();
  return (arg, ...args) => {
    const val = map.get(arg);
    if (val !== void 0)
      return val;
    const computed = fn(arg, ...args);
    map.set(arg, computed);
    return computed;
  };
}
__name(memoized, "memoized");

// ../pr-regional-dos/node_modules/@noble/curves/esm/abstract/modular.js
var _0n2 = BigInt(0);
var _1n2 = BigInt(1);
var _2n = /* @__PURE__ */ BigInt(2);
var _3n = /* @__PURE__ */ BigInt(3);
var _4n = /* @__PURE__ */ BigInt(4);
var _5n = /* @__PURE__ */ BigInt(5);
var _7n = /* @__PURE__ */ BigInt(7);
var _8n = /* @__PURE__ */ BigInt(8);
var _9n = /* @__PURE__ */ BigInt(9);
var _16n = /* @__PURE__ */ BigInt(16);
function mod(a, b) {
  const result = a % b;
  return result >= _0n2 ? result : b + result;
}
__name(mod, "mod");
function pow2(x, power, modulo) {
  let res = x;
  while (power-- > _0n2) {
    res *= res;
    res %= modulo;
  }
  return res;
}
__name(pow2, "pow2");
function invert(number, modulo) {
  if (number === _0n2)
    throw new Error("invert: expected non-zero number");
  if (modulo <= _0n2)
    throw new Error("invert: expected positive modulus, got " + modulo);
  let a = mod(number, modulo);
  let b = modulo;
  let x = _0n2, y = _1n2, u = _1n2, v = _0n2;
  while (a !== _0n2) {
    const q = b / a;
    const r = b % a;
    const m = x - u * q;
    const n = y - v * q;
    b = a, a = r, x = u, y = v, u = m, v = n;
  }
  const gcd = b;
  if (gcd !== _1n2)
    throw new Error("invert: does not exist");
  return mod(x, modulo);
}
__name(invert, "invert");
function assertIsSquare(Fp, root, n) {
  if (!Fp.eql(Fp.sqr(root), n))
    throw new Error("Cannot find square root");
}
__name(assertIsSquare, "assertIsSquare");
function sqrt3mod4(Fp, n) {
  const p1div4 = (Fp.ORDER + _1n2) / _4n;
  const root = Fp.pow(n, p1div4);
  assertIsSquare(Fp, root, n);
  return root;
}
__name(sqrt3mod4, "sqrt3mod4");
function sqrt5mod8(Fp, n) {
  const p5div8 = (Fp.ORDER - _5n) / _8n;
  const n2 = Fp.mul(n, _2n);
  const v = Fp.pow(n2, p5div8);
  const nv = Fp.mul(n, v);
  const i = Fp.mul(Fp.mul(nv, _2n), v);
  const root = Fp.mul(nv, Fp.sub(i, Fp.ONE));
  assertIsSquare(Fp, root, n);
  return root;
}
__name(sqrt5mod8, "sqrt5mod8");
function sqrt9mod16(P) {
  const Fp_ = Field(P);
  const tn = tonelliShanks(P);
  const c1 = tn(Fp_, Fp_.neg(Fp_.ONE));
  const c2 = tn(Fp_, c1);
  const c3 = tn(Fp_, Fp_.neg(c1));
  const c4 = (P + _7n) / _16n;
  return (Fp, n) => {
    let tv1 = Fp.pow(n, c4);
    let tv2 = Fp.mul(tv1, c1);
    const tv3 = Fp.mul(tv1, c2);
    const tv4 = Fp.mul(tv1, c3);
    const e1 = Fp.eql(Fp.sqr(tv2), n);
    const e2 = Fp.eql(Fp.sqr(tv3), n);
    tv1 = Fp.cmov(tv1, tv2, e1);
    tv2 = Fp.cmov(tv4, tv3, e2);
    const e3 = Fp.eql(Fp.sqr(tv2), n);
    const root = Fp.cmov(tv1, tv2, e3);
    assertIsSquare(Fp, root, n);
    return root;
  };
}
__name(sqrt9mod16, "sqrt9mod16");
function tonelliShanks(P) {
  if (P < _3n)
    throw new Error("sqrt is not defined for small field");
  let Q = P - _1n2;
  let S = 0;
  while (Q % _2n === _0n2) {
    Q /= _2n;
    S++;
  }
  let Z = _2n;
  const _Fp = Field(P);
  while (FpLegendre(_Fp, Z) === 1) {
    if (Z++ > 1e3)
      throw new Error("Cannot find square root: probably non-prime P");
  }
  if (S === 1)
    return sqrt3mod4;
  let cc = _Fp.pow(Z, Q);
  const Q1div2 = (Q + _1n2) / _2n;
  return /* @__PURE__ */ __name(function tonelliSlow(Fp, n) {
    if (Fp.is0(n))
      return n;
    if (FpLegendre(Fp, n) !== 1)
      throw new Error("Cannot find square root");
    let M = S;
    let c = Fp.mul(Fp.ONE, cc);
    let t = Fp.pow(n, Q);
    let R = Fp.pow(n, Q1div2);
    while (!Fp.eql(t, Fp.ONE)) {
      if (Fp.is0(t))
        return Fp.ZERO;
      let i = 1;
      let t_tmp = Fp.sqr(t);
      while (!Fp.eql(t_tmp, Fp.ONE)) {
        i++;
        t_tmp = Fp.sqr(t_tmp);
        if (i === M)
          throw new Error("Cannot find square root");
      }
      const exponent = _1n2 << BigInt(M - i - 1);
      const b = Fp.pow(c, exponent);
      M = i;
      c = Fp.sqr(b);
      t = Fp.mul(t, c);
      R = Fp.mul(R, b);
    }
    return R;
  }, "tonelliSlow");
}
__name(tonelliShanks, "tonelliShanks");
function FpSqrt(P) {
  if (P % _4n === _3n)
    return sqrt3mod4;
  if (P % _8n === _5n)
    return sqrt5mod8;
  if (P % _16n === _9n)
    return sqrt9mod16(P);
  return tonelliShanks(P);
}
__name(FpSqrt, "FpSqrt");
var FIELD_FIELDS = [
  "create",
  "isValid",
  "is0",
  "neg",
  "inv",
  "sqrt",
  "sqr",
  "eql",
  "add",
  "sub",
  "mul",
  "pow",
  "div",
  "addN",
  "subN",
  "mulN",
  "sqrN"
];
function validateField(field) {
  const initial = {
    ORDER: "bigint",
    MASK: "bigint",
    BYTES: "number",
    BITS: "number"
  };
  const opts = FIELD_FIELDS.reduce((map, val) => {
    map[val] = "function";
    return map;
  }, initial);
  _validateObject(field, opts);
  return field;
}
__name(validateField, "validateField");
function FpPow(Fp, num3, power) {
  if (power < _0n2)
    throw new Error("invalid exponent, negatives unsupported");
  if (power === _0n2)
    return Fp.ONE;
  if (power === _1n2)
    return num3;
  let p = Fp.ONE;
  let d = num3;
  while (power > _0n2) {
    if (power & _1n2)
      p = Fp.mul(p, d);
    d = Fp.sqr(d);
    power >>= _1n2;
  }
  return p;
}
__name(FpPow, "FpPow");
function FpInvertBatch(Fp, nums, passZero = false) {
  const inverted = new Array(nums.length).fill(passZero ? Fp.ZERO : void 0);
  const multipliedAcc = nums.reduce((acc, num3, i) => {
    if (Fp.is0(num3))
      return acc;
    inverted[i] = acc;
    return Fp.mul(acc, num3);
  }, Fp.ONE);
  const invertedAcc = Fp.inv(multipliedAcc);
  nums.reduceRight((acc, num3, i) => {
    if (Fp.is0(num3))
      return acc;
    inverted[i] = Fp.mul(acc, inverted[i]);
    return Fp.mul(acc, num3);
  }, invertedAcc);
  return inverted;
}
__name(FpInvertBatch, "FpInvertBatch");
function FpLegendre(Fp, n) {
  const p1mod2 = (Fp.ORDER - _1n2) / _2n;
  const powered = Fp.pow(n, p1mod2);
  const yes = Fp.eql(powered, Fp.ONE);
  const zero = Fp.eql(powered, Fp.ZERO);
  const no = Fp.eql(powered, Fp.neg(Fp.ONE));
  if (!yes && !zero && !no)
    throw new Error("invalid Legendre symbol result");
  return yes ? 1 : zero ? 0 : -1;
}
__name(FpLegendre, "FpLegendre");
function nLength(n, nBitLength) {
  if (nBitLength !== void 0)
    anumber(nBitLength);
  const _nBitLength = nBitLength !== void 0 ? nBitLength : n.toString(2).length;
  const nByteLength = Math.ceil(_nBitLength / 8);
  return { nBitLength: _nBitLength, nByteLength };
}
__name(nLength, "nLength");
function Field(ORDER, bitLenOrOpts, isLE = false, opts = {}) {
  if (ORDER <= _0n2)
    throw new Error("invalid field: expected ORDER > 0, got " + ORDER);
  let _nbitLength = void 0;
  let _sqrt = void 0;
  let modFromBytes = false;
  let allowedLengths = void 0;
  if (typeof bitLenOrOpts === "object" && bitLenOrOpts != null) {
    if (opts.sqrt || isLE)
      throw new Error("cannot specify opts in two arguments");
    const _opts = bitLenOrOpts;
    if (_opts.BITS)
      _nbitLength = _opts.BITS;
    if (_opts.sqrt)
      _sqrt = _opts.sqrt;
    if (typeof _opts.isLE === "boolean")
      isLE = _opts.isLE;
    if (typeof _opts.modFromBytes === "boolean")
      modFromBytes = _opts.modFromBytes;
    allowedLengths = _opts.allowedLengths;
  } else {
    if (typeof bitLenOrOpts === "number")
      _nbitLength = bitLenOrOpts;
    if (opts.sqrt)
      _sqrt = opts.sqrt;
  }
  const { nBitLength: BITS, nByteLength: BYTES } = nLength(ORDER, _nbitLength);
  if (BYTES > 2048)
    throw new Error("invalid field: expected ORDER of <= 2048 bytes");
  let sqrtP;
  const f = Object.freeze({
    ORDER,
    isLE,
    BITS,
    BYTES,
    MASK: bitMask(BITS),
    ZERO: _0n2,
    ONE: _1n2,
    allowedLengths,
    create: (num3) => mod(num3, ORDER),
    isValid: (num3) => {
      if (typeof num3 !== "bigint")
        throw new Error("invalid field element: expected bigint, got " + typeof num3);
      return _0n2 <= num3 && num3 < ORDER;
    },
    is0: (num3) => num3 === _0n2,
    // is valid and invertible
    isValidNot0: (num3) => !f.is0(num3) && f.isValid(num3),
    isOdd: (num3) => (num3 & _1n2) === _1n2,
    neg: (num3) => mod(-num3, ORDER),
    eql: (lhs, rhs) => lhs === rhs,
    sqr: (num3) => mod(num3 * num3, ORDER),
    add: (lhs, rhs) => mod(lhs + rhs, ORDER),
    sub: (lhs, rhs) => mod(lhs - rhs, ORDER),
    mul: (lhs, rhs) => mod(lhs * rhs, ORDER),
    pow: (num3, power) => FpPow(f, num3, power),
    div: (lhs, rhs) => mod(lhs * invert(rhs, ORDER), ORDER),
    // Same as above, but doesn't normalize
    sqrN: (num3) => num3 * num3,
    addN: (lhs, rhs) => lhs + rhs,
    subN: (lhs, rhs) => lhs - rhs,
    mulN: (lhs, rhs) => lhs * rhs,
    inv: (num3) => invert(num3, ORDER),
    sqrt: _sqrt || ((n) => {
      if (!sqrtP)
        sqrtP = FpSqrt(ORDER);
      return sqrtP(f, n);
    }),
    toBytes: (num3) => isLE ? numberToBytesLE(num3, BYTES) : numberToBytesBE(num3, BYTES),
    fromBytes: (bytes, skipValidation = true) => {
      if (allowedLengths) {
        if (!allowedLengths.includes(bytes.length) || bytes.length > BYTES) {
          throw new Error("Field.fromBytes: expected " + allowedLengths + " bytes, got " + bytes.length);
        }
        const padded = new Uint8Array(BYTES);
        padded.set(bytes, isLE ? 0 : padded.length - bytes.length);
        bytes = padded;
      }
      if (bytes.length !== BYTES)
        throw new Error("Field.fromBytes: expected " + BYTES + " bytes, got " + bytes.length);
      let scalar = isLE ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
      if (modFromBytes)
        scalar = mod(scalar, ORDER);
      if (!skipValidation) {
        if (!f.isValid(scalar))
          throw new Error("invalid field element: outside of range 0..ORDER");
      }
      return scalar;
    },
    // TODO: we don't need it here, move out to separate fn
    invertBatch: (lst) => FpInvertBatch(f, lst),
    // We can't move this out because Fp6, Fp12 implement it
    // and it's unclear what to return in there.
    cmov: (a, b, c) => c ? b : a
  });
  return Object.freeze(f);
}
__name(Field, "Field");
function getFieldBytesLength(fieldOrder) {
  if (typeof fieldOrder !== "bigint")
    throw new Error("field order must be bigint");
  const bitLength = fieldOrder.toString(2).length;
  return Math.ceil(bitLength / 8);
}
__name(getFieldBytesLength, "getFieldBytesLength");
function getMinHashLength(fieldOrder) {
  const length = getFieldBytesLength(fieldOrder);
  return length + Math.ceil(length / 2);
}
__name(getMinHashLength, "getMinHashLength");
function mapHashToField(key, fieldOrder, isLE = false) {
  const len = key.length;
  const fieldLen = getFieldBytesLength(fieldOrder);
  const minLen = getMinHashLength(fieldOrder);
  if (len < 16 || len < minLen || len > 1024)
    throw new Error("expected " + minLen + "-1024 bytes of input, got " + len);
  const num3 = isLE ? bytesToNumberLE(key) : bytesToNumberBE(key);
  const reduced = mod(num3, fieldOrder - _1n2) + _1n2;
  return isLE ? numberToBytesLE(reduced, fieldLen) : numberToBytesBE(reduced, fieldLen);
}
__name(mapHashToField, "mapHashToField");

// ../pr-regional-dos/node_modules/@noble/curves/esm/abstract/curve.js
var _0n3 = BigInt(0);
var _1n3 = BigInt(1);
function negateCt(condition, item) {
  const neg = item.negate();
  return condition ? neg : item;
}
__name(negateCt, "negateCt");
function normalizeZ(c, points) {
  const invertedZs = FpInvertBatch(c.Fp, points.map((p) => p.Z));
  return points.map((p, i) => c.fromAffine(p.toAffine(invertedZs[i])));
}
__name(normalizeZ, "normalizeZ");
function validateW(W, bits) {
  if (!Number.isSafeInteger(W) || W <= 0 || W > bits)
    throw new Error("invalid window size, expected [1.." + bits + "], got W=" + W);
}
__name(validateW, "validateW");
function calcWOpts(W, scalarBits) {
  validateW(W, scalarBits);
  const windows = Math.ceil(scalarBits / W) + 1;
  const windowSize = 2 ** (W - 1);
  const maxNumber = 2 ** W;
  const mask = bitMask(W);
  const shiftBy = BigInt(W);
  return { windows, windowSize, mask, maxNumber, shiftBy };
}
__name(calcWOpts, "calcWOpts");
function calcOffsets(n, window, wOpts) {
  const { windowSize, mask, maxNumber, shiftBy } = wOpts;
  let wbits = Number(n & mask);
  let nextN = n >> shiftBy;
  if (wbits > windowSize) {
    wbits -= maxNumber;
    nextN += _1n3;
  }
  const offsetStart = window * windowSize;
  const offset = offsetStart + Math.abs(wbits) - 1;
  const isZero = wbits === 0;
  const isNeg = wbits < 0;
  const isNegF = window % 2 !== 0;
  const offsetF = offsetStart;
  return { nextN, offset, isZero, isNeg, isNegF, offsetF };
}
__name(calcOffsets, "calcOffsets");
function validateMSMPoints(points, c) {
  if (!Array.isArray(points))
    throw new Error("array expected");
  points.forEach((p, i) => {
    if (!(p instanceof c))
      throw new Error("invalid point at index " + i);
  });
}
__name(validateMSMPoints, "validateMSMPoints");
function validateMSMScalars(scalars, field) {
  if (!Array.isArray(scalars))
    throw new Error("array of scalars expected");
  scalars.forEach((s, i) => {
    if (!field.isValid(s))
      throw new Error("invalid scalar at index " + i);
  });
}
__name(validateMSMScalars, "validateMSMScalars");
var pointPrecomputes = /* @__PURE__ */ new WeakMap();
var pointWindowSizes = /* @__PURE__ */ new WeakMap();
function getW(P) {
  return pointWindowSizes.get(P) || 1;
}
__name(getW, "getW");
function assert0(n) {
  if (n !== _0n3)
    throw new Error("invalid wNAF");
}
__name(assert0, "assert0");
var _wNAF = class _wNAF {
  // Parametrized with a given Point class (not individual point)
  constructor(Point, bits) {
    this.BASE = Point.BASE;
    this.ZERO = Point.ZERO;
    this.Fn = Point.Fn;
    this.bits = bits;
  }
  // non-const time multiplication ladder
  _unsafeLadder(elm, n, p = this.ZERO) {
    let d = elm;
    while (n > _0n3) {
      if (n & _1n3)
        p = p.add(d);
      d = d.double();
      n >>= _1n3;
    }
    return p;
  }
  /**
   * Creates a wNAF precomputation window. Used for caching.
   * Default window size is set by `utils.precompute()` and is equal to 8.
   * Number of precomputed points depends on the curve size:
   * 2^(𝑊−1) * (Math.ceil(𝑛 / 𝑊) + 1), where:
   * - 𝑊 is the window size
   * - 𝑛 is the bitlength of the curve order.
   * For a 256-bit curve and window size 8, the number of precomputed points is 128 * 33 = 4224.
   * @param point Point instance
   * @param W window size
   * @returns precomputed point tables flattened to a single array
   */
  precomputeWindow(point, W) {
    const { windows, windowSize } = calcWOpts(W, this.bits);
    const points = [];
    let p = point;
    let base = p;
    for (let window = 0; window < windows; window++) {
      base = p;
      points.push(base);
      for (let i = 1; i < windowSize; i++) {
        base = base.add(p);
        points.push(base);
      }
      p = base.double();
    }
    return points;
  }
  /**
   * Implements ec multiplication using precomputed tables and w-ary non-adjacent form.
   * More compact implementation:
   * https://github.com/paulmillr/noble-secp256k1/blob/47cb1669b6e506ad66b35fe7d76132ae97465da2/index.ts#L502-L541
   * @returns real and fake (for const-time) points
   */
  wNAF(W, precomputes, n) {
    if (!this.Fn.isValid(n))
      throw new Error("invalid scalar");
    let p = this.ZERO;
    let f = this.BASE;
    const wo = calcWOpts(W, this.bits);
    for (let window = 0; window < wo.windows; window++) {
      const { nextN, offset, isZero, isNeg, isNegF, offsetF } = calcOffsets(n, window, wo);
      n = nextN;
      if (isZero) {
        f = f.add(negateCt(isNegF, precomputes[offsetF]));
      } else {
        p = p.add(negateCt(isNeg, precomputes[offset]));
      }
    }
    assert0(n);
    return { p, f };
  }
  /**
   * Implements ec unsafe (non const-time) multiplication using precomputed tables and w-ary non-adjacent form.
   * @param acc accumulator point to add result of multiplication
   * @returns point
   */
  wNAFUnsafe(W, precomputes, n, acc = this.ZERO) {
    const wo = calcWOpts(W, this.bits);
    for (let window = 0; window < wo.windows; window++) {
      if (n === _0n3)
        break;
      const { nextN, offset, isZero, isNeg } = calcOffsets(n, window, wo);
      n = nextN;
      if (isZero) {
        continue;
      } else {
        const item = precomputes[offset];
        acc = acc.add(isNeg ? item.negate() : item);
      }
    }
    assert0(n);
    return acc;
  }
  getPrecomputes(W, point, transform) {
    let comp = pointPrecomputes.get(point);
    if (!comp) {
      comp = this.precomputeWindow(point, W);
      if (W !== 1) {
        if (typeof transform === "function")
          comp = transform(comp);
        pointPrecomputes.set(point, comp);
      }
    }
    return comp;
  }
  cached(point, scalar, transform) {
    const W = getW(point);
    return this.wNAF(W, this.getPrecomputes(W, point, transform), scalar);
  }
  unsafe(point, scalar, transform, prev) {
    const W = getW(point);
    if (W === 1)
      return this._unsafeLadder(point, scalar, prev);
    return this.wNAFUnsafe(W, this.getPrecomputes(W, point, transform), scalar, prev);
  }
  // We calculate precomputes for elliptic curve point multiplication
  // using windowed method. This specifies window size and
  // stores precomputed values. Usually only base point would be precomputed.
  createCache(P, W) {
    validateW(W, this.bits);
    pointWindowSizes.set(P, W);
    pointPrecomputes.delete(P);
  }
  hasCache(elm) {
    return getW(elm) !== 1;
  }
};
__name(_wNAF, "wNAF");
var wNAF = _wNAF;
function mulEndoUnsafe(Point, point, k1, k2) {
  let acc = point;
  let p1 = Point.ZERO;
  let p2 = Point.ZERO;
  while (k1 > _0n3 || k2 > _0n3) {
    if (k1 & _1n3)
      p1 = p1.add(acc);
    if (k2 & _1n3)
      p2 = p2.add(acc);
    acc = acc.double();
    k1 >>= _1n3;
    k2 >>= _1n3;
  }
  return { p1, p2 };
}
__name(mulEndoUnsafe, "mulEndoUnsafe");
function pippenger(c, fieldN, points, scalars) {
  validateMSMPoints(points, c);
  validateMSMScalars(scalars, fieldN);
  const plength = points.length;
  const slength = scalars.length;
  if (plength !== slength)
    throw new Error("arrays of points and scalars must have equal length");
  const zero = c.ZERO;
  const wbits = bitLen(BigInt(plength));
  let windowSize = 1;
  if (wbits > 12)
    windowSize = wbits - 3;
  else if (wbits > 4)
    windowSize = wbits - 2;
  else if (wbits > 0)
    windowSize = 2;
  const MASK = bitMask(windowSize);
  const buckets = new Array(Number(MASK) + 1).fill(zero);
  const lastBits = Math.floor((fieldN.BITS - 1) / windowSize) * windowSize;
  let sum = zero;
  for (let i = lastBits; i >= 0; i -= windowSize) {
    buckets.fill(zero);
    for (let j = 0; j < slength; j++) {
      const scalar = scalars[j];
      const wbits2 = Number(scalar >> BigInt(i) & MASK);
      buckets[wbits2] = buckets[wbits2].add(points[j]);
    }
    let resI = zero;
    for (let j = buckets.length - 1, sumI = zero; j > 0; j--) {
      sumI = sumI.add(buckets[j]);
      resI = resI.add(sumI);
    }
    sum = sum.add(resI);
    if (i !== 0)
      for (let j = 0; j < windowSize; j++)
        sum = sum.double();
  }
  return sum;
}
__name(pippenger, "pippenger");
function createField(order, field, isLE) {
  if (field) {
    if (field.ORDER !== order)
      throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
    validateField(field);
    return field;
  } else {
    return Field(order, { isLE });
  }
}
__name(createField, "createField");
function _createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
  if (FpFnLE === void 0)
    FpFnLE = type === "edwards";
  if (!CURVE || typeof CURVE !== "object")
    throw new Error(`expected valid ${type} CURVE object`);
  for (const p of ["p", "n", "h"]) {
    const val = CURVE[p];
    if (!(typeof val === "bigint" && val > _0n3))
      throw new Error(`CURVE.${p} must be positive bigint`);
  }
  const Fp = createField(CURVE.p, curveOpts.Fp, FpFnLE);
  const Fn = createField(CURVE.n, curveOpts.Fn, FpFnLE);
  const _b = type === "weierstrass" ? "b" : "d";
  const params = ["Gx", "Gy", "a", _b];
  for (const p of params) {
    if (!Fp.isValid(CURVE[p]))
      throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
  }
  CURVE = Object.freeze(Object.assign({}, CURVE));
  return { CURVE, Fp, Fn };
}
__name(_createCurveFields, "_createCurveFields");

// ../pr-regional-dos/node_modules/@noble/curves/esm/abstract/weierstrass.js
var divNearest = /* @__PURE__ */ __name((num3, den) => (num3 + (num3 >= 0 ? den : -den) / _2n2) / den, "divNearest");
function _splitEndoScalar(k, basis, n) {
  const [[a1, b1], [a2, b2]] = basis;
  const c1 = divNearest(b2 * k, n);
  const c2 = divNearest(-b1 * k, n);
  let k1 = k - c1 * a1 - c2 * a2;
  let k2 = -c1 * b1 - c2 * b2;
  const k1neg = k1 < _0n4;
  const k2neg = k2 < _0n4;
  if (k1neg)
    k1 = -k1;
  if (k2neg)
    k2 = -k2;
  const MAX_NUM = bitMask(Math.ceil(bitLen(n) / 2)) + _1n4;
  if (k1 < _0n4 || k1 >= MAX_NUM || k2 < _0n4 || k2 >= MAX_NUM) {
    throw new Error("splitScalar (endomorphism): failed, k=" + k);
  }
  return { k1neg, k1, k2neg, k2 };
}
__name(_splitEndoScalar, "_splitEndoScalar");
function validateSigFormat(format) {
  if (!["compact", "recovered", "der"].includes(format))
    throw new Error('Signature format must be "compact", "recovered", or "der"');
  return format;
}
__name(validateSigFormat, "validateSigFormat");
function validateSigOpts(opts, def) {
  const optsn = {};
  for (let optName of Object.keys(def)) {
    optsn[optName] = opts[optName] === void 0 ? def[optName] : opts[optName];
  }
  _abool2(optsn.lowS, "lowS");
  _abool2(optsn.prehash, "prehash");
  if (optsn.format !== void 0)
    validateSigFormat(optsn.format);
  return optsn;
}
__name(validateSigOpts, "validateSigOpts");
var _DERErr = class _DERErr extends Error {
  constructor(m = "") {
    super(m);
  }
};
__name(_DERErr, "DERErr");
var DERErr = _DERErr;
var DER = {
  // asn.1 DER encoding utils
  Err: DERErr,
  // Basic building block is TLV (Tag-Length-Value)
  _tlv: {
    encode: (tag, data) => {
      const { Err: E } = DER;
      if (tag < 0 || tag > 256)
        throw new E("tlv.encode: wrong tag");
      if (data.length & 1)
        throw new E("tlv.encode: unpadded data");
      const dataLen = data.length / 2;
      const len = numberToHexUnpadded(dataLen);
      if (len.length / 2 & 128)
        throw new E("tlv.encode: long form length too big");
      const lenLen = dataLen > 127 ? numberToHexUnpadded(len.length / 2 | 128) : "";
      const t = numberToHexUnpadded(tag);
      return t + lenLen + len + data;
    },
    // v - value, l - left bytes (unparsed)
    decode(tag, data) {
      const { Err: E } = DER;
      let pos = 0;
      if (tag < 0 || tag > 256)
        throw new E("tlv.encode: wrong tag");
      if (data.length < 2 || data[pos++] !== tag)
        throw new E("tlv.decode: wrong tlv");
      const first2 = data[pos++];
      const isLong = !!(first2 & 128);
      let length = 0;
      if (!isLong)
        length = first2;
      else {
        const lenLen = first2 & 127;
        if (!lenLen)
          throw new E("tlv.decode(long): indefinite length not supported");
        if (lenLen > 4)
          throw new E("tlv.decode(long): byte length is too big");
        const lengthBytes = data.subarray(pos, pos + lenLen);
        if (lengthBytes.length !== lenLen)
          throw new E("tlv.decode: length bytes not complete");
        if (lengthBytes[0] === 0)
          throw new E("tlv.decode(long): zero leftmost byte");
        for (const b of lengthBytes)
          length = length << 8 | b;
        pos += lenLen;
        if (length < 128)
          throw new E("tlv.decode(long): not minimal encoding");
      }
      const v = data.subarray(pos, pos + length);
      if (v.length !== length)
        throw new E("tlv.decode: wrong value length");
      return { v, l: data.subarray(pos + length) };
    }
  },
  // https://crypto.stackexchange.com/a/57734 Leftmost bit of first byte is 'negative' flag,
  // since we always use positive integers here. It must always be empty:
  // - add zero byte if exists
  // - if next byte doesn't have a flag, leading zero is not allowed (minimal encoding)
  _int: {
    encode(num3) {
      const { Err: E } = DER;
      if (num3 < _0n4)
        throw new E("integer: negative integers are not allowed");
      let hex = numberToHexUnpadded(num3);
      if (Number.parseInt(hex[0], 16) & 8)
        hex = "00" + hex;
      if (hex.length & 1)
        throw new E("unexpected DER parsing assertion: unpadded hex");
      return hex;
    },
    decode(data) {
      const { Err: E } = DER;
      if (data[0] & 128)
        throw new E("invalid signature integer: negative");
      if (data[0] === 0 && !(data[1] & 128))
        throw new E("invalid signature integer: unnecessary leading zero");
      return bytesToNumberBE(data);
    }
  },
  toSig(hex) {
    const { Err: E, _int: int, _tlv: tlv } = DER;
    const data = ensureBytes("signature", hex);
    const { v: seqBytes, l: seqLeftBytes } = tlv.decode(48, data);
    if (seqLeftBytes.length)
      throw new E("invalid signature: left bytes after parsing");
    const { v: rBytes, l: rLeftBytes } = tlv.decode(2, seqBytes);
    const { v: sBytes, l: sLeftBytes } = tlv.decode(2, rLeftBytes);
    if (sLeftBytes.length)
      throw new E("invalid signature: left bytes after parsing");
    return { r: int.decode(rBytes), s: int.decode(sBytes) };
  },
  hexFromSig(sig) {
    const { _tlv: tlv, _int: int } = DER;
    const rs = tlv.encode(2, int.encode(sig.r));
    const ss = tlv.encode(2, int.encode(sig.s));
    const seq = rs + ss;
    return tlv.encode(48, seq);
  }
};
var _0n4 = BigInt(0);
var _1n4 = BigInt(1);
var _2n2 = BigInt(2);
var _3n2 = BigInt(3);
var _4n2 = BigInt(4);
function _normFnElement(Fn, key) {
  const { BYTES: expected } = Fn;
  let num3;
  if (typeof key === "bigint") {
    num3 = key;
  } else {
    let bytes = ensureBytes("private key", key);
    try {
      num3 = Fn.fromBytes(bytes);
    } catch (error) {
      throw new Error(`invalid private key: expected ui8a of size ${expected}, got ${typeof key}`);
    }
  }
  if (!Fn.isValidNot0(num3))
    throw new Error("invalid private key: out of range [1..N-1]");
  return num3;
}
__name(_normFnElement, "_normFnElement");
function weierstrassN(params, extraOpts = {}) {
  const validated = _createCurveFields("weierstrass", params, extraOpts);
  const { Fp, Fn } = validated;
  let CURVE = validated.CURVE;
  const { h: cofactor, n: CURVE_ORDER } = CURVE;
  _validateObject(extraOpts, {}, {
    allowInfinityPoint: "boolean",
    clearCofactor: "function",
    isTorsionFree: "function",
    fromBytes: "function",
    toBytes: "function",
    endo: "object",
    wrapPrivateKey: "boolean"
  });
  const { endo } = extraOpts;
  if (endo) {
    if (!Fp.is0(CURVE.a) || typeof endo.beta !== "bigint" || !Array.isArray(endo.basises)) {
      throw new Error('invalid endo: expected "beta": bigint and "basises": array');
    }
  }
  const lengths = getWLengths(Fp, Fn);
  function assertCompressionIsSupported() {
    if (!Fp.isOdd)
      throw new Error("compression is not supported: Field does not have .isOdd()");
  }
  __name(assertCompressionIsSupported, "assertCompressionIsSupported");
  function pointToBytes2(_c, point, isCompressed) {
    const { x, y } = point.toAffine();
    const bx = Fp.toBytes(x);
    _abool2(isCompressed, "isCompressed");
    if (isCompressed) {
      assertCompressionIsSupported();
      const hasEvenY = !Fp.isOdd(y);
      return concatBytes(pprefix(hasEvenY), bx);
    } else {
      return concatBytes(Uint8Array.of(4), bx, Fp.toBytes(y));
    }
  }
  __name(pointToBytes2, "pointToBytes");
  function pointFromBytes(bytes) {
    _abytes2(bytes, void 0, "Point");
    const { publicKey: comp, publicKeyUncompressed: uncomp } = lengths;
    const length = bytes.length;
    const head = bytes[0];
    const tail = bytes.subarray(1);
    if (length === comp && (head === 2 || head === 3)) {
      const x = Fp.fromBytes(tail);
      if (!Fp.isValid(x))
        throw new Error("bad point: is not on curve, wrong x");
      const y2 = weierstrassEquation(x);
      let y;
      try {
        y = Fp.sqrt(y2);
      } catch (sqrtError) {
        const err = sqrtError instanceof Error ? ": " + sqrtError.message : "";
        throw new Error("bad point: is not on curve, sqrt error" + err);
      }
      assertCompressionIsSupported();
      const isYOdd = Fp.isOdd(y);
      const isHeadOdd = (head & 1) === 1;
      if (isHeadOdd !== isYOdd)
        y = Fp.neg(y);
      return { x, y };
    } else if (length === uncomp && head === 4) {
      const L = Fp.BYTES;
      const x = Fp.fromBytes(tail.subarray(0, L));
      const y = Fp.fromBytes(tail.subarray(L, L * 2));
      if (!isValidXY(x, y))
        throw new Error("bad point: is not on curve");
      return { x, y };
    } else {
      throw new Error(`bad point: got length ${length}, expected compressed=${comp} or uncompressed=${uncomp}`);
    }
  }
  __name(pointFromBytes, "pointFromBytes");
  const encodePoint = extraOpts.toBytes || pointToBytes2;
  const decodePoint = extraOpts.fromBytes || pointFromBytes;
  function weierstrassEquation(x) {
    const x2 = Fp.sqr(x);
    const x3 = Fp.mul(x2, x);
    return Fp.add(Fp.add(x3, Fp.mul(x, CURVE.a)), CURVE.b);
  }
  __name(weierstrassEquation, "weierstrassEquation");
  function isValidXY(x, y) {
    const left = Fp.sqr(y);
    const right = weierstrassEquation(x);
    return Fp.eql(left, right);
  }
  __name(isValidXY, "isValidXY");
  if (!isValidXY(CURVE.Gx, CURVE.Gy))
    throw new Error("bad curve params: generator point");
  const _4a3 = Fp.mul(Fp.pow(CURVE.a, _3n2), _4n2);
  const _27b2 = Fp.mul(Fp.sqr(CURVE.b), BigInt(27));
  if (Fp.is0(Fp.add(_4a3, _27b2)))
    throw new Error("bad curve params: a or b");
  function acoord(title, n, banZero = false) {
    if (!Fp.isValid(n) || banZero && Fp.is0(n))
      throw new Error(`bad point coordinate ${title}`);
    return n;
  }
  __name(acoord, "acoord");
  function aprjpoint(other) {
    if (!(other instanceof Point))
      throw new Error("ProjectivePoint expected");
  }
  __name(aprjpoint, "aprjpoint");
  function splitEndoScalarN(k) {
    if (!endo || !endo.basises)
      throw new Error("no endo");
    return _splitEndoScalar(k, endo.basises, Fn.ORDER);
  }
  __name(splitEndoScalarN, "splitEndoScalarN");
  const toAffineMemo = memoized((p, iz) => {
    const { X, Y, Z } = p;
    if (Fp.eql(Z, Fp.ONE))
      return { x: X, y: Y };
    const is0 = p.is0();
    if (iz == null)
      iz = is0 ? Fp.ONE : Fp.inv(Z);
    const x = Fp.mul(X, iz);
    const y = Fp.mul(Y, iz);
    const zz = Fp.mul(Z, iz);
    if (is0)
      return { x: Fp.ZERO, y: Fp.ZERO };
    if (!Fp.eql(zz, Fp.ONE))
      throw new Error("invZ was invalid");
    return { x, y };
  });
  const assertValidMemo = memoized((p) => {
    if (p.is0()) {
      if (extraOpts.allowInfinityPoint && !Fp.is0(p.Y))
        return;
      throw new Error("bad point: ZERO");
    }
    const { x, y } = p.toAffine();
    if (!Fp.isValid(x) || !Fp.isValid(y))
      throw new Error("bad point: x or y not field elements");
    if (!isValidXY(x, y))
      throw new Error("bad point: equation left != right");
    if (!p.isTorsionFree())
      throw new Error("bad point: not in prime-order subgroup");
    return true;
  });
  function finishEndo(endoBeta, k1p, k2p, k1neg, k2neg) {
    k2p = new Point(Fp.mul(k2p.X, endoBeta), k2p.Y, k2p.Z);
    k1p = negateCt(k1neg, k1p);
    k2p = negateCt(k2neg, k2p);
    return k1p.add(k2p);
  }
  __name(finishEndo, "finishEndo");
  const _Point = class _Point {
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    constructor(X, Y, Z) {
      this.X = acoord("x", X);
      this.Y = acoord("y", Y, true);
      this.Z = acoord("z", Z);
      Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    static fromAffine(p) {
      const { x, y } = p || {};
      if (!p || !Fp.isValid(x) || !Fp.isValid(y))
        throw new Error("invalid affine point");
      if (p instanceof _Point)
        throw new Error("projective point not allowed");
      if (Fp.is0(x) && Fp.is0(y))
        return _Point.ZERO;
      return new _Point(x, y, Fp.ONE);
    }
    static fromBytes(bytes) {
      const P = _Point.fromAffine(decodePoint(_abytes2(bytes, void 0, "point")));
      P.assertValidity();
      return P;
    }
    static fromHex(hex) {
      return _Point.fromBytes(ensureBytes("pointHex", hex));
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    /**
     *
     * @param windowSize
     * @param isLazy true will defer table computation until the first multiplication
     * @returns
     */
    precompute(windowSize = 8, isLazy = true) {
      wnaf.createCache(this, windowSize);
      if (!isLazy)
        this.multiply(_3n2);
      return this;
    }
    // TODO: return `this`
    /** A point on curve is valid if it conforms to equation. */
    assertValidity() {
      assertValidMemo(this);
    }
    hasEvenY() {
      const { y } = this.toAffine();
      if (!Fp.isOdd)
        throw new Error("Field doesn't support isOdd");
      return !Fp.isOdd(y);
    }
    /** Compare one point to another. */
    equals(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      const U1 = Fp.eql(Fp.mul(X1, Z2), Fp.mul(X2, Z1));
      const U2 = Fp.eql(Fp.mul(Y1, Z2), Fp.mul(Y2, Z1));
      return U1 && U2;
    }
    /** Flips point to one corresponding to (x, -y) in Affine coordinates. */
    negate() {
      return new _Point(this.X, Fp.neg(this.Y), this.Z);
    }
    // Renes-Costello-Batina exception-free doubling formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 3
    // Cost: 8M + 3S + 3*a + 2*b3 + 15add.
    double() {
      const { a, b } = CURVE;
      const b3 = Fp.mul(b, _3n2);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
      let t0 = Fp.mul(X1, X1);
      let t1 = Fp.mul(Y1, Y1);
      let t2 = Fp.mul(Z1, Z1);
      let t3 = Fp.mul(X1, Y1);
      t3 = Fp.add(t3, t3);
      Z3 = Fp.mul(X1, Z1);
      Z3 = Fp.add(Z3, Z3);
      X3 = Fp.mul(a, Z3);
      Y3 = Fp.mul(b3, t2);
      Y3 = Fp.add(X3, Y3);
      X3 = Fp.sub(t1, Y3);
      Y3 = Fp.add(t1, Y3);
      Y3 = Fp.mul(X3, Y3);
      X3 = Fp.mul(t3, X3);
      Z3 = Fp.mul(b3, Z3);
      t2 = Fp.mul(a, t2);
      t3 = Fp.sub(t0, t2);
      t3 = Fp.mul(a, t3);
      t3 = Fp.add(t3, Z3);
      Z3 = Fp.add(t0, t0);
      t0 = Fp.add(Z3, t0);
      t0 = Fp.add(t0, t2);
      t0 = Fp.mul(t0, t3);
      Y3 = Fp.add(Y3, t0);
      t2 = Fp.mul(Y1, Z1);
      t2 = Fp.add(t2, t2);
      t0 = Fp.mul(t2, t3);
      X3 = Fp.sub(X3, t0);
      Z3 = Fp.mul(t2, t1);
      Z3 = Fp.add(Z3, Z3);
      Z3 = Fp.add(Z3, Z3);
      return new _Point(X3, Y3, Z3);
    }
    // Renes-Costello-Batina exception-free addition formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 1
    // Cost: 12M + 0S + 3*a + 3*b3 + 23add.
    add(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
      const a = CURVE.a;
      const b3 = Fp.mul(CURVE.b, _3n2);
      let t0 = Fp.mul(X1, X2);
      let t1 = Fp.mul(Y1, Y2);
      let t2 = Fp.mul(Z1, Z2);
      let t3 = Fp.add(X1, Y1);
      let t4 = Fp.add(X2, Y2);
      t3 = Fp.mul(t3, t4);
      t4 = Fp.add(t0, t1);
      t3 = Fp.sub(t3, t4);
      t4 = Fp.add(X1, Z1);
      let t5 = Fp.add(X2, Z2);
      t4 = Fp.mul(t4, t5);
      t5 = Fp.add(t0, t2);
      t4 = Fp.sub(t4, t5);
      t5 = Fp.add(Y1, Z1);
      X3 = Fp.add(Y2, Z2);
      t5 = Fp.mul(t5, X3);
      X3 = Fp.add(t1, t2);
      t5 = Fp.sub(t5, X3);
      Z3 = Fp.mul(a, t4);
      X3 = Fp.mul(b3, t2);
      Z3 = Fp.add(X3, Z3);
      X3 = Fp.sub(t1, Z3);
      Z3 = Fp.add(t1, Z3);
      Y3 = Fp.mul(X3, Z3);
      t1 = Fp.add(t0, t0);
      t1 = Fp.add(t1, t0);
      t2 = Fp.mul(a, t2);
      t4 = Fp.mul(b3, t4);
      t1 = Fp.add(t1, t2);
      t2 = Fp.sub(t0, t2);
      t2 = Fp.mul(a, t2);
      t4 = Fp.add(t4, t2);
      t0 = Fp.mul(t1, t4);
      Y3 = Fp.add(Y3, t0);
      t0 = Fp.mul(t5, t4);
      X3 = Fp.mul(t3, X3);
      X3 = Fp.sub(X3, t0);
      t0 = Fp.mul(t3, t1);
      Z3 = Fp.mul(t5, Z3);
      Z3 = Fp.add(Z3, t0);
      return new _Point(X3, Y3, Z3);
    }
    subtract(other) {
      return this.add(other.negate());
    }
    is0() {
      return this.equals(_Point.ZERO);
    }
    /**
     * Constant time multiplication.
     * Uses wNAF method. Windowed method may be 10% faster,
     * but takes 2x longer to generate and consumes 2x memory.
     * Uses precomputes when available.
     * Uses endomorphism for Koblitz curves.
     * @param scalar by which the point would be multiplied
     * @returns New point
     */
    multiply(scalar) {
      const { endo: endo2 } = extraOpts;
      if (!Fn.isValidNot0(scalar))
        throw new Error("invalid scalar: out of range");
      let point, fake;
      const mul = /* @__PURE__ */ __name((n) => wnaf.cached(this, n, (p) => normalizeZ(_Point, p)), "mul");
      if (endo2) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(scalar);
        const { p: k1p, f: k1f } = mul(k1);
        const { p: k2p, f: k2f } = mul(k2);
        fake = k1f.add(k2f);
        point = finishEndo(endo2.beta, k1p, k2p, k1neg, k2neg);
      } else {
        const { p, f } = mul(scalar);
        point = p;
        fake = f;
      }
      return normalizeZ(_Point, [point, fake])[0];
    }
    /**
     * Non-constant-time multiplication. Uses double-and-add algorithm.
     * It's faster, but should only be used when you don't care about
     * an exposed secret key e.g. sig verification, which works over *public* keys.
     */
    multiplyUnsafe(sc) {
      const { endo: endo2 } = extraOpts;
      const p = this;
      if (!Fn.isValid(sc))
        throw new Error("invalid scalar: out of range");
      if (sc === _0n4 || p.is0())
        return _Point.ZERO;
      if (sc === _1n4)
        return p;
      if (wnaf.hasCache(this))
        return this.multiply(sc);
      if (endo2) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(sc);
        const { p1, p2 } = mulEndoUnsafe(_Point, p, k1, k2);
        return finishEndo(endo2.beta, p1, p2, k1neg, k2neg);
      } else {
        return wnaf.unsafe(p, sc);
      }
    }
    multiplyAndAddUnsafe(Q, a, b) {
      const sum = this.multiplyUnsafe(a).add(Q.multiplyUnsafe(b));
      return sum.is0() ? void 0 : sum;
    }
    /**
     * Converts Projective point to affine (x, y) coordinates.
     * @param invertedZ Z^-1 (inverted zero) - optional, precomputation is useful for invertBatch
     */
    toAffine(invertedZ) {
      return toAffineMemo(this, invertedZ);
    }
    /**
     * Checks whether Point is free of torsion elements (is in prime subgroup).
     * Always torsion-free for cofactor=1 curves.
     */
    isTorsionFree() {
      const { isTorsionFree } = extraOpts;
      if (cofactor === _1n4)
        return true;
      if (isTorsionFree)
        return isTorsionFree(_Point, this);
      return wnaf.unsafe(this, CURVE_ORDER).is0();
    }
    clearCofactor() {
      const { clearCofactor } = extraOpts;
      if (cofactor === _1n4)
        return this;
      if (clearCofactor)
        return clearCofactor(_Point, this);
      return cofactor < Fn.ORDER ? this.multiplyUnsafe(cofactor) : wnaf._unsafeLadder(this, cofactor);
    }
    isSmallOrder() {
      return this.clearCofactor().is0();
    }
    toBytes(isCompressed = true) {
      _abool2(isCompressed, "isCompressed");
      this.assertValidity();
      return encodePoint(_Point, this, isCompressed);
    }
    toHex(isCompressed = true) {
      return bytesToHex(this.toBytes(isCompressed));
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
    // TODO: remove
    get px() {
      return this.X;
    }
    get py() {
      return this.X;
    }
    get pz() {
      return this.Z;
    }
    toRawBytes(isCompressed = true) {
      return this.toBytes(isCompressed);
    }
    _setWindowSize(windowSize) {
      this.precompute(windowSize);
    }
    static normalizeZ(points) {
      return normalizeZ(_Point, points);
    }
    static msm(points, scalars) {
      return pippenger(_Point, Fn, points, scalars);
    }
    static fromPrivateKey(privateKey) {
      return _Point.BASE.multiply(_normFnElement(Fn, privateKey));
    }
  };
  __name(_Point, "Point");
  let Point = _Point;
  Point.BASE = new Point(CURVE.Gx, CURVE.Gy, Fp.ONE);
  Point.ZERO = new Point(Fp.ZERO, Fp.ONE, Fp.ZERO);
  Point.Fp = Fp;
  Point.Fn = Fn;
  const bits = Fn.BITS;
  const wnaf = new wNAF(Point, extraOpts.endo ? Math.ceil(bits / 2) : bits);
  Point.BASE.precompute(8);
  return Point;
}
__name(weierstrassN, "weierstrassN");
function pprefix(hasEvenY) {
  return Uint8Array.of(hasEvenY ? 2 : 3);
}
__name(pprefix, "pprefix");
function getWLengths(Fp, Fn) {
  return {
    secretKey: Fn.BYTES,
    publicKey: 1 + Fp.BYTES,
    publicKeyUncompressed: 1 + 2 * Fp.BYTES,
    publicKeyHasPrefix: true,
    signature: 2 * Fn.BYTES
  };
}
__name(getWLengths, "getWLengths");
function ecdh(Point, ecdhOpts = {}) {
  const { Fn } = Point;
  const randomBytes_ = ecdhOpts.randomBytes || randomBytes;
  const lengths = Object.assign(getWLengths(Point.Fp, Fn), { seed: getMinHashLength(Fn.ORDER) });
  function isValidSecretKey(secretKey) {
    try {
      return !!_normFnElement(Fn, secretKey);
    } catch (error) {
      return false;
    }
  }
  __name(isValidSecretKey, "isValidSecretKey");
  function isValidPublicKey(publicKey, isCompressed) {
    const { publicKey: comp, publicKeyUncompressed } = lengths;
    try {
      const l = publicKey.length;
      if (isCompressed === true && l !== comp)
        return false;
      if (isCompressed === false && l !== publicKeyUncompressed)
        return false;
      return !!Point.fromBytes(publicKey);
    } catch (error) {
      return false;
    }
  }
  __name(isValidPublicKey, "isValidPublicKey");
  function randomSecretKey(seed = randomBytes_(lengths.seed)) {
    return mapHashToField(_abytes2(seed, lengths.seed, "seed"), Fn.ORDER);
  }
  __name(randomSecretKey, "randomSecretKey");
  function getPublicKey(secretKey, isCompressed = true) {
    return Point.BASE.multiply(_normFnElement(Fn, secretKey)).toBytes(isCompressed);
  }
  __name(getPublicKey, "getPublicKey");
  function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: getPublicKey(secretKey) };
  }
  __name(keygen, "keygen");
  function isProbPub(item) {
    if (typeof item === "bigint")
      return false;
    if (item instanceof Point)
      return true;
    const { secretKey, publicKey, publicKeyUncompressed } = lengths;
    if (Fn.allowedLengths || secretKey === publicKey)
      return void 0;
    const l = ensureBytes("key", item).length;
    return l === publicKey || l === publicKeyUncompressed;
  }
  __name(isProbPub, "isProbPub");
  function getSharedSecret(secretKeyA, publicKeyB, isCompressed = true) {
    if (isProbPub(secretKeyA) === true)
      throw new Error("first arg must be private key");
    if (isProbPub(publicKeyB) === false)
      throw new Error("second arg must be public key");
    const s = _normFnElement(Fn, secretKeyA);
    const b = Point.fromHex(publicKeyB);
    return b.multiply(s).toBytes(isCompressed);
  }
  __name(getSharedSecret, "getSharedSecret");
  const utils = {
    isValidSecretKey,
    isValidPublicKey,
    randomSecretKey,
    // TODO: remove
    isValidPrivateKey: isValidSecretKey,
    randomPrivateKey: randomSecretKey,
    normPrivateKeyToScalar: (key) => _normFnElement(Fn, key),
    precompute(windowSize = 8, point = Point.BASE) {
      return point.precompute(windowSize, false);
    }
  };
  return Object.freeze({ getPublicKey, getSharedSecret, keygen, Point, utils, lengths });
}
__name(ecdh, "ecdh");
function ecdsa(Point, hash, ecdsaOpts = {}) {
  ahash(hash);
  _validateObject(ecdsaOpts, {}, {
    hmac: "function",
    lowS: "boolean",
    randomBytes: "function",
    bits2int: "function",
    bits2int_modN: "function"
  });
  const randomBytes2 = ecdsaOpts.randomBytes || randomBytes;
  const hmac2 = ecdsaOpts.hmac || ((key, ...msgs) => hmac(hash, key, concatBytes(...msgs)));
  const { Fp, Fn } = Point;
  const { ORDER: CURVE_ORDER, BITS: fnBits } = Fn;
  const { keygen, getPublicKey, getSharedSecret, utils, lengths } = ecdh(Point, ecdsaOpts);
  const defaultSigOpts = {
    prehash: false,
    lowS: typeof ecdsaOpts.lowS === "boolean" ? ecdsaOpts.lowS : false,
    format: void 0,
    //'compact' as ECDSASigFormat,
    extraEntropy: false
  };
  const defaultSigOpts_format = "compact";
  function isBiggerThanHalfOrder(number) {
    const HALF = CURVE_ORDER >> _1n4;
    return number > HALF;
  }
  __name(isBiggerThanHalfOrder, "isBiggerThanHalfOrder");
  function validateRS(title, num3) {
    if (!Fn.isValidNot0(num3))
      throw new Error(`invalid signature ${title}: out of range 1..Point.Fn.ORDER`);
    return num3;
  }
  __name(validateRS, "validateRS");
  function validateSigLength(bytes, format) {
    validateSigFormat(format);
    const size = lengths.signature;
    const sizer = format === "compact" ? size : format === "recovered" ? size + 1 : void 0;
    return _abytes2(bytes, sizer, `${format} signature`);
  }
  __name(validateSigLength, "validateSigLength");
  const _Signature = class _Signature {
    constructor(r, s, recovery) {
      this.r = validateRS("r", r);
      this.s = validateRS("s", s);
      if (recovery != null)
        this.recovery = recovery;
      Object.freeze(this);
    }
    static fromBytes(bytes, format = defaultSigOpts_format) {
      validateSigLength(bytes, format);
      let recid;
      if (format === "der") {
        const { r: r2, s: s2 } = DER.toSig(_abytes2(bytes));
        return new _Signature(r2, s2);
      }
      if (format === "recovered") {
        recid = bytes[0];
        format = "compact";
        bytes = bytes.subarray(1);
      }
      const L = Fn.BYTES;
      const r = bytes.subarray(0, L);
      const s = bytes.subarray(L, L * 2);
      return new _Signature(Fn.fromBytes(r), Fn.fromBytes(s), recid);
    }
    static fromHex(hex, format) {
      return this.fromBytes(hexToBytes(hex), format);
    }
    addRecoveryBit(recovery) {
      return new _Signature(this.r, this.s, recovery);
    }
    recoverPublicKey(messageHash) {
      const FIELD_ORDER = Fp.ORDER;
      const { r, s, recovery: rec } = this;
      if (rec == null || ![0, 1, 2, 3].includes(rec))
        throw new Error("recovery id invalid");
      const hasCofactor = CURVE_ORDER * _2n2 < FIELD_ORDER;
      if (hasCofactor && rec > 1)
        throw new Error("recovery id is ambiguous for h>1 curve");
      const radj = rec === 2 || rec === 3 ? r + CURVE_ORDER : r;
      if (!Fp.isValid(radj))
        throw new Error("recovery id 2 or 3 invalid");
      const x = Fp.toBytes(radj);
      const R = Point.fromBytes(concatBytes(pprefix((rec & 1) === 0), x));
      const ir = Fn.inv(radj);
      const h = bits2int_modN(ensureBytes("msgHash", messageHash));
      const u1 = Fn.create(-h * ir);
      const u2 = Fn.create(s * ir);
      const Q = Point.BASE.multiplyUnsafe(u1).add(R.multiplyUnsafe(u2));
      if (Q.is0())
        throw new Error("point at infinify");
      Q.assertValidity();
      return Q;
    }
    // Signatures should be low-s, to prevent malleability.
    hasHighS() {
      return isBiggerThanHalfOrder(this.s);
    }
    toBytes(format = defaultSigOpts_format) {
      validateSigFormat(format);
      if (format === "der")
        return hexToBytes(DER.hexFromSig(this));
      const r = Fn.toBytes(this.r);
      const s = Fn.toBytes(this.s);
      if (format === "recovered") {
        if (this.recovery == null)
          throw new Error("recovery bit must be present");
        return concatBytes(Uint8Array.of(this.recovery), r, s);
      }
      return concatBytes(r, s);
    }
    toHex(format) {
      return bytesToHex(this.toBytes(format));
    }
    // TODO: remove
    assertValidity() {
    }
    static fromCompact(hex) {
      return _Signature.fromBytes(ensureBytes("sig", hex), "compact");
    }
    static fromDER(hex) {
      return _Signature.fromBytes(ensureBytes("sig", hex), "der");
    }
    normalizeS() {
      return this.hasHighS() ? new _Signature(this.r, Fn.neg(this.s), this.recovery) : this;
    }
    toDERRawBytes() {
      return this.toBytes("der");
    }
    toDERHex() {
      return bytesToHex(this.toBytes("der"));
    }
    toCompactRawBytes() {
      return this.toBytes("compact");
    }
    toCompactHex() {
      return bytesToHex(this.toBytes("compact"));
    }
  };
  __name(_Signature, "Signature");
  let Signature = _Signature;
  const bits2int = ecdsaOpts.bits2int || /* @__PURE__ */ __name(function bits2int_def(bytes) {
    if (bytes.length > 8192)
      throw new Error("input is too large");
    const num3 = bytesToNumberBE(bytes);
    const delta = bytes.length * 8 - fnBits;
    return delta > 0 ? num3 >> BigInt(delta) : num3;
  }, "bits2int_def");
  const bits2int_modN = ecdsaOpts.bits2int_modN || /* @__PURE__ */ __name(function bits2int_modN_def(bytes) {
    return Fn.create(bits2int(bytes));
  }, "bits2int_modN_def");
  const ORDER_MASK = bitMask(fnBits);
  function int2octets(num3) {
    aInRange("num < 2^" + fnBits, num3, _0n4, ORDER_MASK);
    return Fn.toBytes(num3);
  }
  __name(int2octets, "int2octets");
  function validateMsgAndHash(message, prehash) {
    _abytes2(message, void 0, "message");
    return prehash ? _abytes2(hash(message), void 0, "prehashed message") : message;
  }
  __name(validateMsgAndHash, "validateMsgAndHash");
  function prepSig(message, privateKey, opts) {
    if (["recovered", "canonical"].some((k) => k in opts))
      throw new Error("sign() legacy options not supported");
    const { lowS, prehash, extraEntropy } = validateSigOpts(opts, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    const h1int = bits2int_modN(message);
    const d = _normFnElement(Fn, privateKey);
    const seedArgs = [int2octets(d), int2octets(h1int)];
    if (extraEntropy != null && extraEntropy !== false) {
      const e = extraEntropy === true ? randomBytes2(lengths.secretKey) : extraEntropy;
      seedArgs.push(ensureBytes("extraEntropy", e));
    }
    const seed = concatBytes(...seedArgs);
    const m = h1int;
    function k2sig(kBytes) {
      const k = bits2int(kBytes);
      if (!Fn.isValidNot0(k))
        return;
      const ik = Fn.inv(k);
      const q = Point.BASE.multiply(k).toAffine();
      const r = Fn.create(q.x);
      if (r === _0n4)
        return;
      const s = Fn.create(ik * Fn.create(m + r * d));
      if (s === _0n4)
        return;
      let recovery = (q.x === r ? 0 : 2) | Number(q.y & _1n4);
      let normS = s;
      if (lowS && isBiggerThanHalfOrder(s)) {
        normS = Fn.neg(s);
        recovery ^= 1;
      }
      return new Signature(r, normS, recovery);
    }
    __name(k2sig, "k2sig");
    return { seed, k2sig };
  }
  __name(prepSig, "prepSig");
  function sign(message, secretKey, opts = {}) {
    message = ensureBytes("message", message);
    const { seed, k2sig } = prepSig(message, secretKey, opts);
    const drbg = createHmacDrbg(hash.outputLen, Fn.BYTES, hmac2);
    const sig = drbg(seed, k2sig);
    return sig;
  }
  __name(sign, "sign");
  function tryParsingSig(sg) {
    let sig = void 0;
    const isHex = typeof sg === "string" || isBytes(sg);
    const isObj = !isHex && sg !== null && typeof sg === "object" && typeof sg.r === "bigint" && typeof sg.s === "bigint";
    if (!isHex && !isObj)
      throw new Error("invalid signature, expected Uint8Array, hex string or Signature instance");
    if (isObj) {
      sig = new Signature(sg.r, sg.s);
    } else if (isHex) {
      try {
        sig = Signature.fromBytes(ensureBytes("sig", sg), "der");
      } catch (derError) {
        if (!(derError instanceof DER.Err))
          throw derError;
      }
      if (!sig) {
        try {
          sig = Signature.fromBytes(ensureBytes("sig", sg), "compact");
        } catch (error) {
          return false;
        }
      }
    }
    if (!sig)
      return false;
    return sig;
  }
  __name(tryParsingSig, "tryParsingSig");
  function verify(signature, message, publicKey, opts = {}) {
    const { lowS, prehash, format } = validateSigOpts(opts, defaultSigOpts);
    publicKey = ensureBytes("publicKey", publicKey);
    message = validateMsgAndHash(ensureBytes("message", message), prehash);
    if ("strict" in opts)
      throw new Error("options.strict was renamed to lowS");
    const sig = format === void 0 ? tryParsingSig(signature) : Signature.fromBytes(ensureBytes("sig", signature), format);
    if (sig === false)
      return false;
    try {
      const P = Point.fromBytes(publicKey);
      if (lowS && sig.hasHighS())
        return false;
      const { r, s } = sig;
      const h = bits2int_modN(message);
      const is = Fn.inv(s);
      const u1 = Fn.create(h * is);
      const u2 = Fn.create(r * is);
      const R = Point.BASE.multiplyUnsafe(u1).add(P.multiplyUnsafe(u2));
      if (R.is0())
        return false;
      const v = Fn.create(R.x);
      return v === r;
    } catch (e) {
      return false;
    }
  }
  __name(verify, "verify");
  function recoverPublicKey(signature, message, opts = {}) {
    const { prehash } = validateSigOpts(opts, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    return Signature.fromBytes(signature, "recovered").recoverPublicKey(message).toBytes();
  }
  __name(recoverPublicKey, "recoverPublicKey");
  return Object.freeze({
    keygen,
    getPublicKey,
    getSharedSecret,
    utils,
    lengths,
    Point,
    sign,
    verify,
    recoverPublicKey,
    Signature,
    hash
  });
}
__name(ecdsa, "ecdsa");
function _weierstrass_legacy_opts_to_new(c) {
  const CURVE = {
    a: c.a,
    b: c.b,
    p: c.Fp.ORDER,
    n: c.n,
    h: c.h,
    Gx: c.Gx,
    Gy: c.Gy
  };
  const Fp = c.Fp;
  let allowedLengths = c.allowedPrivateKeyLengths ? Array.from(new Set(c.allowedPrivateKeyLengths.map((l) => Math.ceil(l / 2)))) : void 0;
  const Fn = Field(CURVE.n, {
    BITS: c.nBitLength,
    allowedLengths,
    modFromBytes: c.wrapPrivateKey
  });
  const curveOpts = {
    Fp,
    Fn,
    allowInfinityPoint: c.allowInfinityPoint,
    endo: c.endo,
    isTorsionFree: c.isTorsionFree,
    clearCofactor: c.clearCofactor,
    fromBytes: c.fromBytes,
    toBytes: c.toBytes
  };
  return { CURVE, curveOpts };
}
__name(_weierstrass_legacy_opts_to_new, "_weierstrass_legacy_opts_to_new");
function _ecdsa_legacy_opts_to_new(c) {
  const { CURVE, curveOpts } = _weierstrass_legacy_opts_to_new(c);
  const ecdsaOpts = {
    hmac: c.hmac,
    randomBytes: c.randomBytes,
    lowS: c.lowS,
    bits2int: c.bits2int,
    bits2int_modN: c.bits2int_modN
  };
  return { CURVE, curveOpts, hash: c.hash, ecdsaOpts };
}
__name(_ecdsa_legacy_opts_to_new, "_ecdsa_legacy_opts_to_new");
function _ecdsa_new_output_to_legacy(c, _ecdsa) {
  const Point = _ecdsa.Point;
  return Object.assign({}, _ecdsa, {
    ProjectivePoint: Point,
    CURVE: Object.assign({}, c, nLength(Point.Fn.ORDER, Point.Fn.BITS))
  });
}
__name(_ecdsa_new_output_to_legacy, "_ecdsa_new_output_to_legacy");
function weierstrass(c) {
  const { CURVE, curveOpts, hash, ecdsaOpts } = _ecdsa_legacy_opts_to_new(c);
  const Point = weierstrassN(CURVE, curveOpts);
  const signs = ecdsa(Point, hash, ecdsaOpts);
  return _ecdsa_new_output_to_legacy(c, signs);
}
__name(weierstrass, "weierstrass");

// ../pr-regional-dos/node_modules/@noble/curves/esm/_shortw_utils.js
function createCurve(curveDef, defHash) {
  const create = /* @__PURE__ */ __name((hash) => weierstrass({ ...curveDef, hash }), "create");
  return { ...create(defHash), create };
}
__name(createCurve, "createCurve");

// ../pr-regional-dos/node_modules/@noble/curves/esm/secp256k1.js
var secp256k1_CURVE = {
  p: BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f"),
  n: BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"),
  h: BigInt(1),
  a: BigInt(0),
  b: BigInt(7),
  Gx: BigInt("0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
  Gy: BigInt("0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8")
};
var secp256k1_ENDO = {
  beta: BigInt("0x7ae96a2b657c07106e64479eac3434e99cf0497512f58995c1396c28719501ee"),
  basises: [
    [BigInt("0x3086d221a7d46bcde86c90e49284eb15"), -BigInt("0xe4437ed6010e88286f547fa90abfe4c3")],
    [BigInt("0x114ca50f7a8e2f3f657c1108d9d44cfd8"), BigInt("0x3086d221a7d46bcde86c90e49284eb15")]
  ]
};
var _0n5 = /* @__PURE__ */ BigInt(0);
var _1n5 = /* @__PURE__ */ BigInt(1);
var _2n3 = /* @__PURE__ */ BigInt(2);
function sqrtMod(y) {
  const P = secp256k1_CURVE.p;
  const _3n3 = BigInt(3), _6n = BigInt(6), _11n = BigInt(11), _22n = BigInt(22);
  const _23n = BigInt(23), _44n = BigInt(44), _88n = BigInt(88);
  const b2 = y * y * y % P;
  const b3 = b2 * b2 * y % P;
  const b6 = pow2(b3, _3n3, P) * b3 % P;
  const b9 = pow2(b6, _3n3, P) * b3 % P;
  const b11 = pow2(b9, _2n3, P) * b2 % P;
  const b22 = pow2(b11, _11n, P) * b11 % P;
  const b44 = pow2(b22, _22n, P) * b22 % P;
  const b88 = pow2(b44, _44n, P) * b44 % P;
  const b176 = pow2(b88, _88n, P) * b88 % P;
  const b220 = pow2(b176, _44n, P) * b44 % P;
  const b223 = pow2(b220, _3n3, P) * b3 % P;
  const t1 = pow2(b223, _23n, P) * b22 % P;
  const t2 = pow2(t1, _6n, P) * b2 % P;
  const root = pow2(t2, _2n3, P);
  if (!Fpk1.eql(Fpk1.sqr(root), y))
    throw new Error("Cannot find square root");
  return root;
}
__name(sqrtMod, "sqrtMod");
var Fpk1 = Field(secp256k1_CURVE.p, { sqrt: sqrtMod });
var secp256k1 = createCurve({ ...secp256k1_CURVE, Fp: Fpk1, lowS: true, endo: secp256k1_ENDO }, sha256);
function taggedHash(tag, ...messages) {
  const tagH = sha256(utf8ToBytes(tag));
  return sha256(concatBytes(tagH, tagH, ...messages));
}
__name(taggedHash, "taggedHash");
var pointToBytes = /* @__PURE__ */ __name((point) => point.toBytes(true).slice(1), "pointToBytes");
var Pointk1 = /* @__PURE__ */ (() => secp256k1.Point)();
var hasEven = /* @__PURE__ */ __name((y) => y % _2n3 === _0n5, "hasEven");
function schnorrGetExtPubKey(priv) {
  const { Fn, BASE } = Pointk1;
  const d_ = _normFnElement(Fn, priv);
  const p = BASE.multiply(d_);
  const scalar = hasEven(p.y) ? d_ : Fn.neg(d_);
  return { scalar, bytes: pointToBytes(p) };
}
__name(schnorrGetExtPubKey, "schnorrGetExtPubKey");
function lift_x(x) {
  const Fp = Fpk1;
  if (!Fp.isValidNot0(x))
    throw new Error("invalid x: Fail if x \u2265 p");
  const xx = Fp.create(x * x);
  const c = Fp.create(xx * x + BigInt(7));
  let y = Fp.sqrt(c);
  if (!hasEven(y))
    y = Fp.neg(y);
  const p = Pointk1.fromAffine({ x, y });
  p.assertValidity();
  return p;
}
__name(lift_x, "lift_x");
var num2 = bytesToNumberBE;
function challenge(...args) {
  return Pointk1.Fn.create(num2(taggedHash("BIP0340/challenge", ...args)));
}
__name(challenge, "challenge");
function schnorrGetPublicKey(secretKey) {
  return schnorrGetExtPubKey(secretKey).bytes;
}
__name(schnorrGetPublicKey, "schnorrGetPublicKey");
function schnorrSign(message, secretKey, auxRand = randomBytes(32)) {
  const { Fn } = Pointk1;
  const m = ensureBytes("message", message);
  const { bytes: px, scalar: d } = schnorrGetExtPubKey(secretKey);
  const a = ensureBytes("auxRand", auxRand, 32);
  const t = Fn.toBytes(d ^ num2(taggedHash("BIP0340/aux", a)));
  const rand = taggedHash("BIP0340/nonce", t, px, m);
  const { bytes: rx, scalar: k } = schnorrGetExtPubKey(rand);
  const e = challenge(rx, px, m);
  const sig = new Uint8Array(64);
  sig.set(rx, 0);
  sig.set(Fn.toBytes(Fn.create(k + e * d)), 32);
  if (!schnorrVerify(sig, m, px))
    throw new Error("sign: Invalid signature produced");
  return sig;
}
__name(schnorrSign, "schnorrSign");
function schnorrVerify(signature, message, publicKey) {
  const { Fn, BASE } = Pointk1;
  const sig = ensureBytes("signature", signature, 64);
  const m = ensureBytes("message", message);
  const pub = ensureBytes("publicKey", publicKey, 32);
  try {
    const P = lift_x(num2(pub));
    const r = num2(sig.subarray(0, 32));
    if (!inRange(r, _1n5, secp256k1_CURVE.p))
      return false;
    const s = num2(sig.subarray(32, 64));
    if (!inRange(s, _1n5, secp256k1_CURVE.n))
      return false;
    const e = challenge(Fn.toBytes(r), pointToBytes(P), m);
    const R = BASE.multiplyUnsafe(s).add(P.multiplyUnsafe(Fn.neg(e)));
    const { x, y } = R.toAffine();
    if (R.is0() || !hasEven(y) || x !== r)
      return false;
    return true;
  } catch (error) {
    return false;
  }
}
__name(schnorrVerify, "schnorrVerify");
var schnorr = /* @__PURE__ */ (() => {
  const size = 32;
  const seedLength = 48;
  const randomSecretKey = /* @__PURE__ */ __name((seed = randomBytes(seedLength)) => {
    return mapHashToField(seed, secp256k1_CURVE.n);
  }, "randomSecretKey");
  secp256k1.utils.randomSecretKey;
  function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: schnorrGetPublicKey(secretKey) };
  }
  __name(keygen, "keygen");
  return {
    keygen,
    getPublicKey: schnorrGetPublicKey,
    sign: schnorrSign,
    verify: schnorrVerify,
    Point: Pointk1,
    utils: {
      randomSecretKey,
      randomPrivateKey: randomSecretKey,
      taggedHash,
      // TODO: remove
      lift_x,
      pointToBytes,
      numberToBytesBE,
      bytesToNumberBE,
      mod
    },
    lengths: {
      secretKey: size,
      publicKey: size,
      publicKeyHasPrefix: false,
      signature: size * 2,
      seed: seedLength
    }
  };
})();

// src/crypto.ts
var HEX64 = /^[0-9a-f]{64}$/;
function hexToBytes2(hex) {
  if (hex.length % 2 !== 0)
    throw new Error("invalid hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
__name(hexToBytes2, "hexToBytes");
async function sha256Hex(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let s = "";
  for (const b of hash)
    s += b.toString(16).padStart(2, "0");
  return s;
}
__name(sha256Hex, "sha256Hex");
function serializeForId(e) {
  return JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]);
}
__name(serializeForId, "serializeForId");
async function verifyEventSignature(event) {
  try {
    if (!HEX64.test(event.id) || !HEX64.test(event.pubkey) || !/^[0-9a-f]{128}$/.test(event.sig))
      return false;
    const id = await sha256Hex(new TextEncoder().encode(serializeForId(event)));
    if (id !== event.id)
      return false;
    return schnorr.verify(hexToBytes2(event.sig), hexToBytes2(event.id), hexToBytes2(event.pubkey));
  } catch {
    return false;
  }
}
__name(verifyEventSignature, "verifyEventSignature");

// src/types.ts
var _RateLimiter = class _RateLimiter {
  constructor(rate, capacity, now = () => Date.now()) {
    this.rate = rate;
    this.capacity = capacity;
    this.now = now;
    this.tokens = capacity;
    this.lastRefillTime = this.now();
  }
  removeToken() {
    this.refill();
    if (this.tokens < 1 - 1e-9)
      return false;
    this.tokens = Math.max(0, this.tokens - 1);
    return true;
  }
  refill() {
    const now = this.now();
    const elapsed = now - this.lastRefillTime;
    if (elapsed <= 0 || this.rate <= 0)
      return;
    if (this.tokens >= this.capacity) {
      this.tokens = this.capacity;
      this.lastRefillTime = now;
      return;
    }
    const accrued = elapsed * this.rate;
    this.tokens = Math.min(this.capacity, this.tokens + accrued);
    this.lastRefillTime = now;
  }
};
__name(_RateLimiter, "RateLimiter");
var RateLimiter = _RateLimiter;

// src/metrics.ts
function percentile(samples, p) {
  if (samples.length === 0)
    return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil(p / 100 * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}
__name(percentile, "percentile");
var ZERO_COUNTERS = { accepted: 0, billed: 0, inbound_unbilled: 0, rejected: 0, relayed_in: 0 };
function summarizeLatency(samples) {
  const round = /* @__PURE__ */ __name((v) => v === null ? null : Math.round(v * 100) / 100, "round");
  return { samples: samples.length, p50_ms: round(percentile(samples, 50)), p95_ms: round(percentile(samples, 95)) };
}
__name(summarizeLatency, "summarizeLatency");
var _RelayMetrics = class _RelayMetrics {
  constructor(capacity = 2048) {
    this.capacity = capacity;
    this.samples = [];
    this.next = 0;
    this.counters = { ...ZERO_COUNTERS };
  }
  /** Restore persisted counters; counters added since they were saved start at zero. */
  restore(saved) {
    this.counters = { ...ZERO_COUNTERS, ...saved };
  }
  recordLatency(ms) {
    if (this.samples.length < this.capacity)
      this.samples.push(ms);
    else {
      this.samples[this.next] = ms;
      this.next = (this.next + 1) % this.capacity;
    }
  }
  latencySamples() {
    return [...this.samples];
  }
  latency() {
    return summarizeLatency(this.samples);
  }
};
__name(_RelayMetrics, "RelayMetrics");
var RelayMetrics = _RelayMetrics;
function aggregateRegions(results) {
  const ok = [];
  const regions = {};
  for (const [region, result] of results) {
    if (result.status === "rejected") {
      regions[region] = { error: String(result.reason?.message ?? result.reason) };
      continue;
    }
    const s = result.value;
    ok.push(s);
    regions[region] = {
      active_sockets: s.active_sockets,
      accept_latency: s.accept_latency,
      events: s.events,
      hot_events: s.hot_events,
      peer_pending: s.peer_pending,
      uptime_seconds: s.uptime_seconds
    };
  }
  const events = { ...ZERO_COUNTERS };
  const pending = {};
  for (const s of ok) {
    for (const key of Object.keys(events))
      events[key] += s.events[key] ?? 0;
    for (const [patron, n] of Object.entries(s.pending_usage))
      pending[patron] = (pending[patron] ?? 0) + n;
  }
  const started = ok.map((s) => s.started_at).filter((v) => v !== null);
  const uptimes = ok.map((s) => s.uptime_seconds).filter((v) => v !== null);
  return {
    started_at: started.length > 0 ? Math.min(...started) : null,
    uptime_seconds: uptimes.length > 0 ? Math.max(...uptimes) : null,
    active_sockets: ok.reduce((a, s) => a + s.active_sockets, 0),
    accept_latency: summarizeLatency(ok.flatMap((s) => s.accept_latency_samples)),
    events,
    pending_usage: pending,
    msats_per_event: ok[0]?.msats_per_event ?? null,
    hot_events: ok.length > 0 ? Math.max(...ok.map((s) => s.hot_events)) : null,
    regions
  };
}
__name(aggregateRegions, "aggregateRegions");

// src/leaderboard.ts
var LEADERBOARD_SIZE = 5;
var LEADERBOARD_WINDOW_SECONDS = 30 * 86400;
var PING_COUNTS = [5, 10, 20];
var MIN_ROUND_TRIP_MS = 5;
var MAX_ROUND_TRIP_MS = 5e3;
var MAX_RESULTS_PER_SUBMISSION = 4;
var SUBMISSIONS_PER_WINDOW = 12;
var SUBMISSION_WINDOW_SECONDS = 3600;
var MAX_URL_LENGTH = 200;
var LEADERBOARD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS race_leaderboard (
    relay_url TEXT PRIMARY KEY, p50_ms REAL NOT NULL, pings INTEGER NOT NULL,
    submitter_pubkey TEXT NOT NULL, recorded_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS race_submitters (
    pubkey TEXT PRIMARY KEY, window_start INTEGER NOT NULL, submissions INTEGER NOT NULL)`
];
function normalizeRelayUrl(value) {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH)
    return null;
  let u;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "wss:" || !u.hostname || u.username || u.password || u.search || u.hash)
    return null;
  if (u.hostname.endsWith(".onion"))
    return null;
  const port = u.port && u.port !== "443" ? `:${u.port}` : "";
  const path = u.pathname.replace(/\/+$/, "");
  return `wss://${u.hostname.toLowerCase()}${port}${path}`;
}
__name(normalizeRelayUrl, "normalizeRelayUrl");
var round1 = /* @__PURE__ */ __name((ms) => Math.round(ms * 10) / 10, "round1");
function checkResult(raw) {
  if (!raw || typeof raw !== "object")
    return { error: "each result must be an object" };
  const r = raw;
  const url = normalizeRelayUrl(r.relay_url);
  if (!url)
    return { error: "relay_url must be a wss:// relay URL" };
  if (!Number.isInteger(r.attempted) || !PING_COUNTS.includes(r.attempted)) {
    return { error: `${url}: attempted must be one of ${PING_COUNTS.join(", ")}` };
  }
  if (!Array.isArray(r.deliver_ms))
    return { error: `${url}: deliver_ms must list every delivered ping` };
  if (r.deliver_ms.length !== r.attempted) {
    return { error: `${url}: only results that delivered every attempted ping are eligible` };
  }
  const samples = [];
  for (const ms of r.deliver_ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0 || ms > MAX_ROUND_TRIP_MS) {
      return { error: `${url}: every round trip must be between 0 and ${MAX_ROUND_TRIP_MS} ms` };
    }
    samples.push(ms);
  }
  const p50 = percentile(samples, 50);
  if (p50 < MIN_ROUND_TRIP_MS)
    return { error: `${url}: a round-trip p50 under ${MIN_ROUND_TRIP_MS} ms is not plausible` };
  return { relay_url: url, p50_ms: round1(p50), pings: samples.length };
}
__name(checkResult, "checkResult");
function checkSubmission(results) {
  if (!Array.isArray(results) || results.length === 0 || results.length > MAX_RESULTS_PER_SUBMISSION) {
    return { error: `results must list 1 to ${MAX_RESULTS_PER_SUBMISSION} relay results` };
  }
  const checked = [];
  for (const raw of results) {
    const c = checkResult(raw);
    if ("error" in c)
      return c;
    if (checked.some((x) => x.relay_url === c.relay_url))
      return { error: `${c.relay_url} appears twice in one race` };
    checked.push(c);
  }
  return checked;
}
__name(checkSubmission, "checkSubmission");
function pruneStatements(db, now) {
  return [
    db.prepare("DELETE FROM race_leaderboard WHERE recorded_at < ?").bind(now - LEADERBOARD_WINDOW_SECONDS),
    db.prepare(
      "DELETE FROM race_leaderboard WHERE relay_url NOT IN (SELECT relay_url FROM race_leaderboard ORDER BY p50_ms ASC, recorded_at ASC LIMIT ?)"
    ).bind(LEADERBOARD_SIZE)
  ];
}
__name(pruneStatements, "pruneStatements");
async function topLeaderboard(db, now) {
  const { results } = await db.prepare(
    "SELECT relay_url, p50_ms, pings, submitter_pubkey, recorded_at FROM race_leaderboard WHERE recorded_at >= ? ORDER BY p50_ms ASC, recorded_at ASC LIMIT ?"
  ).bind(now - LEADERBOARD_WINDOW_SECONDS, LEADERBOARD_SIZE).all();
  return (results ?? []).map((row, i) => ({ rank: i + 1, ...row }));
}
__name(topLeaderboard, "topLeaderboard");
async function submitResults(db, submitter, results, now) {
  const checked = checkSubmission(results);
  if ("error" in checked)
    return { ok: false, error: checked.error };
  const seen = await db.prepare("SELECT window_start, submissions FROM race_submitters WHERE pubkey = ?").bind(submitter).first();
  const inWindow = seen !== null && seen.window_start > now - SUBMISSION_WINDOW_SECONDS;
  if (inWindow && seen.submissions >= SUBMISSIONS_PER_WINDOW) {
    return { ok: false, error: `rate limited: at most ${SUBMISSIONS_PER_WINDOW} race submissions per hour per npub` };
  }
  const cutoff = now - LEADERBOARD_WINDOW_SECONDS;
  await db.batch([
    inWindow ? db.prepare("UPDATE race_submitters SET submissions = submissions + 1 WHERE pubkey = ?").bind(submitter) : db.prepare(
      "INSERT INTO race_submitters (pubkey, window_start, submissions) VALUES (?, ?, 1) ON CONFLICT(pubkey) DO UPDATE SET window_start = excluded.window_start, submissions = 1"
    ).bind(submitter, now),
    // One row per relay: a new result replaces the relay's row only when it is faster, or the old one aged out.
    ...checked.map((c) => db.prepare(
      `INSERT INTO race_leaderboard (relay_url, p50_ms, pings, submitter_pubkey, recorded_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(relay_url) DO UPDATE SET p50_ms = excluded.p50_ms, pings = excluded.pings,
         submitter_pubkey = excluded.submitter_pubkey, recorded_at = excluded.recorded_at
       WHERE excluded.p50_ms < race_leaderboard.p50_ms OR race_leaderboard.recorded_at < ?`
    ).bind(c.relay_url, c.p50_ms, c.pings, submitter, now, cutoff)),
    ...pruneStatements(db, now)
  ]);
  const board = await topLeaderboard(db, now);
  const ranked = {};
  for (const c of checked)
    ranked[c.relay_url] = board.find((e) => e.relay_url === c.relay_url && e.recorded_at === now && e.submitter_pubkey === submitter)?.rank ?? null;
  return { ok: true, board, ranked };
}
__name(submitResults, "submitResults");
async function pruneLeaderboard(db, now) {
  await db.batch([
    ...pruneStatements(db, now),
    db.prepare("DELETE FROM race_submitters WHERE window_start <= ?").bind(now - SUBMISSION_WINDOW_SECONDS)
  ]);
}
__name(pruneLeaderboard, "pruneLeaderboard");

// src/store.ts
var SCHEMA = [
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
  ...PLACEMENT_SCHEMA
];
var schemaReady = /* @__PURE__ */ new WeakMap();
function ensureSchema(db) {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db.batch(SCHEMA.map((sql) => db.prepare(sql))).then(() => void 0).catch((err) => {
      schemaReady.delete(db);
      throw err;
    });
    schemaReady.set(db, ready);
  }
  return ready;
}
__name(ensureSchema, "ensureSchema");
function isMissingRelationError(error) {
  const message = String(error?.message ?? error);
  return /no such table/i.test(message);
}
__name(isMissingRelationError, "isMissingRelationError");
async function withD1Schema(db, op) {
  try {
    return await op();
  } catch (error) {
    if (!isMissingRelationError(error))
      throw error;
    await ensureSchema(db);
    return await op();
  }
}
__name(withD1Schema, "withD1Schema");
var EVENT_COLS = "e.id, e.pubkey, e.created_at, e.kind, e.tags, e.content, e.sig";
function rowToEvent(row) {
  return {
    id: row.id,
    pubkey: row.pubkey,
    created_at: row.created_at,
    kind: row.kind,
    tags: JSON.parse(row.tags),
    content: row.content,
    sig: row.sig
  };
}
__name(rowToEvent, "rowToEvent");
function deleteStatements(db, ids) {
  if (ids.length === 0)
    return [];
  const ph = ids.map(() => "?").join(",");
  return [
    db.prepare(`DELETE FROM tags WHERE event_id IN (${ph})`).bind(...ids),
    db.prepare(`DELETE FROM events WHERE id IN (${ph})`).bind(...ids)
  ];
}
__name(deleteStatements, "deleteStatements");
async function saveEvent(event, env) {
  const db = env.RELAY_DATABASE;
  try {
    const session = db.withSession("first-primary");
    const existing = await session.prepare("SELECT 1 AS ok FROM events WHERE id = ? LIMIT 1").bind(event.id).first();
    if (existing)
      return { success: false, message: "duplicate: event already exists" };
    if (isReplaceableKind(event.kind)) {
      const prev = await session.prepare(
        "SELECT id, created_at FROM events WHERE kind = ? AND pubkey = ? ORDER BY created_at DESC LIMIT 1"
      ).bind(event.kind, event.pubkey).first();
      if (prev) {
        if (event.created_at <= prev.created_at) {
          return { success: false, message: "duplicate: a newer or equal replaceable event already exists" };
        }
        await session.batch(deleteStatements(session, [prev.id]));
      }
    }
    const stmts = [
      session.prepare(
        `INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`
      ).bind(event.id, event.pubkey, event.created_at, event.kind, JSON.stringify(event.tags), event.content, event.sig, expirationOf(event.tags))
    ];
    for (const tag of indexableTags(event)) {
      stmts.push(session.prepare("INSERT OR IGNORE INTO tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)").bind(event.id, tag.name, tag.value));
    }
    const results = await session.batch(stmts);
    if ((results[0]?.meta?.changes ?? 1) === 0)
      return { success: false, message: "duplicate: event already exists" };
    return { success: true, message: "", bookmark: session.getBookmark() ?? void 0 };
  } catch (error) {
    if (isMissingRelationError(error))
      throw error;
    console.error("saveEvent failed:", error);
    return { success: false, message: `error: ${error?.message ?? error}` };
  }
}
__name(saveEvent, "saveEvent");
function canDelete(target, deleter) {
  if (target.pubkey === deleter)
    return true;
  if (target.kind !== GIFT_WRAP_KIND)
    return false;
  try {
    const tags = JSON.parse(target.tags);
    return Array.isArray(tags) && tags.some((t) => Array.isArray(t) && t[0] === "p" && t[1] === deleter);
  } catch {
    return false;
  }
}
__name(canDelete, "canDelete");
async function applyDeletion(event, env) {
  const ids = deletionTargetIds(event);
  const session = env.RELAY_DATABASE.withSession("first-primary");
  let deleted = 0;
  if (ids.length > 0) {
    const ph = ids.map(() => "?").join(",");
    const rows2 = await session.prepare(`SELECT id, pubkey, kind, tags FROM events WHERE id IN (${ph})`).bind(...ids).all();
    const allowed = [];
    for (const row of rows2.results) {
      if (!canDelete(row, event.pubkey)) {
        return { success: false, message: `blocked: cannot delete event ${row.id}: not the author or recipient` };
      }
      allowed.push(row.id);
    }
    if (allowed.length > 0) {
      await session.batch(deleteStatements(session, allowed));
      deleted = allowed.length;
    }
  }
  const saved = await saveEvent(event, env);
  if (!saved.success)
    return saved;
  return { success: true, message: deleted > 0 ? `deleted ${deleted} event(s)` : "", bookmark: saved.bookmark };
}
__name(applyDeletion, "applyDeletion");
var STANDARD_KEYS = /* @__PURE__ */ new Set(["ids", "authors", "kinds", "since", "until", "limit"]);
function buildQuery(filter, nowSeconds, tagTable = "tags") {
  const where = ["(e.expires_at IS NULL OR e.expires_at > ?)"];
  const params = [nowSeconds];
  const inClause = /* @__PURE__ */ __name((col, values) => {
    where.push(`${col} IN (${values.map(() => "?").join(",")})`);
    params.push(...values);
  }, "inClause");
  if (filter.ids?.length)
    inClause("e.id", filter.ids);
  if (filter.authors?.length)
    inClause("e.pubkey", filter.authors);
  if (filter.kinds?.length)
    inClause("e.kind", filter.kinds);
  if (typeof filter.since === "number") {
    where.push("e.created_at >= ?");
    params.push(filter.since);
  }
  if (typeof filter.until === "number") {
    where.push("e.created_at <= ?");
    params.push(filter.until);
  }
  for (const [key, values] of Object.entries(filter)) {
    if (STANDARD_KEYS.has(key) || !key.startsWith("#") || key.length !== 2 || !Array.isArray(values))
      continue;
    if (values.length === 0) {
      where.push("0");
      continue;
    }
    where.push(`EXISTS (SELECT 1 FROM ${tagTable} t WHERE t.event_id = e.id AND t.tag_name = ? AND t.tag_value IN (${values.map(() => "?").join(",")}))`);
    params.push(key[1], ...values);
  }
  const limit = Math.max(0, Math.min(filter.limit ?? 500, 500));
  params.push(limit);
  return {
    sql: `SELECT ${EVENT_COLS} FROM events e WHERE ${where.join(" AND ")} ORDER BY e.created_at DESC, e.id ASC LIMIT ?`,
    params
  };
}
__name(buildQuery, "buildQuery");
function mergeQueryRows(rows2) {
  const found = /* @__PURE__ */ new Map();
  for (const list of rows2)
    for (const row of list)
      found.set(row.id, rowToEvent(row));
  return [...found.values()].sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
}
__name(mergeQueryRows, "mergeQueryRows");
function prunePredicates(retention, nowSeconds) {
  return {
    expired: { cond: "expires_at IS NOT NULL AND expires_at <= ?", params: [nowSeconds] },
    byAge: [
      { cond: "kind = ? AND created_at < ?", params: [GIFT_WRAP_KIND, nowSeconds - retention.giftWrap] },
      { cond: "kind BETWEEN 5000 AND 7000 AND created_at < ?", params: [nowSeconds - retention.dvm] },
      { cond: "kind = 13194 AND created_at < ?", params: [nowSeconds - retention.nwcInfo] },
      { cond: "kind NOT IN (1059, 13194) AND kind NOT BETWEEN 5000 AND 7000 AND created_at < ?", params: [nowSeconds - retention.other] }
    ]
  };
}
__name(prunePredicates, "prunePredicates");
async function pruneEvents(db, retention, nowSeconds = Math.floor(Date.now() / 1e3)) {
  await ensureSchema(db);
  const run2 = /* @__PURE__ */ __name(async (cond, params) => {
    const ids = (await db.prepare(`SELECT id FROM events WHERE ${cond}`).bind(...params).all()).results.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 40) {
      await db.batch(deleteStatements(db, ids.slice(i, i + 40)));
    }
    return ids.length;
  }, "run");
  const predicates = prunePredicates(retention, nowSeconds);
  const expired = await run2(predicates.expired.cond, predicates.expired.params);
  let byAge = 0;
  for (const p of predicates.byAge)
    byAge += await run2(p.cond, p.params);
  return { expired, byAge };
}
__name(pruneEvents, "pruneEvents");
function deletionTargetIds(event) {
  return [...new Set(event.tags.filter((t) => Array.isArray(t) && t[0] === "e" && typeof t[1] === "string").map((t) => t[1]))];
}
__name(deletionTargetIds, "deletionTargetIds");
function indexableTags(event) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || typeof tag[0] !== "string" || tag[0].length === 0 || tag[0].length > 1)
      continue;
    const value = typeof tag[1] === "string" ? tag[1] : "";
    const key = tag[0] + "\0" + value;
    if (seen.has(key))
      continue;
    seen.add(key);
    out.push({ name: tag[0], value });
  }
  return out;
}
__name(indexableTags, "indexableTags");

// src/hot-store.ts
var HOT_TAG_TABLE = "event_tags";
var HYDRATED_KEY = "hydrated";
var HOT_SCHEMA = [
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
    seq INTEGER PRIMARY KEY AUTOINCREMENT, peers TEXT NOT NULL, payload TEXT NOT NULL)`
];
function peerList(peers) {
  return `,${peers.join(",")},`;
}
__name(peerList, "peerList");
function all(sql, query, ...params) {
  return sql.exec(query, ...params).toArray();
}
__name(all, "all");
function first(sql, query, ...params) {
  return all(sql, query, ...params)[0] ?? null;
}
__name(first, "first");
function run(sql, query, ...params) {
  const cursor = sql.exec(query, ...params);
  cursor.toArray();
  return cursor.rowsWritten;
}
__name(run, "run");
var _HotEventStore = class _HotEventStore {
  constructor(storage) {
    this.storage = storage;
    this.schemaReady = false;
  }
  get sql() {
    return this.storage.sql;
  }
  /** Create the hot-store schema once per DO lifetime. */
  init() {
    if (this.schemaReady)
      return;
    for (const stmt of HOT_SCHEMA)
      this.sql.exec(stmt);
    this.schemaReady = true;
  }
  isHydrated() {
    this.init();
    return first(this.sql, "SELECT value FROM hot_meta WHERE key = ?", HYDRATED_KEY)?.value === "1";
  }
  /** Forget the hydration mark so the next hydration re-imports D1 (INSERT OR IGNORE keeps local rows). */
  markUnhydrated() {
    this.init();
    run(this.sql, "DELETE FROM hot_meta WHERE key = ?", HYDRATED_KEY);
  }
  markHydrated() {
    this.init();
    run(this.sql, "INSERT OR REPLACE INTO hot_meta (key, value) VALUES (?, ?)", HYDRATED_KEY, "1");
  }
  countEvents() {
    this.init();
    return Number(first(this.sql, "SELECT COUNT(*) AS n FROM events")?.n ?? 0);
  }
  /** Copy non-expired D1 events into the empty (or partial) hot store, then mark hydrated. */
  importSnapshot(events, tags) {
    this.init();
    this.storage.transactionSync(() => {
      for (const row of events) {
        run(
          this.sql,
          `INSERT OR IGNORE INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id,
          row.pubkey,
          row.created_at,
          row.kind,
          row.tags,
          row.content,
          row.sig,
          row.expires_at ?? null
        );
      }
      const live = new Set(events.map((e) => e.id));
      for (const tag of tags) {
        if (!live.has(tag.event_id))
          continue;
        run(
          this.sql,
          "INSERT OR IGNORE INTO event_tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)",
          tag.event_id,
          tag.tag_name,
          tag.tag_value
        );
      }
      run(this.sql, "INSERT OR REPLACE INTO hot_meta (key, value) VALUES (?, ?)", HYDRATED_KEY, "1");
    });
  }
  saveEvent(event) {
    this.init();
    try {
      return this.storage.transactionSync(() => this.saveEventLocked(event));
    } catch (error) {
      console.error("hot saveEvent failed:", error);
      return { success: false, message: `error: ${error?.message ?? error}` };
    }
  }
  applyDeletion(event) {
    this.init();
    try {
      return this.storage.transactionSync(() => {
        const ids = deletionTargetIds(event);
        let deleted = 0;
        if (ids.length > 0) {
          const ph = ids.map(() => "?").join(",");
          const rows2 = all(this.sql, `SELECT id, pubkey, kind, tags FROM events WHERE id IN (${ph})`, ...ids);
          const allowed = [];
          for (const row of rows2) {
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
        if (!saved.success)
          return saved;
        return { success: true, message: deleted > 0 ? `deleted ${deleted} event(s)` : "" };
      });
    } catch (error) {
      console.error("hot applyDeletion failed:", error);
      return { success: false, message: `error: ${error?.message ?? error}` };
    }
  }
  queryEvents(filters, nowSeconds = Math.floor(Date.now() / 1e3)) {
    this.init();
    const batches = filters.map((f) => {
      const q = buildQuery(f, nowSeconds, HOT_TAG_TABLE);
      return all(this.sql, q.sql, ...q.params);
    });
    return { events: mergeQueryRows(batches), bookmark: null };
  }
  pruneEvents(retention, nowSeconds = Math.floor(Date.now() / 1e3)) {
    this.init();
    return this.storage.transactionSync(() => {
      const predicates = prunePredicates(retention, nowSeconds);
      const expired = this.deleteWhere(predicates.expired.cond, predicates.expired.params);
      let byAge = 0;
      for (const p of predicates.byAge)
        byAge += this.deleteWhere(p.cond, p.params);
      return { expired, byAge };
    });
  }
  enqueue(op) {
    this.init();
    run(this.sql, "INSERT INTO archive_outbox (op, payload) VALUES (?, ?)", op.op, JSON.stringify(op));
  }
  peekOutbox() {
    this.init();
    return all(this.sql, "SELECT seq, payload FROM archive_outbox ORDER BY seq ASC").map((row) => ({
      seq: row.seq,
      op: JSON.parse(row.payload)
    }));
  }
  ackOutbox(seq) {
    run(this.sql, "DELETE FROM archive_outbox WHERE seq = ?", seq);
  }
  outboxSize() {
    this.init();
    return Number(first(this.sql, "SELECT COUNT(*) AS n FROM archive_outbox")?.n ?? 0);
  }
  /**
   * Queue one accepted stored event for its peer regions (ephemeral kinds never come here): one row
   * per event, listing the peers that still need it, so a forward every peer takes costs one insert
   * and one delete.
   */
  enqueuePeers(peers, event) {
    this.init();
    run(this.sql, "INSERT INTO peer_outbox (peers, payload) VALUES (?, ?)", peerList(peers), JSON.stringify(event));
  }
  /** The oldest queued events that `peer` still needs. */
  peekPeerOutbox(peer, limit) {
    this.init();
    return all(this.sql, "SELECT seq, peers, payload FROM peer_outbox WHERE instr(peers, ?) > 0 ORDER BY seq ASC LIMIT ?", `,${peer},`, limit).map((row) => ({ seq: row.seq, peers: String(row.peers).split(",").filter(Boolean), event: JSON.parse(row.payload) }));
  }
  /** Record which peers still need each row; a row no peer needs is deleted. */
  settlePeerOutbox(rows2) {
    if (rows2.length === 0)
      return;
    this.storage.transactionSync(() => {
      for (const row of rows2) {
        if (row.remaining.length === 0)
          run(this.sql, "DELETE FROM peer_outbox WHERE seq = ?", row.seq);
        else
          run(this.sql, "UPDATE peer_outbox SET peers = ? WHERE seq = ?", peerList(row.remaining), row.seq);
      }
    });
  }
  peerOutboxSize() {
    this.init();
    return Number(first(this.sql, "SELECT COUNT(*) AS n FROM peer_outbox")?.n ?? 0);
  }
  saveEventLocked(event) {
    if (first(this.sql, "SELECT 1 AS ok FROM events WHERE id = ? LIMIT 1", event.id)) {
      return { success: false, message: "duplicate: event already exists" };
    }
    if (isReplaceableKind(event.kind)) {
      const prev = first(
        this.sql,
        "SELECT id, created_at FROM events WHERE kind = ? AND pubkey = ? ORDER BY created_at DESC LIMIT 1",
        event.kind,
        event.pubkey
      );
      if (prev) {
        if (event.created_at <= prev.created_at) {
          return { success: false, message: "duplicate: a newer or equal replaceable event already exists" };
        }
        this.deleteIds([prev.id]);
      }
    }
    const inserted = run(
      this.sql,
      `INSERT INTO events (id, pubkey, created_at, kind, tags, content, sig, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      event.id,
      event.pubkey,
      event.created_at,
      event.kind,
      JSON.stringify(event.tags),
      event.content,
      event.sig,
      expirationOf(event.tags)
    );
    if (inserted === 0)
      return { success: false, message: "duplicate: event already exists" };
    for (const tag of indexableTags(event)) {
      run(this.sql, "INSERT OR IGNORE INTO event_tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)", event.id, tag.name, tag.value);
    }
    return { success: true, message: "" };
  }
  deleteIds(ids) {
    if (ids.length === 0)
      return;
    const ph = ids.map(() => "?").join(",");
    run(this.sql, `DELETE FROM event_tags WHERE event_id IN (${ph})`, ...ids);
    run(this.sql, `DELETE FROM events WHERE id IN (${ph})`, ...ids);
  }
  deleteWhere(cond, params) {
    const ids = all(this.sql, `SELECT id FROM events WHERE ${cond}`, ...params).map((r) => r.id);
    for (let i = 0; i < ids.length; i += 40)
      this.deleteIds(ids.slice(i, i + 40));
    return ids.length;
  }
};
__name(_HotEventStore, "HotEventStore");
var HotEventStore = _HotEventStore;

// src/accounts.ts
var ACCOUNT_COLS = "a.pubkey, a.balance_msats, a.cap_sats, a.expires_at, a.revoked, a.events_billed, a.updated_at";
async function resolveKeys(db, pubkeys, nearestReplica = false) {
  const out = /* @__PURE__ */ new Map();
  if (pubkeys.length === 0)
    return out;
  const ph = pubkeys.map(() => "?").join(",");
  const reader = nearestReplica ? db.withSession("first-unconstrained") : db;
  const rows2 = await withD1Schema(db, () => reader.prepare(
    `SELECT k.key AS key, k.child AS child, ${ACCOUNT_COLS} FROM (
       SELECT pubkey AS key, pubkey AS patron, 0 AS child FROM relay_accounts WHERE pubkey IN (${ph})
       UNION ALL
       SELECT pubkey AS key, patron_pubkey AS patron, 1 AS child FROM registered_keys WHERE pubkey IN (${ph})
     ) k JOIN relay_accounts a ON a.pubkey = k.patron`
  ).bind(...pubkeys, ...pubkeys).all());
  for (const r of rows2.results) {
    if (out.has(r.key) && !out.get(r.key).child)
      continue;
    out.set(r.key, {
      patron: r.pubkey,
      child: r.child === 1,
      account: {
        pubkey: r.pubkey,
        balance_msats: r.balance_msats,
        cap_sats: r.cap_sats,
        expires_at: r.expires_at,
        revoked: r.revoked,
        events_billed: r.events_billed,
        updated_at: r.updated_at
      }
    });
  }
  return out;
}
__name(resolveKeys, "resolveKeys");
function isExpired(account, nowSeconds) {
  return account.expires_at !== null && account.expires_at <= nowSeconds;
}
__name(isExpired, "isExpired");
function isActive(account, nowSeconds, pendingMsats, msatsPerEvent) {
  if (account.revoked)
    return false;
  if (isExpired(account, nowSeconds))
    return false;
  return account.balance_msats - pendingMsats >= Math.max(msatsPerEvent, 1) || msatsPerEvent === 0;
}
__name(isActive, "isActive");
async function creditAccount(db, patron, amountSats, grantId, expiresAt, nowSeconds) {
  await ensureSchema(db);
  const prior = await db.prepare("SELECT patron_pubkey, amount_sats FROM credit_grants WHERE grant_id = ?").bind(grantId).first();
  if (prior) {
    if (prior.patron_pubkey !== patron || prior.amount_sats !== amountSats) {
      return { ok: false, error: "grant_id already used with different parameters" };
    }
    const account2 = await getAccount(db, patron);
    if (!account2)
      return { ok: false, error: "account missing for recorded grant" };
    return { ok: true, duplicate: true, account: account2 };
  }
  const insert = await db.prepare(
    "INSERT OR IGNORE INTO credit_grants (grant_id, patron_pubkey, amount_sats, created_at) VALUES (?, ?, ?, ?)"
  ).bind(grantId, patron, amountSats, nowSeconds).run();
  if ((insert.meta?.changes ?? 1) === 0) {
    const account2 = await getAccount(db, patron);
    return account2 ? { ok: true, duplicate: true, account: account2 } : { ok: false, error: "account missing for recorded grant" };
  }
  const setExpiry = expiresAt !== void 0;
  await db.prepare(
    `INSERT INTO relay_accounts (pubkey, balance_msats, cap_sats, expires_at, revoked, events_billed, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, ?)
     ON CONFLICT(pubkey) DO UPDATE SET
       balance_msats = balance_msats + excluded.balance_msats,
       cap_sats = cap_sats + excluded.cap_sats,
       expires_at = CASE WHEN ? THEN excluded.expires_at ELSE expires_at END,
       revoked = 0,
       updated_at = excluded.updated_at`
  ).bind(patron, amountSats * 1e3, amountSats, setExpiry ? expiresAt : null, nowSeconds, setExpiry ? 1 : 0).run();
  const account = await getAccount(db, patron);
  return account ? { ok: true, duplicate: false, account } : { ok: false, error: "account write failed" };
}
__name(creditAccount, "creditAccount");
async function getAccount(db, patron) {
  await ensureSchema(db);
  return await db.prepare(`SELECT ${ACCOUNT_COLS} FROM relay_accounts a WHERE a.pubkey = ?`).bind(patron).first();
}
__name(getAccount, "getAccount");
async function revokeAccount(db, patron, nowSeconds) {
  await ensureSchema(db);
  const r = await db.prepare("UPDATE relay_accounts SET revoked = 1, updated_at = ? WHERE pubkey = ?").bind(nowSeconds, patron).run();
  return (r.meta?.changes ?? 0) > 0;
}
__name(revokeAccount, "revokeAccount");
async function registerChildKey(db, child, patron, nowSeconds) {
  await ensureSchema(db);
  if (child === patron)
    return { ok: false, error: "child key must differ from the patron pubkey" };
  if (!await getAccount(db, patron))
    return { ok: false, error: "patron account not found" };
  if (await getAccount(db, child))
    return { ok: false, error: "child key is itself a patron account" };
  await db.prepare(
    `INSERT INTO registered_keys (pubkey, patron_pubkey, created_at) VALUES (?, ?, ?)
     ON CONFLICT(pubkey) DO UPDATE SET patron_pubkey = excluded.patron_pubkey`
  ).bind(child, patron, nowSeconds).run();
  return { ok: true };
}
__name(registerChildKey, "registerChildKey");
async function unregisterChildKey(db, child) {
  await ensureSchema(db);
  const r = await db.prepare("DELETE FROM registered_keys WHERE pubkey = ?").bind(child).run();
  return (r.meta?.changes ?? 0) > 0;
}
__name(unregisterChildKey, "unregisterChildKey");
async function listChildKeys(db, patron) {
  const rows2 = await db.prepare("SELECT pubkey FROM registered_keys WHERE patron_pubkey = ? ORDER BY created_at").bind(patron).all();
  return rows2.results.map((r) => r.pubkey);
}
__name(listChildKeys, "listChildKeys");
async function applyUsage(db, usage, msatsPerEvent, nowSeconds) {
  const entries = Object.entries(usage).filter(([, n]) => n > 0);
  if (entries.length === 0)
    return;
  await ensureSchema(db);
  for (let i = 0; i < entries.length; i += 50) {
    await db.batch(entries.slice(i, i + 50).map(([patron, n]) => db.prepare("UPDATE relay_accounts SET balance_msats = balance_msats - ?, events_billed = events_billed + ?, updated_at = ? WHERE pubkey = ?").bind(n * msatsPerEvent, n, nowSeconds, patron)));
  }
}
__name(applyUsage, "applyUsage");

// src/limiter.ts
var _FixedWindowLimiter = class _FixedWindowLimiter {
  constructor(max, windowMs = 6e4, now = () => Date.now(), maxKeys = 1e4) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.maxKeys = maxKeys;
    this.windows = /* @__PURE__ */ new Map();
  }
  allow(key) {
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      if (this.windows.size >= this.maxKeys)
        this.sweep(t);
      this.windows.set(key, { start: t, count: 1 });
      return true;
    }
    if (w.count >= this.max)
      return false;
    w.count++;
    return true;
  }
  sweep(t) {
    for (const [k, w] of this.windows)
      if (t - w.start >= this.windowMs)
        this.windows.delete(k);
    if (this.windows.size >= this.maxKeys)
      this.windows.clear();
  }
};
__name(_FixedWindowLimiter, "FixedWindowLimiter");
var FixedWindowLimiter = _FixedWindowLimiter;

// src/admission.ts
var _AdmissionControl = class _AdmissionControl {
  constructor(db, config, pendingFor, now = () => Date.now()) {
    this.db = db;
    this.config = config;
    this.pendingFor = pendingFor;
    this.now = now;
    this.cache = /* @__PURE__ */ new Map();
    this.ipLimiter = new FixedWindowLimiter(config.inboundIpLimitPerMin, 6e4, now);
    this.recipientLimiter = new FixedWindowLimiter(config.inboundRecipientLimitPerMin, 6e4, now);
  }
  /**
   * Drop cached funded-account state after a flush. Unknown / unfunded pubkey
   * misses stay cached for the TTL so a metering flush does not re-query D1.
   */
  invalidate() {
    for (const [pk, hit] of this.cache)
      if (hit.value !== null)
        this.cache.delete(pk);
  }
  async resolve(pubkeys, fresh = false) {
    const t = this.now();
    const out = /* @__PURE__ */ new Map();
    const missing = [];
    for (const pk of pubkeys) {
      const hit = this.cache.get(pk);
      if (!fresh && hit && t - hit.at < this.config.accountCacheTtlMs)
        out.set(pk, hit.value);
      else
        missing.push(pk);
    }
    if (missing.length > 0) {
      const found = await resolveKeys(this.db, missing, !fresh);
      for (const pk of missing) {
        const value = found.get(pk) ?? null;
        this.cache.set(pk, { value, at: t });
        out.set(pk, value);
      }
    }
    return out;
  }
  pendingMsats(patron) {
    return this.pendingFor(patron) * this.config.msatsPerEvent;
  }
  async admit(event, ip) {
    const nowSec = Math.floor(this.now() / 1e3);
    let author = (await this.resolve([event.pubkey])).get(event.pubkey) ?? null;
    if (author) {
      if (this.authorProblem(author, nowSec)) {
        author = (await this.resolve([event.pubkey], true)).get(event.pubkey) ?? author;
      }
      const problem = this.authorProblem(author, nowSec);
      if (problem)
        return { ok: false, message: problem };
      return { ok: true, bill: author.patron };
    }
    if (isCounterpartyReplyKind(event.kind)) {
      const recipients = pTags(event.tags).filter((p) => p !== event.pubkey);
      if (recipients.length > 0) {
        const resolved = await this.resolve(recipients);
        const active = recipients.map((p) => resolved.get(p)).find((r) => !!r && isActive(r.account, nowSec, this.pendingMsats(r.patron), this.config.msatsPerEvent));
        if (active) {
          if (!this.ipLimiter.allow(ip)) {
            return { ok: false, message: "rate-limited: too many unfunded deliveries from this address" };
          }
          if (!this.recipientLimiter.allow(active.patron)) {
            return { ok: false, message: "rate-limited: too many unfunded deliveries to this recipient" };
          }
          return { ok: true, bill: null };
        }
      }
    }
    return { ok: false, message: MSG_NOT_FUNDED };
  }
  authorProblem(author, nowSec) {
    const a = author.account;
    if (a.revoked)
      return MSG_REVOKED;
    if (isExpired(a, nowSec))
      return MSG_EXHAUSTED;
    if (a.balance_msats - this.pendingMsats(author.patron) < this.config.msatsPerEvent)
      return MSG_EXHAUSTED;
    return null;
  }
};
__name(_AdmissionControl, "AdmissionControl");
var AdmissionControl = _AdmissionControl;

// src/metering.ts
var PENDING_KEY = "metering:pending";
var _CreditMeter = class _CreditMeter {
  constructor(storage, db, msatsPerEvent, threshold) {
    this.storage = storage;
    this.db = db;
    this.msatsPerEvent = msatsPerEvent;
    this.threshold = threshold;
    this.pending = {};
    this.loaded = false;
    this.flushing = null;
  }
  async load() {
    if (this.loaded)
      return;
    this.pending = await this.storage.get(PENDING_KEY) ?? {};
    this.loaded = true;
  }
  pendingFor(patron) {
    return this.pending[patron] ?? 0;
  }
  totalPending() {
    return Object.values(this.pending).reduce((a, b) => a + b, 0);
  }
  snapshot() {
    return { ...this.pending };
  }
  /** Record one billed event and persist the delta before the OK is sent. */
  async record(patron) {
    await this.load();
    this.pending[patron] = (this.pending[patron] ?? 0) + 1;
    await this.storage.put(PENDING_KEY, this.pending);
    return this.totalPending() >= this.threshold;
  }
  /** Write pending deltas to D1. Deltas recorded during the write are kept for the next flush. */
  async flush(nowSeconds = Math.floor(Date.now() / 1e3)) {
    if (this.flushing)
      return this.flushing;
    this.flushing = (async () => {
      await this.load();
      const batch = { ...this.pending };
      if (this.totalPending() === 0)
        return;
      await applyUsage(this.db, batch, this.msatsPerEvent, nowSeconds);
      for (const [patron, n] of Object.entries(batch)) {
        const left = (this.pending[patron] ?? 0) - n;
        if (left > 0)
          this.pending[patron] = left;
        else
          delete this.pending[patron];
      }
      await this.storage.put(PENDING_KEY, this.pending);
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }
};
__name(_CreditMeter, "CreditMeter");
var CreditMeter = _CreditMeter;

// src/peers.ts
var _PeerForwarder = class _PeerForwarder {
  constructor(hot, send, now = () => Date.now()) {
    this.hot = hot;
    this.send = send;
    this.now = now;
    this.ephemeral = [];
    this.inflight = null;
  }
  /** Queue an accepted event for its peers. Synchronous, so a stored event is durable before OK is sent. */
  enqueue(event, peers) {
    if (peers.length === 0)
      return;
    if (isEphemeralKind(event.kind))
      this.ephemeral.push({ event, at: this.now(), peers: new Set(peers) });
    else
      this.hot.enqueuePeers(peers, event);
  }
  /** Events still waiting for at least one peer. */
  pending() {
    return this.hot.peerOutboxSize() + this.ephemeral.length;
  }
  /**
   * Drain the queues to `peers`, every peer concurrently. One drain runs at a time; a caller
   * arriving mid-drain joins it, and the drain picks up its event. Never rejects.
   */
  flush(peers) {
    if (this.inflight)
      return this.inflight;
    const task = Promise.resolve().then(() => this.drain(peers));
    this.inflight = task;
    return task;
  }
  async drain(peers) {
    const down = /* @__PURE__ */ new Set();
    for (; ; ) {
      this.dropExpiredEphemeral();
      const batches = peers.filter((p) => !down.has(p)).map((peer) => {
        const rows2 = this.hot.peekPeerOutbox(peer, PEER_BATCH_LIMIT);
        const live = this.ephemeral.filter((e) => e.peers.has(peer)).slice(0, PEER_BATCH_LIMIT - rows2.length);
        return { peer, rows: rows2, live };
      }).filter((b) => b.rows.length + b.live.length > 0);
      if (batches.length === 0) {
        this.inflight = null;
        return;
      }
      const results = await Promise.allSettled(batches.map((b) => this.send(b.peer, [...b.rows.map((r) => r.event), ...b.live.map((e) => e.event)])));
      const taken = /* @__PURE__ */ new Map();
      batches.forEach((b, i) => {
        const result = results[i];
        for (const row of b.rows)
          if (!taken.has(row.seq))
            taken.set(row.seq, { row, by: /* @__PURE__ */ new Set() });
        if (result.status === "rejected") {
          down.add(b.peer);
          console.error(`peer forward to ${b.peer} failed; will retry:`, result.reason);
          return;
        }
        for (const row of b.rows)
          taken.get(row.seq).by.add(b.peer);
        for (const e of b.live)
          e.peers.delete(b.peer);
      });
      this.hot.settlePeerOutbox([...taken.values()].filter(({ by }) => by.size > 0).map(({ row, by }) => ({ seq: row.seq, remaining: row.peers.filter((p) => !by.has(p)) })));
      this.ephemeral = this.ephemeral.filter((e) => e.peers.size > 0);
    }
  }
  dropExpiredEphemeral() {
    const cutoff = this.now() - EPHEMERAL_FORWARD_TTL_MS;
    this.ephemeral = this.ephemeral.filter((e) => e.at > cutoff);
  }
};
__name(_PeerForwarder, "PeerForwarder");
var PeerForwarder = _PeerForwarder;

// src/placement.ts
var INTERNAL_PLACEMENT_PATH = "/internal/placement";
var INTERNAL_DRAIN_PATH = "/internal/drain";
var INTERNAL_RETIRE_PATH = "/internal/retire";
var INTERNAL_REHYDRATE_PATH = "/internal/rehydrate";
var COLO_TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace";
function candidateName(version) {
  return `${EASTERN_CANDIDATE_PREFIX}${version}`;
}
__name(candidateName, "candidateName");
function parseTraceColo(body) {
  const m = /^colo=([A-Za-z]{3})\s*$/m.exec(body);
  return m ? m[1].toUpperCase() : null;
}
__name(parseTraceColo, "parseTraceColo");
async function probeColo(fetcher = fetch) {
  try {
    const res = await fetcher(COLO_TRACE_URL, { headers: { "Cache-Control": "no-cache" } });
    if (!res.ok)
      return null;
    return parseTraceColo(await res.text());
  } catch (error) {
    console.error("colo probe failed:", error);
    return null;
  }
}
__name(probeColo, "probeColo");
async function rows(db) {
  try {
    return await selectRows(db);
  } catch (error) {
    if (!isMissingRelationError(error))
      throw error;
    await db.batch(PLACEMENT_SCHEMA.map((sql) => db.prepare(sql)));
    return [];
  }
}
__name(rows, "rows");
async function selectRows(db) {
  return await (async () => {
    const r = await db.prepare("SELECT name, version, state, colo, created_at, updated_at FROM relay_placement ORDER BY version").all();
    return r.results ?? [];
  })();
}
__name(selectRows, "selectRows");
async function liveEasternName(db) {
  const live = (await rows(db)).find((r) => r.state === "live");
  return live?.name ?? LEGACY_EASTERN_NAME;
}
__name(liveEasternName, "liveEasternName");
async function setState(db, name, state, now, colo) {
  await db.prepare("UPDATE relay_placement SET state = ?, colo = COALESCE(?, colo), updated_at = ? WHERE name = ?").bind(state, colo ?? null, now, name).run();
}
__name(setState, "setState");
function stubFor(env, name) {
  return env.RELAY_DO.get(env.RELAY_DO.idFromName(name), { locationHint: RELAY_REGIONS.enam.locationHint });
}
__name(stubFor, "stubFor");
async function callObject(env, name, path, method = "GET") {
  const res = await stubFor(env, name).fetch(`https://relay-do${path}`, { method, headers: { "X-Relay-Region": "enam" } });
  if (!res.ok)
    throw new Error(`${name} ${path} answered ${res.status}`);
  return await res.json();
}
__name(callObject, "callObject");
async function finishDrains(env, now = Math.floor(Date.now() / 1e3)) {
  const db = env.RELAY_DATABASE;
  const out = {};
  for (const row of (await rows(db)).filter((r) => r.state === "draining")) {
    try {
      const report = await callObject(env, row.name, INTERNAL_DRAIN_PATH, "POST");
      out[row.name] = report;
      if (report.drained) {
        await callObject(env, await liveEasternName(db), INTERNAL_REHYDRATE_PATH, "POST").catch((error) => console.error("placement: rehydrating the live eastern object after a drain failed:", error));
        await setState(db, row.name, "retired", now);
        console.log(`placement: drained and retired ${row.name}`);
      } else {
        console.log(`placement: ${row.name} still draining`, report);
      }
    } catch (error) {
      out[row.name] = { error: String(error?.message ?? error) };
      console.error(`placement: drain of ${row.name} failed; will retry:`, error);
    }
  }
  return out;
}
__name(finishDrains, "finishDrains");
async function runProbe(env, now = Math.floor(Date.now() / 1e3)) {
  const db = env.RELAY_DATABASE;
  await finishDrains(env, now);
  const all2 = await rows(db);
  const live = all2.find((r) => r.state === "live");
  const liveName = live?.name ?? LEGACY_EASTERN_NAME;
  if (live && live.colo === EASTERN_TARGET_COLO) {
    return { adopted: live.name, live: live.name, attempts: [], outcome: "already_pinned" };
  }
  const attempts = [];
  const queue = all2.filter((r) => r.state === "candidate").map((r) => r.version);
  let next = Math.max(0, ...all2.map((r) => r.version)) + 1;
  for (let i = 0; i < PLACEMENT_MAX_ATTEMPTS; i++) {
    const version = queue.length > 0 ? queue.shift() : next++;
    const name = candidateName(version);
    await db.prepare(
      `INSERT INTO relay_placement (name, version, state, colo, created_at, updated_at) VALUES (?, ?, 'candidate', NULL, ?, ?)
       ON CONFLICT(name) DO NOTHING`
    ).bind(name, version, now, now).run();
    let colo = null;
    try {
      colo = (await callObject(env, name, INTERNAL_PLACEMENT_PATH)).colo;
    } catch (error) {
      console.error(`placement: probe of ${name} failed:`, error);
    }
    const adopted = colo === EASTERN_TARGET_COLO;
    attempts.push({ name, colo, adopted });
    console.log(`placement: candidate ${name} reports colo ${colo ?? "unknown"}${adopted ? "; adopting" : "; rejected"}`);
    if (adopted) {
      await callObject(env, liveName, `${INTERNAL_DRAIN_PATH}?prepare=1`, "POST").catch((error) => console.error(`placement: pre-cutover flush of ${liveName} failed:`, error));
      try {
        await callObject(env, name, INTERNAL_REHYDRATE_PATH, "POST");
      } catch (error) {
        console.error("placement: candidate reports EWR but could not re-import D1; left as candidate:", name, error);
        return { adopted: null, live: liveName, attempts, outcome: "exhausted" };
      }
      await db.batch([
        db.prepare(
          `INSERT INTO relay_placement (name, version, state, colo, created_at, updated_at) VALUES (?, 0, 'draining', NULL, ?, ?)
           ON CONFLICT(name) DO UPDATE SET state = 'draining', updated_at = excluded.updated_at`
        ).bind(liveName, now, now),
        db.prepare(`UPDATE relay_placement SET state = 'live', colo = ?, updated_at = ? WHERE name = ?`).bind(colo, now, name)
      ]);
      await finishDrains(env, now);
      return { adopted: name, live: name, attempts, outcome: "adopted" };
    }
    try {
      await callObject(env, name, INTERNAL_RETIRE_PATH, "POST");
    } catch (error) {
      console.error(`placement: retiring rejected candidate ${name} failed:`, error);
    }
    await setState(db, name, "rejected", now, colo);
  }
  console.error(`placement: no candidate reported ${EASTERN_TARGET_COLO} in ${PLACEMENT_MAX_ATTEMPTS} attempts; ${liveName} stays live`);
  return { adopted: null, live: liveName, attempts, outcome: "exhausted" };
}
__name(runProbe, "runProbe");
async function checkPlacement(env, now = Math.floor(Date.now() / 1e3)) {
  const db = env.RELAY_DATABASE;
  const draining = await finishDrains(env, now);
  const all2 = await rows(db);
  const live = all2.find((r) => r.state === "live");
  const liveName = live?.name ?? LEGACY_EASTERN_NAME;
  let colo = null;
  try {
    colo = (await callObject(env, liveName, INTERNAL_PLACEMENT_PATH)).colo;
  } catch (error) {
    console.error(`placement: drift check of ${liveName} failed:`, error);
  }
  if (live && colo)
    await setState(db, liveName, "live", now, colo);
  const pinned = live !== void 0;
  const drift = pinned && colo !== null && colo !== EASTERN_TARGET_COLO;
  if (drift)
    console.error(`placement: DRIFT ${liveName} reports ${colo}, expected ${EASTERN_TARGET_COLO}`);
  return {
    live: liveName,
    pinned,
    colo,
    target: EASTERN_TARGET_COLO,
    drift,
    checked_at: now,
    draining,
    candidates: all2.filter((r) => r.name !== liveName)
  };
}
__name(checkPlacement, "checkPlacement");

// src/regions.ts
var ALL_REGIONS = Object.keys(RELAY_REGIONS);
function isRelayRegion(value) {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RELAY_REGIONS, value);
}
__name(isRelayRegion, "isRelayRegion");
function regionFor(cf) {
  const colo = typeof cf?.colo === "string" ? cf.colo.toUpperCase() : "";
  if (EASTERN_EDGE_COLOS.has(colo))
    return "enam";
  const continent = cf?.continent?.toUpperCase() ?? "";
  const lon = cf?.longitude ? Number(cf.longitude) : NaN;
  for (const rule of REGION_ROUTES) {
    if (rule.continent !== continent)
      continue;
    const bounded = rule.minLon !== void 0 || rule.maxLon !== void 0;
    if (bounded && !Number.isFinite(lon))
      continue;
    if (rule.minLon !== void 0 && lon < rule.minLon)
      continue;
    if (rule.maxLon !== void 0 && lon >= rule.maxLon)
      continue;
    return rule.region;
  }
  return DEFAULT_RELAY_REGION;
}
__name(regionFor, "regionFor");
function peersOf(self) {
  return ALL_REGIONS.filter((r) => r !== self);
}
__name(peersOf, "peersOf");
async function regionObjectName(env, region) {
  if (region !== "enam")
    return RELAY_REGIONS[region].name;
  return await withD1Schema(env.RELAY_DATABASE, () => liveEasternName(env.RELAY_DATABASE));
}
__name(regionObjectName, "regionObjectName");
async function regionStub(env, region) {
  const name = await regionObjectName(env, region);
  return env.RELAY_DO.get(env.RELAY_DO.idFromName(name), { locationHint: RELAY_REGIONS[region].locationHint });
}
__name(regionStub, "regionStub");
async function regionFetch(env, region, input, init) {
  const request = new Request(input, init);
  request.headers.set(RELAY_REGION_HEADER, region);
  return (await regionStub(env, region)).fetch(request);
}
__name(regionFetch, "regionFetch");
async function eachRegion(fn) {
  const settled = await Promise.allSettled(ALL_REGIONS.map(fn));
  return new Map(ALL_REGIONS.map((r, i) => [r, settled[i]]));
}
__name(eachRegion, "eachRegion");

// src/durable-object.ts
var STARTED_KEY = "metrics:started_at";
var COUNTERS_KEY = "metrics:counters";
var REGION_KEY = "region";
var COLO_KEY = "placement:colo";
var DRAINING_KEY = "placement:draining";
var RETIRED_KEY = "placement:retired";
var MOVED_CLOSE_REASON = "eastern relay moved to Newark; reconnect";
var RETIRED_CLOSE_REASON = "relay moved to regional objects; reconnect";
var EPHEMERAL_DEDUPE_MS = 5 * 6e4;
var INTERNAL_METRICS_PATH = "/internal/metrics";
var INTERNAL_FLUSH_PATH = "/internal/flush";
var INTERNAL_PRUNE_PATH = "/internal/prune";
var INTERNAL_PEER_EVENTS_PATH = "/internal/peer-events";
var _RelayDO = class _RelayDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = /* @__PURE__ */ new Map();
    this.seenEphemeral = /* @__PURE__ */ new Map();
    this.metrics = new RelayMetrics();
    /** This object's region, learned from the Worker's header and kept in storage; null for the retired singleton. */
    this.region = null;
    this.startedAt = null;
    this.countersLoaded = false;
    /** Colo this object reported for itself, kept in storage. */
    this.colo = null;
    /** A replaced eastern object: flushes its outboxes, then closes its sockets. */
    this.draining = false;
    /** A rejected candidate: refuses everything and holds no storage. */
    this.retired = false;
    this.hydrating = null;
    this.archiving = null;
    this.config = resolveConfig(env);
    this.meter = new CreditMeter(state.storage, env.RELAY_DATABASE, this.config.msatsPerEvent, this.config.flushThreshold);
    this.admission = new AdmissionControl(env.RELAY_DATABASE, this.config, (p) => this.meter.pendingFor(p));
    this.hot = new HotEventStore(state.storage);
    this.hot.init();
    this.peers = new PeerForwarder(this.hot, (peer, events) => this.sendToPeer(peer, events));
    this.ready = state.blockConcurrencyWhile(async () => {
      await this.meter.load();
      this.startedAt = await state.storage.get(STARTED_KEY) ?? null;
      if (this.startedAt === null) {
        this.startedAt = Date.now();
        await state.storage.put(STARTED_KEY, this.startedAt);
      }
      const counters = await state.storage.get(COUNTERS_KEY);
      if (counters)
        this.metrics.restore(counters);
      const region = await state.storage.get(REGION_KEY);
      if (isRelayRegion(region))
        this.region = region;
      this.colo = await state.storage.get(COLO_KEY) ?? null;
      this.draining = await state.storage.get(DRAINING_KEY) === true;
      this.retired = await state.storage.get(RETIRED_KEY) === true;
      this.countersLoaded = true;
      if (this.retired)
        return;
      await this.hydrateHotStore();
      await this.restoreSessions();
    });
  }
  // -----------------------------------------------------------------------
  // HTTP entry: WebSocket upgrade, internal metrics/flush/prune from the Worker, peer events
  // -----------------------------------------------------------------------
  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname === INTERNAL_RETIRE_PATH && request.method === "POST") {
      if (this.draining || this.state.getWebSockets().length > 0 || this.hot.outboxSize() > 0 || this.peers.pending() > 0 || this.meter.totalPending() > 0) {
        return new Response("refusing to retire an object that has served traffic", { status: 409 });
      }
      return Response.json(await this.retire());
    }
    if (this.retired)
      return new Response("retired candidate", { status: 410 });
    await this.learnRegion(request.headers.get(RELAY_REGION_HEADER));
    if (url.pathname === INTERNAL_PLACEMENT_PATH)
      return Response.json({ colo: await this.reportColo() });
    if (url.pathname === INTERNAL_REHYDRATE_PATH && request.method === "POST") {
      this.hot.markUnhydrated();
      await this.hydrateHotStore();
      return Response.json({ hot_events: this.hot.countEvents() });
    }
    if (url.pathname === INTERNAL_DRAIN_PATH && request.method === "POST") {
      return Response.json(await this.drain(url.searchParams.get("prepare") !== "1"));
    }
    if (url.pathname === INTERNAL_PEER_EVENTS_PATH && request.method === "POST") {
      const body = await request.json();
      const relayed = await this.receivePeerEvents(Array.isArray(body.events) ? body.events : []);
      return Response.json({ relayed });
    }
    if (url.pathname === INTERNAL_METRICS_PATH)
      return Response.json(await this.metricsSnapshot());
    if (url.pathname === INTERNAL_FLUSH_PATH) {
      await this.flushMeter();
      await this.flushArchive();
      await this.flushPeers();
      return Response.json({ flushed: true, pending: this.meter.snapshot() });
    }
    if (url.pathname === INTERNAL_PRUNE_PATH) {
      const result = this.hot.pruneEvents(this.config.retentionSeconds);
      this.deferArchive({ op: "prune", nowSeconds: Math.floor(Date.now() / 1e3) });
      return Response.json(result);
    }
    if (request.headers.get("Upgrade") !== "websocket")
      return new Response("Expected Upgrade: websocket", { status: 426 });
    if (this.draining)
      return new Response("relay moved; reconnect", { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    const session = {
      id: crypto.randomUUID(),
      webSocket: server,
      subscriptions: /* @__PURE__ */ new Map(),
      eventRateLimiter: new RateLimiter(perMs(EVENT_RATE_LIMIT.perMinute), EVENT_RATE_LIMIT.burst),
      reqRateLimiter: new RateLimiter(perMs(REQ_RATE_LIMIT.perMinute), REQ_RATE_LIMIT.burst),
      bookmark: "first-unconstrained",
      host: request.headers.get("host") || url.host,
      challenge: this.config.authRequired ? randomChallenge() : void 0,
      authenticatedPubkeys: /* @__PURE__ */ new Set(),
      ip: request.headers.get("CF-Connecting-IP") || "unknown"
    };
    this.sessions.set(session.id, session);
    server.serializeAttachment(this.attachmentOf(session));
    this.state.acceptWebSocket(server);
    if (session.challenge)
      server.send(JSON.stringify(["AUTH", session.challenge]));
    await this.ensureAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }
  /** Periodic flush of batched usage to D1, hot-store prune, and archive retry. */
  async alarm() {
    await this.ready;
    if (this.retired) {
      await this.state.storage.deleteAlarm();
      return;
    }
    await this.flushMeter();
    await this.persistCounters();
    const pruned = this.hot.pruneEvents(this.config.retentionSeconds);
    if (pruned.expired + pruned.byAge > 0) {
      this.hot.enqueue({ op: "prune", nowSeconds: Math.floor(Date.now() / 1e3) });
    }
    await this.flushArchive();
    await this.flushPeers();
    this.closeIfRetired();
    if (this.draining) {
      await this.drain(true);
      return;
    }
    if (this.state.getWebSockets().length > 0 || this.meter.totalPending() > 0 || this.hot.outboxSize() > 0 || this.peers.pending() > 0) {
      await this.state.storage.setAlarm(Date.now() + this.config.flushIntervalMs);
    }
  }
  async ensureAlarm() {
    if (await this.state.storage.getAlarm() === null) {
      await this.state.storage.setAlarm(Date.now() + this.config.flushIntervalMs);
    }
  }
  async flushMeter() {
    try {
      await this.meter.flush();
      this.admission.invalidate();
    } catch (error) {
      console.error("metering flush failed; deltas kept for the next flush:", error);
    }
  }
  async persistCounters() {
    if (this.countersLoaded)
      await this.state.storage.put(COUNTERS_KEY, this.metrics.counters);
  }
  async metricsSnapshot() {
    const now = Date.now();
    return {
      region: this.region,
      started_at: this.startedAt === null ? null : Math.floor(this.startedAt / 1e3),
      uptime_seconds: this.startedAt === null ? null : Math.floor((now - this.startedAt) / 1e3),
      active_sockets: this.state.getWebSockets().length,
      accept_latency: this.metrics.latency(),
      accept_latency_samples: this.metrics.latencySamples(),
      events: { ...this.metrics.counters },
      pending_usage: this.meter.snapshot(),
      msats_per_event: this.config.msatsPerEvent,
      hot_events: this.hot.countEvents(),
      peer_pending: this.peers.pending()
    };
  }
  // -----------------------------------------------------------------------
  // Placement: colo probe, drain of a replaced eastern object, retirement of a rejected candidate
  // -----------------------------------------------------------------------
  async reportColo() {
    const colo = await probeColo();
    if (colo && colo !== this.colo) {
      this.colo = colo;
      await this.state.storage.put(COLO_KEY, colo);
    }
    return colo ?? this.colo;
  }
  pendingWork() {
    return {
      pending_usage: this.meter.totalPending(),
      archive_pending: this.hot.outboxSize(),
      peer_pending: this.peers.pending()
    };
  }
  /**
   * Flush usage, the D1 archive and the peer outbox. With `close`, this object is being replaced:
   * it stops accepting sockets and messages, and once nothing is pending it closes its sockets
   * (1012) so clients reconnect through the Worker to the live eastern object. Work still pending
   * keeps the alarm running, so nothing queued is dropped.
   */
  async drain(close) {
    if (close && !this.draining) {
      this.draining = true;
      await this.state.storage.put(DRAINING_KEY, true);
    }
    await this.flushMeter();
    await this.flushArchive();
    await this.flushPeers();
    const pending = this.pendingWork();
    const flushed = pending.pending_usage + pending.archive_pending + pending.peer_pending === 0;
    if (this.draining && flushed)
      this.closeSockets(MOVED_CLOSE_REASON);
    const active = this.state.getWebSockets().length;
    if (this.draining && !(flushed && active === 0))
      await this.ensureAlarm();
    if (this.draining && flushed && active === 0)
      await this.state.storage.deleteAlarm();
    return { drained: this.draining && flushed && active === 0, ...pending, active_sockets: active };
  }
  /** A rejected candidate: close sockets, stop the alarm, and delete all storage. */
  async retire() {
    this.closeSockets(MOVED_CLOSE_REASON);
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    this.retired = true;
    this.draining = false;
    this.colo = null;
    await this.state.storage.put(RETIRED_KEY, true);
    return { retired: true };
  }
  closeSockets(reason) {
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.close(1012, reason);
      } catch (error) {
        console.error("socket close failed:", error);
      }
    }
  }
  // -----------------------------------------------------------------------
  // Regions and peer fan-out
  // -----------------------------------------------------------------------
  async learnRegion(header) {
    if (!isRelayRegion(header) || header === this.region)
      return;
    this.region = header;
    await this.state.storage.put(REGION_KEY, header);
  }
  /**
   * An object never stamped with a region is the retired singleton. Hibernated sockets survive a
   * deploy, so once its usage and archive are flushed it closes them (1012, service restart) and
   * clients reconnect through the Worker to their regional object.
   */
  closeIfRetired() {
    if (this.region !== null)
      return;
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.close(1012, RETIRED_CLOSE_REASON);
      } catch (error) {
        console.error("retired socket close failed:", error);
      }
    }
  }
  peerRegions() {
    return this.region === null ? [] : peersOf(this.region);
  }
  flushPeers() {
    return this.peers.flush(this.peerRegions());
  }
  async sendToPeer(peer, events) {
    const res = await regionFetch(this.env, peer, `https://relay-do${INTERNAL_PEER_EVENTS_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events })
    });
    if (!res.ok)
      throw new Error(`peer ${peer} answered ${res.status}`);
  }
  /** Forward an accepted event to every peer after the local broadcast, without holding up the OK. */
  forwardToPeers(event) {
    const peers = this.peerRegions();
    if (peers.length === 0)
      return;
    this.peers.enqueue(event, peers);
    this.defer(this.peers.flush(peers).then(() => this.peers.pending() > 0 ? this.ensureAlarm() : void 0));
  }
  /**
   * Events another region already admitted and billed: no admission, billing, archive or
   * re-forwarding here. Stored kinds go into this hot store (a duplicate is skipped, so a retried
   * batch is not delivered twice); ephemeral kinds are only broadcast, deduplicated by id.
   */
  async receivePeerEvents(events) {
    let relayed = 0;
    for (const event of events) {
      if (!event || typeof event.id !== "string" || !Number.isInteger(event.kind))
        continue;
      if (isEphemeralKind(event.kind)) {
        if (!this.markEphemeralSeen(event.id))
          continue;
      } else {
        await this.hydrateHotStore();
        const result = event.kind === DELETION_KIND ? this.hot.applyDeletion(event) : this.hot.saveEvent(event);
        if (!result.success)
          continue;
      }
      this.metrics.counters.relayed_in++;
      relayed++;
      await this.broadcast(event);
    }
    return relayed;
  }
  // -----------------------------------------------------------------------
  // Hot store hydration and D1 archive
  // -----------------------------------------------------------------------
  async hydrateHotStore() {
    if (this.hot.isHydrated())
      return;
    if (this.hydrating)
      return this.hydrating;
    this.hydrating = (async () => {
      try {
        const now = Math.floor(Date.now() / 1e3);
        const snapshot = await withD1Schema(this.env.RELAY_DATABASE, async () => {
          const events = await this.env.RELAY_DATABASE.prepare(
            `SELECT id, pubkey, created_at, kind, tags, content, sig, expires_at FROM events
             WHERE expires_at IS NULL OR expires_at > ?`
          ).bind(now).all();
          const tags = await this.env.RELAY_DATABASE.prepare(
            "SELECT event_id, tag_name, tag_value FROM tags"
          ).all();
          return { events: events.results ?? [], tags: tags.results ?? [] };
        });
        this.hot.importSnapshot(snapshot.events, snapshot.tags);
      } catch (error) {
        console.error("hot store hydration from D1 failed:", error);
        throw error;
      } finally {
        this.hydrating = null;
      }
    })();
    return this.hydrating;
  }
  defer(task) {
    try {
      this.state.waitUntil(task);
    } catch {
    }
  }
  deferArchive(op) {
    this.hot.enqueue(op);
    this.defer(this.flushArchive());
  }
  async flushArchive() {
    if (this.archiving)
      return this.archiving;
    this.archiving = (async () => {
      for (const item of this.hot.peekOutbox()) {
        try {
          if (item.op.op === "event") {
            const event = item.op.event;
            const result = await withD1Schema(this.env.RELAY_DATABASE, () => event.kind === DELETION_KIND ? applyDeletion(event, this.env) : saveEvent(event, this.env));
            if (!result.success && !result.message.startsWith("duplicate:")) {
              throw new Error(result.message);
            }
          } else {
            await pruneEvents(this.env.RELAY_DATABASE, this.config.retentionSeconds, item.op.nowSeconds);
          }
          this.hot.ackOutbox(item.seq);
        } catch (error) {
          console.error("D1 archive failed; will retry:", error);
          break;
        }
      }
    })().finally(() => {
      this.archiving = null;
    });
    return this.archiving;
  }
  // -----------------------------------------------------------------------
  // Hibernation handlers
  // -----------------------------------------------------------------------
  async webSocketMessage(ws, message) {
    await this.ready;
    if (this.draining || this.retired) {
      try {
        ws.close(1012, MOVED_CLOSE_REASON);
      } catch (error) {
        console.error("draining socket close failed:", error);
      }
      return;
    }
    const attachment = ws.deserializeAttachment();
    if (!attachment) {
      ws.close(1011, "session not found");
      return;
    }
    let session = this.sessions.get(attachment.sessionId);
    if (!session) {
      session = await this.sessionFromAttachment(ws, attachment);
      this.sessions.set(session.id, session);
    }
    try {
      const text = typeof message === "string" ? message : new TextDecoder().decode(message);
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        ws.send(JSON.stringify(["NOTICE", "invalid: expected a JSON array"]));
        return;
      }
      await this.handleMessage(session, parsed);
      await this.persistSession(session);
    } catch (error) {
      ws.send(JSON.stringify(["NOTICE", error instanceof SyntaxError ? "invalid: JSON format" : "error: failed to process message"]));
    }
  }
  async webSocketClose(ws) {
    const attachment = ws.deserializeAttachment();
    if (!attachment)
      return;
    this.sessions.delete(attachment.sessionId);
    await this.state.storage.delete(`subs:${attachment.sessionId}`);
  }
  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
  attachmentOf(s, extras = {}) {
    return {
      sessionId: s.id,
      bookmark: s.bookmark,
      host: s.host,
      challenge: s.challenge,
      authenticatedPubkeys: [...s.authenticatedPubkeys],
      ip: s.ip,
      ...extras
    };
  }
  subscriptionPayload(s) {
    return Object.fromEntries(s.subscriptions);
  }
  subscriptionFingerprint(s) {
    return JSON.stringify([...s.subscriptions.entries()]);
  }
  attachmentBytes(attachment) {
    return new TextEncoder().encode(JSON.stringify(attachment)).length;
  }
  async persistSession(session) {
    const fingerprint = this.subscriptionFingerprint(session);
    const previous = session.webSocket.deserializeAttachment() ?? this.attachmentOf(session);
    const subsChanged = previous.subscriptions ? JSON.stringify(Object.entries(previous.subscriptions)) !== fingerprint : fingerprint !== JSON.stringify([]);
    const payload = this.subscriptionPayload(session);
    const withSubs = this.attachmentOf(session, { subscriptions: payload, subsInStorage: false });
    if (this.attachmentBytes(withSubs) <= WS_ATTACHMENT_LIMIT_BYTES) {
      session.webSocket.serializeAttachment(withSubs);
      if (previous.subsInStorage)
        await this.state.storage.delete(`subs:${session.id}`);
      return;
    }
    if (subsChanged || !previous.subsInStorage) {
      await this.state.storage.put(`subs:${session.id}`, payload);
    }
    session.webSocket.serializeAttachment(this.attachmentOf(session, { subsInStorage: true }));
  }
  async loadSubscriptions(sessionId) {
    const stored = await this.state.storage.get(`subs:${sessionId}`);
    return new Map(Object.entries(stored ?? {}));
  }
  async sessionFromAttachment(ws, attachment) {
    const subscriptions = attachment.subscriptions ? new Map(Object.entries(attachment.subscriptions)) : await this.loadSubscriptions(attachment.sessionId);
    return {
      id: attachment.sessionId,
      webSocket: ws,
      subscriptions,
      eventRateLimiter: new RateLimiter(perMs(EVENT_RATE_LIMIT.perMinute), EVENT_RATE_LIMIT.burst),
      reqRateLimiter: new RateLimiter(perMs(REQ_RATE_LIMIT.perMinute), REQ_RATE_LIMIT.burst),
      bookmark: attachment.bookmark,
      host: attachment.host,
      challenge: attachment.challenge ?? (this.config.authRequired ? randomChallenge() : void 0),
      authenticatedPubkeys: new Set(attachment.authenticatedPubkeys ?? []),
      ip: attachment.ip ?? "unknown"
    };
  }
  async restoreSessions() {
    for (const ws of this.state.getWebSockets()) {
      const attachment = ws.deserializeAttachment();
      if (!attachment || this.sessions.has(attachment.sessionId))
        continue;
      this.sessions.set(attachment.sessionId, await this.sessionFromAttachment(ws, attachment));
    }
  }
  // -----------------------------------------------------------------------
  // Nostr messages
  // -----------------------------------------------------------------------
  async handleMessage(session, message) {
    const [type, ...args] = message;
    switch (type) {
      case "EVENT":
        return this.handleEvent(session, args[0]);
      case "REQ":
        return this.handleReq(session, message);
      case "CLOSE":
        return this.handleClose(session, args[0]);
      case "AUTH":
        return this.handleAuth(session, args[0]);
      default:
        session.webSocket.send(JSON.stringify(["NOTICE", `unknown message type: ${type}`]));
    }
  }
  async handleEvent(session, event) {
    const started = performance.now();
    const ok = /* @__PURE__ */ __name((id, success, message) => {
      if (!success)
        this.metrics.counters.rejected++;
      session.webSocket.send(JSON.stringify(["OK", id, success, message]));
    }, "ok");
    try {
      if (!event || typeof event !== "object")
        return ok("", false, "invalid: event object required");
      if (!event.id || !event.pubkey || !event.sig || !Number.isInteger(event.created_at) || !Number.isInteger(event.kind) || !Array.isArray(event.tags) || typeof event.content !== "string") {
        return ok(typeof event.id === "string" ? event.id : "", false, "invalid: missing required fields");
      }
      if (!isProtocolKind(event.kind))
        return ok(event.id, false, MSG_KIND_NOT_ALLOWED);
      if (!session.eventRateLimiter.removeToken())
        return ok(event.id, false, "rate-limited: too many events");
      if (!await verifyEventSignature(event))
        return ok(event.id, false, "invalid: signature verification failed");
      const nowSec = Math.floor(Date.now() / 1e3);
      const expiration = expirationOf(event.tags);
      if (expiration !== null && expiration <= nowSec)
        return ok(event.id, false, "invalid: event already expired");
      if (this.config.authRequired && event.kind !== GIFT_WRAP_KIND && !session.authenticatedPubkeys.has(event.pubkey)) {
        return ok(event.id, false, "auth-required: authenticate as the event pubkey to publish");
      }
      const admission = await this.admission.admit(event, session.ip);
      if (!admission.ok)
        return ok(event.id, false, admission.message);
      const ephemeral = isEphemeralKind(event.kind);
      let message = "";
      if (ephemeral) {
        if (!this.markEphemeralSeen(event.id))
          return ok(event.id, false, "duplicate: event already seen");
        message = "ephemeral: broadcast only";
      } else {
        await this.hydrateHotStore();
        const result = event.kind === DELETION_KIND ? this.hot.applyDeletion(event) : this.hot.saveEvent(event);
        if (!result.success)
          return ok(event.id, false, result.message);
        message = result.message;
        this.deferArchive({ op: "event", event });
      }
      if (admission.bill) {
        const thresholdReached = await this.meter.record(admission.bill);
        this.metrics.counters.billed++;
        if (thresholdReached)
          await this.flushMeter();
        else
          await this.ensureAlarm();
      } else {
        this.metrics.counters.inbound_unbilled++;
      }
      this.metrics.counters.accepted++;
      this.metrics.recordLatency(performance.now() - started);
      await this.broadcast(event);
      this.forwardToPeers(event);
      ok(event.id, true, message);
    } catch (error) {
      console.error("handleEvent failed:", error);
      ok(event?.id ?? "", false, `error: ${error?.message ?? error}`);
    }
  }
  /** Record an ephemeral id; false when it was already seen within the dedupe window. */
  markEphemeralSeen(id) {
    const now = Date.now();
    if (this.seenEphemeral.size >= 1e4) {
      for (const [seen, t] of this.seenEphemeral)
        if (now - t > EPHEMERAL_DEDUPE_MS)
          this.seenEphemeral.delete(seen);
    }
    if (this.seenEphemeral.has(id))
      return false;
    this.seenEphemeral.set(id, now);
    return true;
  }
  async handleReq(session, message) {
    const [, subId, ...filters] = message;
    const closed = /* @__PURE__ */ __name((reason) => session.webSocket.send(JSON.stringify(["CLOSED", typeof subId === "string" ? subId : "", reason])), "closed");
    if (typeof subId !== "string" || subId === "" || subId.length > 64) {
      return session.webSocket.send(JSON.stringify(["NOTICE", "invalid: subscription id must be 1-64 chars"]));
    }
    if (this.config.authRequired && session.authenticatedPubkeys.size === 0)
      return closed("auth-required: authenticate to subscribe");
    if (!session.reqRateLimiter.removeToken())
      return closed("rate-limited: too many requests");
    if (filters.length === 0)
      return closed("invalid: at least one filter required");
    for (const f of filters) {
      if (!f || typeof f !== "object" || Array.isArray(f))
        return closed("invalid: filter must be an object");
      for (const id of f.ids ?? [])
        if (!/^[a-f0-9]{64}$/.test(id))
          return closed(`invalid: event id ${id}`);
      for (const a of f.authors ?? [])
        if (!/^[a-f0-9]{64}$/.test(a))
          return closed(`invalid: author ${a}`);
      if (Array.isArray(f.kinds)) {
        const bad = f.kinds.filter((k) => typeof k !== "number" || !isProtocolKind(k));
        if (bad.length > 0)
          return closed(MSG_KIND_NOT_ALLOWED);
        if (f.kinds.includes(GIFT_WRAP_KIND) && !hasPFilter(f))
          return closed("restricted: kind 1059 subscriptions require a #p filter");
      }
      if (this.config.authRequired && (!Array.isArray(f.kinds) || f.kinds.includes(GIFT_WRAP_KIND))) {
        const ps = Array.isArray(f["#p"]) ? f["#p"] : [];
        if (ps.some((p) => !session.authenticatedPubkeys.has(p)))
          return closed("restricted: authenticate as the #p recipient to read gift wraps");
      }
      f.limit = typeof f.limit === "number" && f.limit >= 0 ? Math.min(f.limit, MAX_QUERY_LIMIT) : MAX_QUERY_LIMIT;
    }
    const before = this.subscriptionFingerprint(session);
    session.subscriptions.set(subId, filters);
    if (this.subscriptionFingerprint(session) !== before)
      await this.persistSession(session);
    try {
      await this.hydrateHotStore();
      const stored = filters.filter((f) => !Array.isArray(f.kinds) || f.kinds.some((k) => !isEphemeralKind(k)));
      const result = stored.length > 0 ? this.hot.queryEvents(stored) : { events: [], bookmark: null };
      for (const event of result.events) {
        if (this.deliverable(event, filters, session))
          session.webSocket.send(JSON.stringify(["EVENT", subId, event]));
      }
      session.webSocket.send(JSON.stringify(["EOSE", subId]));
    } catch (error) {
      console.error("REQ failed:", error);
      closed("error: could not query events");
    }
  }
  async handleClose(session, subId) {
    if (typeof subId !== "string" || !session.subscriptions.delete(subId)) {
      return session.webSocket.send(JSON.stringify(["CLOSED", typeof subId === "string" ? subId : "", "subscription not found"]));
    }
    await this.persistSession(session);
    session.webSocket.send(JSON.stringify(["CLOSED", subId, ""]));
  }
  /** NIP-42 optional read auth (ENABLE_AUTH). */
  async handleAuth(session, auth) {
    const ok = /* @__PURE__ */ __name((msg, success = false) => session.webSocket.send(JSON.stringify(["OK", auth?.id ?? "", success, msg])), "ok");
    if (!this.config.authRequired)
      return ok("AUTH not required on this relay", true);
    if (!auth || typeof auth !== "object" || !Array.isArray(auth.tags))
      return ok("invalid: auth event object required");
    if (auth.kind !== 22242)
      return ok("invalid: auth event must be kind 22242");
    if (!await verifyEventSignature(auth))
      return ok("invalid: signature verification failed");
    if (Math.abs(Math.floor(Date.now() / 1e3) - auth.created_at) > AUTH_TIMEOUT_MS / 1e3)
      return ok("invalid: auth event created_at is too far from now");
    const challenge2 = auth.tags.find((t) => t[0] === "challenge")?.[1];
    if (!session.challenge || challenge2 !== session.challenge)
      return ok("invalid: challenge mismatch");
    const relay = auth.tags.find((t) => t[0] === "relay")?.[1];
    try {
      if (!relay || new URL(relay).host.toLowerCase() !== session.host.toLowerCase())
        return ok("invalid: relay URL mismatch");
    } catch {
      return ok("invalid: malformed relay URL");
    }
    session.authenticatedPubkeys.add(auth.pubkey);
    ok("", true);
  }
  // -----------------------------------------------------------------------
  // Fan-out
  // -----------------------------------------------------------------------
  async broadcast(event) {
    for (const ws of this.state.getWebSockets()) {
      const attachment = ws.deserializeAttachment();
      if (!attachment)
        continue;
      let session = this.sessions.get(attachment.sessionId);
      if (!session) {
        session = await this.sessionFromAttachment(ws, attachment);
        this.sessions.set(session.id, session);
      }
      for (const [subId, filters] of session.subscriptions) {
        if (this.deliverable(event, filters, session)) {
          try {
            ws.send(JSON.stringify(["EVENT", subId, event]));
          } catch (error) {
            console.error("broadcast failed:", error);
          }
        }
      }
    }
  }
  /** Matches any filter; gift wraps only reach subscriptions that name their recipient in #p. */
  deliverable(event, filters, session) {
    const recipients = event.kind === GIFT_WRAP_KIND ? new Set(event.tags.filter((t) => Array.isArray(t) && t[0] === "p").map((t) => t[1])) : null;
    return filters.some((f) => {
      if (!matchesFilter(event, f))
        return false;
      if (!recipients)
        return true;
      const ps = Array.isArray(f["#p"]) ? f["#p"] : [];
      return ps.some((p) => recipients.has(p) && (!this.config.authRequired || session.authenticatedPubkeys.has(p)));
    });
  }
};
__name(_RelayDO, "RelayDO");
var RelayDO = _RelayDO;
function hasPFilter(f) {
  return Array.isArray(f["#p"]) && f["#p"].length > 0;
}
__name(hasPFilter, "hasPFilter");
function matchesFilter(event, f) {
  if (f.ids && !f.ids.some((id) => event.id.startsWith(id)))
    return false;
  if (f.authors && !f.authors.some((a) => event.pubkey.startsWith(a)))
    return false;
  if (f.kinds && !f.kinds.includes(event.kind))
    return false;
  if (typeof f.since === "number" && event.created_at < f.since)
    return false;
  if (typeof f.until === "number" && event.created_at > f.until)
    return false;
  for (const [key, values] of Object.entries(f)) {
    if (!key.startsWith("#") || key.length !== 2 || !Array.isArray(values))
      continue;
    if (!event.tags.some((t) => Array.isArray(t) && t[0] === key[1] && values.includes(t[1])))
      return false;
  }
  return true;
}
__name(matchesFilter, "matchesFilter");
function randomChallenge() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(randomChallenge, "randomChallenge");

// src/nip98.ts
var NIP98_KIND = 27235;
var NIP98_MAX_SKEW_SECONDS = 60;
function decodeBase64(value) {
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++)
      bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}
__name(decodeBase64, "decodeBase64");
function normalizeAuthUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${u.pathname === "" ? "/" : u.pathname}${u.search}`;
  } catch {
    return null;
  }
}
__name(normalizeAuthUrl, "normalizeAuthUrl");
function tagValue(tags, name) {
  if (!Array.isArray(tags))
    return null;
  for (const t of tags)
    if (Array.isArray(t) && t[0] === name && typeof t[1] === "string")
      return t[1];
  return null;
}
__name(tagValue, "tagValue");
async function verifyNip98(request, bodyBytes, nowSeconds = Math.floor(Date.now() / 1e3)) {
  const fail = /* @__PURE__ */ __name((error) => ({ ok: false, status: 401, error }), "fail");
  const match = /^Nostr\s+(\S+)\s*$/i.exec(request.headers.get("Authorization") || "");
  if (!match)
    return fail("missing NIP-98 Authorization header");
  const json = decodeBase64(match[1]);
  if (json === null)
    return fail("malformed NIP-98 Authorization header");
  let event;
  try {
    event = JSON.parse(json);
  } catch {
    return fail("NIP-98 event is not valid JSON");
  }
  if (!event || typeof event !== "object" || Array.isArray(event))
    return fail("NIP-98 event is not an object");
  if (event.kind !== NIP98_KIND)
    return fail("NIP-98 event must be kind 27235");
  if (typeof event.pubkey !== "string" || !HEX64.test(event.pubkey))
    return fail("invalid pubkey");
  if (typeof event.id !== "string" || !HEX64.test(event.id))
    return fail("invalid id");
  if (typeof event.sig !== "string" || !/^[0-9a-f]{128}$/.test(event.sig))
    return fail("invalid sig");
  if (!Number.isInteger(event.created_at))
    return fail("invalid created_at");
  if (typeof event.content !== "string")
    return fail("invalid content");
  if (!Array.isArray(event.tags) || !event.tags.every((t) => Array.isArray(t) && t.every((v) => typeof v === "string"))) {
    return fail("invalid tags");
  }
  if (await sha256Hex(new TextEncoder().encode(serializeForId(event))) !== event.id)
    return fail("NIP-98 event id does not match its contents");
  let sigOk = false;
  try {
    sigOk = schnorr.verify(hexToBytes2(event.sig), hexToBytes2(event.id), hexToBytes2(event.pubkey));
  } catch {
    sigOk = false;
  }
  if (!sigOk)
    return fail("invalid NIP-98 signature");
  if (Math.abs(nowSeconds - event.created_at) > NIP98_MAX_SKEW_SECONDS)
    return fail("NIP-98 event created_at is outside the allowed window");
  const u = tagValue(event.tags, "u");
  const want = normalizeAuthUrl(request.url);
  if (!u || !want || normalizeAuthUrl(u) !== want)
    return fail("NIP-98 u tag does not match the request URL");
  const method = tagValue(event.tags, "method");
  if (!method || method.toUpperCase() !== request.method.toUpperCase())
    return fail("NIP-98 method tag does not match the request method");
  const payload = tagValue(event.tags, "payload");
  if (!payload || payload !== await sha256Hex(bodyBytes))
    return fail("NIP-98 payload tag does not match the request body");
  return { ok: true, event };
}
__name(verifyNip98, "verifyNip98");

// src/management.ts
var NIP86_CONTENT_TYPE = "application/nostr+json+rpc";
var MAX_BODY_BYTES = 16 * 1024;
var MANAGEMENT_METHODS = [
  "supportedmethods",
  "credit_account",
  "revoke_account",
  "register_child_key",
  "unregister_child_key",
  "account_status",
  "relay_metrics",
  "leaderboard_submit",
  "leaderboard_top",
  "placement_probe",
  "placement_status"
];
var CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
function isManagementRequest(request) {
  const types = [request.headers.get("Content-Type") || "", request.headers.get("Accept") || ""];
  return types.some((h) => h.toLowerCase().split(",").some((p) => p.trim().split(";")[0] === NIP86_CONTENT_TYPE));
}
__name(isManagementRequest, "isManagementRequest");
function managementPreflight() {
  return new Response(null, { status: 204, headers: CORS });
}
__name(managementPreflight, "managementPreflight");
function rpc(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });
}
__name(rpc, "rpc");
function pubkeyParam(params, i, name) {
  const v = params[i];
  if (typeof v !== "string" || !HEX64.test(v.toLowerCase()))
    return { error: `${name} must be a 64-char lowercase hex pubkey` };
  return v.toLowerCase();
}
__name(pubkeyParam, "pubkeyParam");
var isErr = /* @__PURE__ */ __name((v) => typeof v === "object" && v !== null && "error" in v, "isErr");
async function handleManagement(request, env, deps) {
  if (request.method !== "POST")
    return rpc({ error: "method not allowed" }, 405);
  const operator = (env.OPERATOR_PUBKEY || "").trim().toLowerCase();
  if (!HEX64.test(operator))
    return rpc({ error: "management API disabled: OPERATOR_PUBKEY is not configured" }, 503);
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BODY_BYTES)
    return rpc({ error: "request body too large" }, 413);
  const nowMs = deps.now ? deps.now() : Date.now();
  const auth = await verifyNip98(request, body, Math.floor(nowMs / 1e3));
  if (!auth.ok)
    return rpc({ error: auth.error }, auth.status);
  if (auth.event.pubkey !== operator)
    return rpc({ error: "forbidden: only the operator pubkey may manage this relay" }, 403);
  let call;
  try {
    call = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return rpc({ error: "request body is not valid JSON" }, 400);
  }
  if (!call || typeof call !== "object" || typeof call.method !== "string") {
    return rpc({ error: "request body must be a JSON-RPC object with a method" }, 400);
  }
  const params = Array.isArray(call.params) ? call.params : [];
  const idPart = call.id !== void 0 ? { id: call.id } : {};
  const now = Math.floor(nowMs / 1e3);
  const db = env.RELAY_DATABASE;
  await ensureSchema(db);
  const out = await dispatch(call.method, params, db, now, deps);
  if ("error" in out)
    return rpc({ ...idPart, error: out.error }, out.status ?? 200);
  return rpc({ ...idPart, result: out.result });
}
__name(handleManagement, "handleManagement");
async function dispatch(method, params, db, now, deps) {
  switch (method) {
    case "supportedmethods":
      return { result: [...MANAGEMENT_METHODS] };
    case "credit_account": {
      const patron = pubkeyParam(params, 0, "patron_pubkey");
      if (isErr(patron))
        return patron;
      const amount = params[1];
      if (!Number.isInteger(amount) || amount <= 0)
        return { error: "amount_sats must be a positive integer" };
      const grantId = params[2];
      if (typeof grantId !== "string" || grantId.length === 0 || grantId.length > 128)
        return { error: "grant_id must be a non-empty string (max 128 chars)" };
      let expiresAt = void 0;
      if (params.length > 3 && params[3] !== void 0) {
        if (params[3] === null)
          expiresAt = null;
        else if (Number.isInteger(params[3]) && params[3] > 0)
          expiresAt = params[3];
        else
          return { error: "expires_at must be unix seconds, or null for no expiry" };
      }
      const child = await db.prepare("SELECT patron_pubkey FROM registered_keys WHERE pubkey = ?").bind(patron).first();
      if (child)
        return { error: "patron_pubkey is registered as a child key of another account" };
      const r = await creditAccount(db, patron, amount, grantId, expiresAt, now);
      if (!r.ok)
        return { error: r.error };
      return { result: { duplicate: r.duplicate, account: r.account } };
    }
    case "revoke_account": {
      const patron = pubkeyParam(params, 0, "patron_pubkey");
      if (isErr(patron))
        return patron;
      return { result: { revoked: await revokeAccount(db, patron, now) } };
    }
    case "register_child_key": {
      const child = pubkeyParam(params, 0, "child_pubkey");
      if (isErr(child))
        return child;
      const patron = pubkeyParam(params, 1, "patron_pubkey");
      if (isErr(patron))
        return patron;
      const r = await registerChildKey(db, child, patron, now);
      return r.ok ? { result: { registered: true, child_pubkey: child, patron_pubkey: patron } } : { error: r.error };
    }
    case "unregister_child_key": {
      const child = pubkeyParam(params, 0, "child_pubkey");
      if (isErr(child))
        return child;
      return { result: { unregistered: await unregisterChildKey(db, child) } };
    }
    case "account_status": {
      const key = pubkeyParam(params, 0, "pubkey");
      if (isErr(key))
        return key;
      const resolved = (await resolveKeys(db, [key])).get(key);
      if (!resolved)
        return { result: { found: false, pubkey: key } };
      const account = await getAccount(db, resolved.patron);
      const metrics = await deps.relayMetrics().catch(() => ({}));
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
          updated_at: account.updated_at
        }
      };
    }
    case "relay_metrics": {
      const m = await deps.relayMetrics();
      const { pending_usage, ...rest } = m;
      const totals = await db.prepare(
        "SELECT COUNT(*) AS accounts, COALESCE(SUM(events_billed), 0) AS events_billed, COALESCE(SUM(balance_msats), 0) AS balance_msats FROM relay_accounts"
      ).first();
      const stored = await db.prepare("SELECT COUNT(*) AS n FROM events").first();
      return {
        result: {
          ...rest,
          pending_unflushed_events: Object.values(pending_usage ?? {}).reduce((a, b) => a + b, 0),
          accounts: totals?.accounts ?? 0,
          events_billed_flushed: totals?.events_billed ?? 0,
          outstanding_balance_msats: totals?.balance_msats ?? 0,
          stored_events: m.hot_events ?? stored?.n ?? 0
        }
      };
    }
    case "leaderboard_submit": {
      const submitter = pubkeyParam(params, 0, "submitter_pubkey");
      if (isErr(submitter))
        return submitter;
      const r = await submitResults(db, submitter, params[1], now);
      return r.ok ? { result: { board: r.board, ranked: r.ranked } } : { error: r.error };
    }
    case "placement_probe":
      if (!deps.placementProbe)
        return { error: "placement probe unavailable", status: 503 };
      return { result: await deps.placementProbe() };
    case "placement_status":
      if (!deps.placementStatus)
        return { error: "placement status unavailable", status: 503 };
      return { result: await deps.placementStatus() };
    case "leaderboard_top":
      return { result: { board: await topLeaderboard(db, now) } };
    default:
      return { error: `unsupported method: ${method}` };
  }
}
__name(dispatch, "dispatch");

// src/relay-worker.ts
var NIP11_CACHE_CONTROL = "public, max-age=300, s-maxage=300";
function eachRegionCall(env, path) {
  return eachRegion(async (region) => {
    const res = await regionFetch(env, region, `https://relay-do${path}`);
    if (!res.ok)
      throw new Error(`${region} ${path} answered ${res.status}`);
    return await res.json();
  });
}
__name(eachRegionCall, "eachRegionCall");
async function relayMetrics(env) {
  const regions = aggregateRegions(await eachRegionCall(env, INTERNAL_METRICS_PATH));
  let placement;
  try {
    placement = await checkPlacement(env);
  } catch (error) {
    placement = { error: String(error?.message ?? error) };
  }
  return { ...regions, placement };
}
__name(relayMetrics, "relayMetrics");
function logFailures(what, results) {
  for (const [region, r] of results)
    if (r.status === "rejected")
      console.error(`${what} failed in ${region}:`, r.reason);
}
__name(logFailures, "logFailures");
function relayInfo(env) {
  const cfg = resolveConfig(env);
  return {
    name: "PerformantRelay",
    description: `Managed, zero-spam Nostr protocol bus for machine-to-machine protocols (NIP-47 NWC, NIP-46 remote signing, NIP-59 gift wraps / Secure Courier, NIP-90 DVMs). Writes require a funded pubkey or a registered child key; counterparty replies to funded recipients are accepted unbilled. Purchase relay usage (a 100-sat trial tranche is enough to start) at ${CONSOLE_URL}.`,
    contact: "lonnie-patron@tollbooth-dpyc.org",
    supported_nips: [1, 9, 11, 40, ...cfg.authRequired ? [42] : [], 59, 86],
    software: "https://github.com/lonniev/performant-relay",
    version: RELAY_VERSION,
    limitation: {
      auth_required: cfg.authRequired,
      payment_required: true,
      restricted_writes: true,
      max_limit: 500
    }
  };
}
__name(relayInfo, "relayInfo");
var LANDING = `PerformantRelay \u2014 wss://${RELAY_HOST}

A Nostr protocol bus for machine-to-machine protocols. Not a social relay.
Join or top up: ${CONSOLE_URL}
`;
function nip11CacheKey(request) {
  const url = new URL(request.url);
  return new Request(`${url.origin}/`, { method: "GET", headers: { Accept: "application/nostr+json" } });
}
__name(nip11CacheKey, "nip11CacheKey");
function nip11Headers() {
  return {
    "Content-Type": "application/nostr+json",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": NIP11_CACHE_CONTROL,
    Vary: "Accept"
  };
}
__name(nip11Headers, "nip11Headers");
async function serveNip11(request, env, ctx) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = nip11CacheKey(request);
  if (cache) {
    const hit = await cache.match(key);
    if (hit)
      return hit;
  }
  const response = new Response(JSON.stringify(relayInfo(env)), { headers: nip11Headers() });
  if (cache) {
    const put = cache.put(key, response.clone());
    if (ctx)
      ctx.waitUntil(put);
    else
      await put;
  }
  return response;
}
__name(serveNip11, "serveNip11");
var relay_worker_default = {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (url.pathname !== "/")
        return new Response("Not found", { status: 404 });
      if (request.method === "OPTIONS" && request.headers.has("Access-Control-Request-Method"))
        return managementPreflight();
      if (request.method === "POST" && isManagementRequest(request)) {
        return await handleManagement(request, env, {
          relayMetrics: () => relayMetrics(env),
          placementProbe: () => runProbe(env),
          placementStatus: () => checkPlacement(env)
        });
      }
      if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        return await regionFetch(env, regionFor(request.cf), request);
      }
      if (request.method !== "GET")
        return new Response("Method not allowed", { status: 405 });
      if ((request.headers.get("Accept") || "").includes("application/nostr+json")) {
        return await serveNip11(request, env, ctx);
      }
      return new Response(LANDING, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    } catch (error) {
      console.error("fetch failed:", error);
      return new Response("Internal Server Error", { status: 500 });
    }
  },
  /** Daily retention in every region: NIP-40 expirations, then per-kind age limits, then the leaderboard. Also flushes pending usage. */
  async scheduled(_event, env) {
    await ensureSchema(env.RELAY_DATABASE);
    logFailures("pre-prune flush", await eachRegionCall(env, INTERNAL_FLUSH_PATH));
    logFailures("hot-store prune", await eachRegionCall(env, INTERNAL_PRUNE_PATH));
    const result = await pruneEvents(env.RELAY_DATABASE, resolveConfig(env).retentionSeconds);
    console.log(`retention prune: ${result.expired} expired (NIP-40), ${result.byAge} past retention`);
    try {
      await pruneLeaderboard(env.RELAY_DATABASE, Math.floor(Date.now() / 1e3));
    } catch (error) {
      console.error("leaderboard prune failed:", error);
    }
    try {
      const placement = await checkPlacement(env);
      console.log(`eastern placement: ${placement.live} in ${placement.colo ?? "unknown"}, pinned=${placement.pinned}, drift=${placement.drift}`);
    } catch (error) {
      console.error("eastern placement check failed:", error);
    }
  }
};
export {
  RelayDO,
  relay_worker_default as default
};
/*! Bundled license information:

@noble/hashes/esm/utils.js:
  (*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/esm/utils.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/esm/abstract/modular.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/esm/abstract/curve.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/esm/abstract/weierstrass.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/esm/_shortw_utils.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)

@noble/curves/esm/secp256k1.js:
  (*! noble-curves - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/
