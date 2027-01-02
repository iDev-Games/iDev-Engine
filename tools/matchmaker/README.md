# Matchmaker: free introductions for direct connections

A Cloudflare Worker with one Durable Object per room. Players meet here by room name, swap one short message each way, then connect to each other. No game data passes through it.

    cd tools/matchmaker
    npx wrangler login
    npx wrangler deploy        (needs Node 22 or newer)

Use the address it prints, with `wss://` instead of `https://`: `connect({ app, room, host, matchmaker: 'wss://idev-matchmaker.YOURNAME.workers.dev' })`.

**Just for your own games:** set `ALLOWED_ORIGINS` in `wrangler.toml` to your sites, for example `"https://example.com,https://games.example.com"`, and deploy again.

The free allowance is per Cloudflare ACCOUNT, shared with your other Workers.

Limits (in `worker.js`): 32 in a room, 8,000 characters a message, 60 messages a minute per player. On Cloudflare's free plan, requests past the daily allowance fail rather than being billed; check the current limits before relying on it. It does not include a TURN server.
