# Vexora

Vexora is a Discord community bot and web dashboard built on Cloudflare Workers and D1.

## Stack

- TypeScript + Cloudflare Workers (API and Discord interactions)
- Cloudflare D1 (SQLite persistence)
- Static responsive dashboard
- Discord OAuth2 for dashboard login

## Local setup

1. Install Node.js 20+.
2. Clone this repository and run `npm install`.
3. Create the database: `npx wrangler d1 create vexora-db`.
4. Put the returned database ID in `wrangler.toml` (replace `REPLACE_WITH_D1_DATABASE_ID`).
5. Apply the schema: `npm run db:local`.
6. Start the Worker: `npm run dev`.

## Cloudflare setup

Authenticate Wrangler with your Cloudflare account using `npx wrangler login`, then verify with `npx wrangler whoami`.

Create a D1 database named `vexora-db` and set its ID in `wrangler.toml`. Apply the production schema with `npm run db:remote`.

Set Worker secrets (never commit these values):

```sh
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
```

Set `APP_BASE_URL` and `DISCORD_REDIRECT_URI` in `wrangler.toml` to the actual deployed domain. Register this exact OAuth2 redirect URL in the Discord Developer Portal:

`https://YOUR_DOMAIN/auth/callback`

Deploy with `npm run deploy`. The Worker health endpoint is `/api/health`.

## Discord Developer Portal

- OAuth2 redirect URL: `https://YOUR_DOMAIN/auth/callback`
- OAuth scopes used by dashboard login: `identify`, `guilds`
- Interactions endpoint: `https://YOUR_DOMAIN/discord/interactions`
- Add the bot to a test server with the permissions needed for features as they are implemented.

## Implemented

- Responsive Vexora landing page.
- Authenticated dashboard route at `/dashboard/`.
- Discord OAuth authorization-code exchange.
- OAuth state validation with secure HttpOnly cookie.
- Persistent server-side sessions stored in D1; only a SHA-256 session-token hash is stored as the session key.
- `GET /api/me` for the signed-in Discord profile.
- `GET /api/guilds` filtered to servers the user owns or can Manage Server / Administrator.
- `POST /auth/logout` to revoke the stored session.
- Discord Ed25519 interaction signature verification and PING handshake.
- Initial `/ping` and `/rank` interactions.
- D1 tables for users, sessions, server settings, XP, rewards and audit events.
- GitHub Actions type-check workflow.

## Still to build

- Refresh-token rotation and session renewal.
- Select a server and load its settings.
- Bot Gateway/message event processing and XP awarding (Discloud service).
- Level-up announcements and role rewards.
- Role management, moderation/configuration tools and audit UI.
- Slash-command registration and end-to-end tests.
- Production security review and deployment verification.

The dashboard currently lists manageable servers; server configuration pages are not implemented yet. Do not expose any bot token or OAuth client secret in frontend code.
