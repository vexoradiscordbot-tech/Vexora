# Vexora

Vexora is a Discord community platform with a web dashboard and Worker-based API.

## Stack

- TypeScript
- Cloudflare Workers
- Cloudflare D1 (SQLite)
- Static responsive dashboard
- Discord Interactions endpoint and OAuth entry route

## Local setup

1. Install Node.js 20+.
2. Install dependencies: `npm install`.
3. Create a D1 database: `npx wrangler d1 create vexora-db`.
4. Copy the returned database ID into `wrangler.toml`.
5. Apply the schema locally: `npm run db:local`.
6. Start the Worker: `npm run dev`.

## Required Worker secrets

Set these with `npx wrangler secret put SECRET_NAME`:

- `DISCORD_PUBLIC_KEY` — Discord application public key.
- `DISCORD_CLIENT_ID` — Discord application client ID.
- `DISCORD_CLIENT_SECRET` — Discord OAuth client secret.
- `SESSION_SECRET` — long random secret for signed sessions (session implementation is pending).
- `DISCORD_BOT_TOKEN` — bot token for future Discord REST operations.

Configure `DISCORD_REDIRECT_URI` and `APP_BASE_URL` in `wrangler.toml` to match the deployed domain. Set the Discord Developer Portal interaction endpoint to `https://YOUR_DOMAIN/discord/interactions`.

## Current foundation

- Responsive Vexora landing page.
- Worker API health endpoint at `/api/health`.
- Ed25519 signature verification for Discord interactions.
- Discord PING handshake and initial `/ping` and `/rank` interaction handlers.
- Initial D1 schema for users, server settings, member XP, rewards and audit events.
- Discord OAuth authorization redirect with state-cookie validation.

## Not implemented yet

OAuth code exchange, persistent login sessions, guild permission filtering, dashboard server selection, bot event processing/XP awarding, role reward execution, command registration, and production deployment configuration still need implementation and testing. Do not treat the current OAuth callback as a completed login flow.

## Deploy

After configuring the D1 database and secrets:

```sh
npm run db:remote
npm run deploy
```

Before public launch, configure a real domain, restrict CORS to that domain, implement OAuth/session handling, and test Discord interactions end to end.
