# Deploy notes

Every deploy needs Lonnie's OK.

## Initial setup

1. `npx wrangler d1 create performant-relay`, then put the database id in `wrangler.toml`.
2. `npx wrangler d1 migrations apply performant-relay --remote` (the Worker creates the schema only if a D1 statement reports a missing table).
3. Set `OPERATOR_PUBKEY` in `wrangler.toml` `[vars]` to the hex operator pubkey. It is a public key, not a secret.
4. `npx wrangler deploy` attaches the custom domain `performant.tollbooth-dpyc.org`. `workers_dev = false`.

The apex `tollbooth-dpyc.org` and its NIP-05 document stay with `tollbooth-relay`.

## Regional Durable Objects

The data plane addresses four `RelayDO` objects, `relay-enam`, `relay-wnam`, `relay-weur` and
`relay-apac`, each with the matching `locationHint` (`RELAY_REGIONS` in `src/config.ts`).

- **No migration.** They are new instances of the existing `RelayDO` class (migration tag `v1`),
  so `wrangler.toml` keeps its migrations unchanged. Each object is created on first use and
  hydrates the non-expired D1 events once.
- **The retired singleton `relay-enam-v2`.** Nothing routes to it after the deploy. Its hibernated
  sockets can survive the code update, so on its next alarm (at most `METERING_FLUSH_INTERVAL_MS`,
  60 s, while it has sockets or pending usage) it flushes pending usage and the D1 archive, then
  closes its sockets with code 1012; clients reconnect through the Worker to their regional object.
  Its alarm stops once nothing is pending. Its storage stays as it is; deleting it is a separate
  decision.
- **D1** stays the single store, primary ENAM with read replication `auto`.

Deploy, with Lonnie's OK:

1. Merge the PR after CI is green.
2. From a clean checkout of `main`: `npm ci && npm run check:bundle && npx wrangler deploy --message "performant-relay regional DOs (main <sha>)"`.
3. Within two minutes, call `relay_metrics` (console SLA page or the MCP `get_relay_metrics`) and
   confirm all four regions answer, then publish from the console Speedometer and see the event
   delivered.
4. Bench from the box: `node /workspace/perfrelay-latency/bench.mjs wss://performant.tollbooth-dpyc.org/ reject 20 regional-after`,
   and run the Speedometer from the phone (5 and 20 pings) against futarchyhub.
5. Rollback: `npx wrangler rollback` to the previous version. New connections then go to
   `relay-enam-v2` again, but hibernated sockets on the regional objects can stay attached under the
   old code, cut off from it, until their clients reconnect. Prefer fixing forward.

## Pin the eastern object to Newark (EWR)

Deploying this code changes nothing about placement by itself: `relay-enam` stays the live eastern
object until `placement_probe` adopts a candidate that reports EWR. Apply
`migrations/0003_relay_placement.sql` or let the runtime schema create `relay_placement`.

With Lonnie's OK:

1. Merge the PR after CI is green, then from a clean checkout of `main`:
   `npm ci && npm run check:bundle && npx wrangler deploy --message "performant-relay pin eastern to EWR (main <sha>)"`.
2. Check the starting point with the operator-signed NIP-86 call `placement_status` (same signing as
   `relay_metrics`). Expect `live: "relay-enam"`, `pinned: false`, and the colo `relay-enam` runs in.
3. Call `placement_probe`. Read `attempts`: each candidate and the colo it reported.
   - `adopted`: a candidate reported EWR and is now live. Go to step 4.
   - `exhausted`: 6 candidates missed EWR. Call `placement_probe` again for 6 fresh versions, or stop
     and report the colos seen.
4. Call `placement_status` and `relay_metrics`. Expect `placement.live` = the adopted name,
   `pinned: true`, `colo: "EWR"`, `drift: false`. If `relay-enam` shows `draining`, it still has
   queued work; it finishes on its alarm, and the next status check or daily cron retires it.
5. Cross-check the placement in Cloudflare analytics (Durable Objects, object name = adopted name).
6. Connect from a Northeast edge (for example Vermont or Boston, VPN off) and run the Speedometer
   against futarchyhub.

Rollback: `npx wrangler rollback` to the previous version. The previous code always addresses
`relay-enam` for the east and ignores the registry, so traffic returns there. Events archived by the
adopted object are in D1, and `relay-enam` re-imports D1 only on a cold start; if it is still warm it
may miss events accepted by the adopted object until it restarts. Stored events accepted by the
adopted object and not yet forwarded to peers stay in its outbox until the new code runs again.
Prefer fixing forward.
