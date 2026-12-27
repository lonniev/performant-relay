# Changelog

## 0.1.0 — unreleased

- Official Speedometer races: the leaderboard now takes only races the MCP runs itself. `leaderboard_record [submitter_pubkey, vantage, results]` replaces `leaderboard_submit` and stores where the race ran from (`vantage`, e.g. "AWS us-east-1 (Virginia)") with each row; `leaderboard_top` returns it and shows only official rows. The 30-day best-5 rule, the p50 recomputed from every ping, the 100%-delivered rule and the 12-an-hour limit per npub are unchanged; the 5 ms floor meant for browsers is gone, since a nearby vantage point can measure less. Pre-official browser rows are never shown or ranked, an official result for the same relay replaces one, and the 30-day prune removes the rest. Kind 24133 race pings signed by `OPERATOR_PUBKEY` are admitted unbilled, so an official race needs no funded account. Adds `migrations/0003_official_race_vantage.sql` (apply before deploying).
- Regional Durable Objects: the Worker routes each WebSocket by `request.cf` (continent, then longitude) to the nearest of `relay-enam`, `relay-wnam`, `relay-weur` and `relay-apac`, each a fresh `RelayDO` with its own `locationHint`, from one routing table in `config.ts`. The accepting region admits, bills, stores and archives an event, broadcasts it locally, then forwards it to the peers over an internal-only DO path; peers store (stored kinds) and deliver it without re-admitting, re-billing, re-archiving or re-forwarding, and skip duplicates. Stored kinds wait in a SQLite `peer_outbox` until every peer takes them; ephemeral kinds are retried in memory for 30 s and never stored. Cron flush and prune and `relay_metrics` cover every region (metrics add a per-region breakdown). Admission cache refills read the nearest D1 replica. The retired `relay-enam-v2` flushes on its next alarm and closes its sockets (1012) so clients reconnect regionally. No new migration.
- Speedometer leaderboard: `leaderboard_submit` and `leaderboard_top` management methods keep only the best browser-measured round-trip p50 per relay, top 5, from the last 30 days. Each submission is pruned on write and again by the daily cron; p50 is recomputed from the raw per-ping round trips, only 100%-delivered results with 5, 10 or 20 pings between 5 ms and 5 s are accepted, and each npub may submit 12 races per hour. Adds `migrations/0002_race_leaderboard.sql` (also created at runtime by `ensureSchema`).
- Cut EVENT/REQ latency by serving reads and writes from `RelayDO` SQLite, fanning out immediately, and archiving to D1 with `waitUntil`. Cold start hydrates non-expired D1 events once; retention still prunes the hot store.
- Keep live subscriptions in memory and in the WebSocket attachment when they fit, writing `subs:<session>` only when the set spills past the attachment limit.
- Cache unfunded pubkey misses across the 15 s admission TTL, including through metering-flush invalidation, and skip hot-path `ensureSchema` unless D1 reports a missing table.
- Edge-cache NIP-11 responses for 300 s.
- Recreate the relay Durable Object as `relay-enam-v2` with `locationHint: "enam"` so it sits next to the ENAM D1 database.
- Phase 1 of PerformantRelay, evolved from tollbooth-relay at ad7d77f.
- Single hibernatable `RelayDO`; custom domain `performant.tollbooth-dpyc.org`; `workers_dev = false`; no apex or NIP-05 serving.
- Explicit protocol-kind allowlist.
- Fixed `RateLimiter.refill()`, which dropped fractional refill progress and starved steady senders.
- Funded-author billing, unbilled p-tag admission for gift wraps and counterparty replies, per-IP and per-recipient limits, batched metering.
- Age-based retention pruning that also honors NIP-40 expiration.
- Relay notices point unfunded keys to `purchase_relay_usage` on the console; there is no unauthenticated pre-purchase probe.
- Operator NIP-86/NIP-98 management API: `credit_account`, `revoke_account`, `register_child_key`, `unregister_child_key`, `account_status`, `relay_metrics`.
