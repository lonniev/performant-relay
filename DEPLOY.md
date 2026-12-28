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

## Speedometer races run in the MCP

Deploy the relay **before** the MCP's `performantrelay_run_race`, with Lonnie's OK:

1. Merge the PR after CI is green.
2. From a clean checkout of `main`: `npm ci && npm run check:bundle && npx wrangler deploy --message "performant-relay MCP races (main <sha>)"`.
3. Deploy the MCP and its console. Then `npx wrangler d1 migrations apply performant-relay --remote`
   clears the old leaderboard, so no browser submission from the old console lands after the clear.
4. Rollback: `npx wrangler rollback`. The old code bills operator race pings again, which an MCP race
   then reports as not delivered; the cleared rows do not come back.

## Most recent Speedometer race

Deploy the relay **before** the MCP console that shows the most recent race, with Lonnie's OK:

1. Merge the PR after CI is green.
2. From a clean checkout of `main`: `npm ci && npm run check:bundle && npx wrangler d1 migrations apply performant-relay --remote`
   adds the one-row `race_latest` table (0004). The Worker also creates it on its first management call if it is missing.
3. `npx wrangler deploy --message "performant-relay latest race (main <sha>)"`, then deploy the MCP and its console.
4. Rollback: `npx wrangler rollback`. The old code ignores `race_latest`; the table can stay.
