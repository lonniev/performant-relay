# Deploy notes (not deployed yet)

Nothing here has been deployed. Before the first deploy, and only with Lonnie's OK:

1. `npx wrangler d1 create performant-relay`, then put the database id in `wrangler.toml`.
2. `npx wrangler d1 migrations apply performant-relay --remote` (the Worker creates the schema only if a D1 statement reports a missing table).
3. The data plane addresses Durable Object `relay-enam-v2` with `locationHint: "enam"`.
4. Set `OPERATOR_PUBKEY` in `wrangler.toml` `[vars]` to the hex operator pubkey. It is a public key, not a secret.
5. `npx wrangler deploy` attaches the custom domain `performant.tollbooth-dpyc.org`. `workers_dev = false`.

The apex `tollbooth-dpyc.org` and its NIP-05 document stay with `tollbooth-relay`.
