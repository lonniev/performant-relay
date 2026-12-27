# PerformantRelay — `wss://performant.tollbooth-dpyc.org`

Managed, zero-spam Nostr **protocol bus** for machine-to-machine protocols: NIP-47 Nostr Wallet
Connect, NIP-46 remote signers, NIP-59 gift wraps / Secure Courier, and NIP-90 DVMs. It is not a
social relay. This is the data plane; the control and billing plane is the PerformantRelay MCP and
console at `performantrelay.tollbooth-dpyc.com`, where patrons fund their key with the
`purchase_relay_usage` tool (a 100-sat trial tranche is enough to try it). There is no
unauthenticated pre-purchase probe.

Evolved from [lonniev/tollbooth-relay](https://github.com/lonniev/tollbooth-relay) (a fork of
Nosflare, MIT). Unlike that relay, this Worker has no apex `tollbooth-dpyc.org` or NIP-05 duties.

## Architecture

- One Cloudflare Worker routes every WebSocket to a **single** hibernatable Durable Object,
  `RelayDO` (`relay-enam-v2`, `locationHint: "enam"`). Idle sockets cost no duration.
- `RelayDO` SQLite is the hot event store for `EVENT` writes and `REQ` reads. D1 remains the
  archive for stored events plus `relay_accounts`, `registered_keys`, and `credit_grants`
  (`migrations/0001_performant_relay.sql`). After a cold start the DO hydrates non-expired D1
  events once; later `REQ`s stay local. D1 mirroring, kind-5 deletes, and retention pruning
  run asynchronously so they do not sit on the publish or subscribe path.
- No MCP call is on the hot path. The control plane changes accounts only through the management API.

## Protocol kinds

Only these kinds are accepted (`PROTOCOL_KINDS` in `src/config.ts`): `5`, `1059`, `13194`,
`23194`, `23195`, `24133`, `5000–5999`, `6000–6999`, `7000`. Any other kind gets
`OK false "blocked: kind not allowed on performant protocol relay"`.

Ephemeral kinds (`20000–29999`: `23194`, `23195`, `24133`) are fanned out live and never written to
the hot store or D1. `13194` is replaceable: only the newest per pubkey is kept.

## Admission and billing

| Author | Result |
| --- | --- |
| Funded patron key, or a registered child key of a funded patron | Accepted and billed to the patron, if the account is not revoked or expired and has credit. Exhausted or expired: `blocked: credits exhausted — top up at performantrelay.tollbooth-dpyc.com`. Revoked: `blocked: account revoked`. |
| Anyone else, sending `1059`, `23195`, `24133`, `6000–6999` or `7000` with a `p` tag naming an active patron or child key | Accepted **without billing** the recipient, limited per client IP and per recipient. |
| Anything else | `blocked: pubkey not funded — purchase relay usage at performantrelay.tollbooth-dpyc.com` |

NIP-59 gift wraps are signed by throwaway keys, so checking only `event.pubkey` would break Secure
Courier. Admitting them by `p` tag fixes that. Not billing the recipient means a stranger cannot
drain a patron's cap by flooding its public key.

Default price: 10 msat per billed event (10 sats per 1,000 events), set by `MSATS_PER_EVENT`.

Usage is counted in DO memory and mirrored to DO storage, so hibernation loses nothing. It is
flushed to D1 by the DO alarm every 60 s (`METERING_FLUSH_INTERVAL_MS`) or once 500 billed events
are pending (`METERING_FLUSH_THRESHOLD`). There is no D1 balance write per event. Admission
subtracts pending usage, so a balance cannot be overspent between flushes.

## Retention

A daily cron (00:00 UTC) deletes events whose NIP-40 `expiration` has passed, then deletes by age:
`1059` after 7 days, `5000–7000` after 1 day, `13194` after 30 days, `5` after 7 days. Each limit
is configurable with `RETENTION_*_DAYS`. Events that are already expired under NIP-40 are rejected on write.

## Management API (NIP-86 over NIP-98)

`POST /` with `Content-Type: application/nostr+json+rpc` and `Authorization: Nostr <base64 kind 27235>`
signed by `OPERATOR_PUBKEY`. No new shared secret is needed.

| Method | Params |
| --- | --- |
| `supportedmethods` | |
| `credit_account` | `[patron_pubkey, amount_sats, grant_id, expires_at?]`, idempotent by `grant_id`; a new credit reactivates a revoked account |
| `revoke_account` | `[patron_pubkey]` |
| `register_child_key` | `[child_pubkey, patron_pubkey]` |
| `unregister_child_key` | `[child_pubkey]` |
| `account_status` | `[pubkey]` (patron or child key), including pending unflushed usage |
| `relay_metrics` | p50/p95 accept latency, uptime, active sockets, event counters, account totals |

## Reads

Gift-wrap subscriptions and deliveries require a `#p` filter naming the recipient. Optional NIP-42
read auth is off by default (`ENABLE_AUTH`). Stored events are read from `RelayDO` SQLite; NIP-11
HTTP responses are edge-cached for 300 seconds.

## Development

```bash
npm ci
npm run typecheck
npm test
npm run build        # writes worker.js, which is committed
npm run deploy:dry-run
```

## Source layout

- `src/config.ts`: kind allowlist, messages, limits, runtime config
- `src/types.ts`: protocol types and the fixed `RateLimiter`
- `src/admission.ts`, `src/accounts.ts`, `src/metering.ts`: admission, accounts, batched metering
- `src/store.ts`: D1 schema, event archive, queries, deletion, pruning
- `src/hot-store.ts`: `RelayDO` SQLite hot store, hydration snapshot, archive outbox
- `src/durable-object.ts`: `RelayDO`
- `src/management.ts`, `src/nip98.ts`: operator management API
- `src/relay-worker.ts`: HTTP routing, NIP-11, daily cron
