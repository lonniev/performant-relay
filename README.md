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

- One Cloudflare Worker routes each WebSocket to the nearest of four **regional** hibernatable
  Durable Objects, all of class `RelayDO`: `relay-enam`, `relay-wnam`, `relay-weur`, `relay-apac`,
  each created with its own `locationHint`. Idle sockets cost no duration. See [Regions](#regions).
- Each `RelayDO`'s SQLite is the hot event store for `EVENT` writes and `REQ` reads. D1 remains the
  archive for stored events plus `relay_accounts`, `registered_keys`, and `credit_grants`
  (`migrations/0001_performant_relay.sql`). After a cold start the DO hydrates non-expired D1
  events once; later `REQ`s stay local. D1 mirroring, kind-5 deletes, and retention pruning
  run asynchronously so they do not sit on the publish or subscribe path.
- The region that accepts an event admits, bills, stores and archives it to D1; the other regions
  only receive it, store it in their hot store (stored kinds) and deliver it to their subscribers.
- No MCP call is on the hot path. The control plane changes accounts only through the management API.

## Regions

A WebSocket is terminated by a Durable Object, so latency is set by the trip from the client's
Cloudflare edge to that object. One global object put far-away clients a long round trip from it.
The Worker now picks a region from `request.cf`: first the colo that received the request, when it
is a Northeast, East Coast or eastern-Canada edge (`EASTERN_EDGE_COLOS`), which goes east; otherwise
the continent, then longitude, using the one routing table `REGION_ROUTES` in `src/config.ts`:

| Clients | Region | Object |
| --- | --- | --- |
| North America east of 100°W, South America | `enam` | `relay-enam` |
| North America from 100°W west | `wnam` | `relay-wnam` |
| Europe, Africa, Asia west of 60°E | `weur` | `relay-weur` |
| Rest of Asia, Oceania | `apac` | `relay-apac` |
| Anything else | `enam` | `relay-enam` |

Cloudflare offers only region hints, not cities, and a hint applies only when an object is first
created; that is why every regional object has a new name.

### Eastern object pinned to Newark (probe and pin)

`relay-enam` was placed in Chicago (ORD) despite its `enam` hint. Northeast users want it in Newark
(EWR), the nearest colo that hosts Durable Objects. Since placement cannot be chosen, the eastern
object is picked by verification (`src/placement.ts`):

1. `placement_probe` (operator NIP-86 method) creates the next candidate `relay-enam-<n>` with the
   `enam` hint. The candidate fetches `https://www.cloudflare.com/cdn-cgi/trace`, parses `colo=`,
   and stores it in its own storage.
2. If the colo is `EWR`, the candidate is adopted: the current eastern object flushes its usage,
   D1 archive and peer outbox, the candidate re-imports D1, and the D1 registry `relay_placement`
   records the candidate as `live`. Every eastern lookup (client upgrades, peer forwards, cron,
   metrics) reads that name.
3. Otherwise the candidate is rejected and retired (sockets closed, alarm stopped, storage
   deleted), and the next version is tried, up to 6 per run. Version numbers are never reused.
   If no candidate reports EWR, the current eastern object stays live and the run reports
   `exhausted`; running the probe again continues with fresh versions.
4. The replaced object becomes `draining`: it refuses new sockets and messages, keeps flushing its
   outboxes, and once nothing is pending closes its sockets with 1012 so clients reconnect to the
   adopted object. Only then is it `retired`; its storage is kept. The live eastern object
   re-imports D1 after that, so events archived late are not missed.
5. `placement_status`, `relay_metrics` (field `placement`) and the daily cron re-probe the live
   eastern object and set `placement.drift` when an adopted object no longer reports EWR. After
   drift, `placement_probe` runs again and adopts a fresh EWR candidate.

Until a candidate is adopted, `relay-enam` serves the east exactly as before.

**Fan-out.** After the local broadcast, the accepting object forwards the event to the three peers
(`POST /internal/peer-events` on each peer's stub, stamped with the `X-Relay-Region` header). That
path exists only inside the Durable Object; the Worker's public routes reach an object only for a
WebSocket upgrade on `/`, and the Worker overwrites any client-sent `X-Relay-Region`. A peer
does not re-admit, re-bill, re-archive or re-forward (the mesh is one hop, so nothing loops), and
skips an event it already holds, so a retried batch is not delivered twice. The OK never waits for
peers. Stored kinds wait in the `peer_outbox` table (one row per event, listing the peers that
still need it) until every peer has taken them, retried by the next flush or the alarm. Ephemeral
kinds are never written anywhere: they are retried in memory for 30 seconds, then dropped.

**Why not answer at the edge.** The socket belongs to the Durable Object that accepted it; the
edge Worker cannot write to it, and having the Worker own sockets would give up hibernation (every
idle connection would bill duration). A nearby regional object gives the same latency win.

**Per-region state.** Metering deltas buffer per object and flush as additive `UPDATE`s, so N
objects never double-bill. Each object has its own account cache, and its cache refills read the
nearest D1 read replica (the re-read before refusing an event reads the primary). The per-IP and
per-recipient limits on unbilled inbound traffic count per region, so one recipient can receive up
to four times `INBOUND_RECIPIENT_LIMIT_PER_MIN` if senders spread across all regions; per-socket
token buckets are unchanged.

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
| `account_status` | `[pubkey]` (patron or child key), including pending unflushed usage summed across regions |
| `relay_metrics` | p50/p95 accept latency, uptime, active sockets, event counters, account totals, merged across regions, plus a per-region `regions` breakdown (an unreachable region shows its error) |

## Reads

Gift-wrap subscriptions and deliveries require a `#p` filter naming the recipient. Optional NIP-42
read auth is off by default (`ENABLE_AUTH`). Stored events are read from the regional `RelayDO`'s SQLite; NIP-11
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

- `src/config.ts`: regional objects and routing table, kind allowlist, messages, limits, runtime config
- `src/regions.ts`: region choice from `request.cf`, regional stubs, all-region calls
- `src/types.ts`: protocol types and the fixed `RateLimiter`
- `src/admission.ts`, `src/accounts.ts`, `src/metering.ts`: admission, accounts, batched metering
- `src/store.ts`: D1 schema, event archive, queries, deletion, pruning
- `src/hot-store.ts`: `RelayDO` SQLite hot store, hydration snapshot, archive and peer outboxes
- `src/peers.ts`: cross-region fan-out to peer objects
- `src/metrics.ts`: latency and counters, merged across regions
- `src/durable-object.ts`: `RelayDO`
- `src/management.ts`, `src/nip98.ts`: operator management API
- `src/relay-worker.ts`: regional WebSocket routing, NIP-11, daily cron across regions
