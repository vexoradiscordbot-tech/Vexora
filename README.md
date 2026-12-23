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

`DISCORD_APPLICATION_ID` and `DISCORD_CLIENT_ID` are public application IDs and are configured in `wrangler.toml`. Set Worker secrets (never commit these values). Use the same strong random `BOT_API_SECRET` in the Worker and Discloud bot environment:

```sh
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put BOT_API_SECRET
```

The production `APP_BASE_URL` and `DISCORD_REDIRECT_URI` are already set in `wrangler.toml`. Register this exact OAuth2 redirect URL in the Discord Developer Portal:

`https://vexora.vexoradiscordbot.workers.dev/auth/callback`

Deploy with `npm run deploy`. The Worker health endpoint is `/api/health`.

## Discord Developer Portal

- OAuth2 redirect URL: `https://vexora.vexoradiscordbot.workers.dev/auth/callback`
- OAuth scopes used by dashboard login: `identify`, `guilds`
- Keep the Interactions Endpoint URL unset while using the Discloud Gateway bot; slash commands are received through the bot's Gateway connection.
- Add the bot to a test server with the permissions needed for features as they are implemented.

## Implemented

- Responsive Vexora landing page.
- Authenticated dashboard route at `/dashboard/`.
- Discord OAuth authorization-code exchange.
- OAuth state validation with secure HttpOnly cookie.
- Persistent server-side sessions stored in D1; only a SHA-256 session-token hash is stored as the session key.
- Automatic Discord OAuth access-token refresh with rotated refresh-token persistence.
- `GET /api/me` for the signed-in Discord profile.
- `GET /api/guilds` filtered to servers the user owns or can Manage Server / Administrator.
- Server settings dashboard with server-side permission checks for every read and update.
- Per-server leveling toggle, XP range, cooldown and command-prefix settings.
- Configurable level rewards with bot-role hierarchy checks and automatic role assignment on level-up.
- Server activity history for settings and level reward changes.
- `POST /auth/logout` to revoke the stored session.
- Discord Ed25519 interaction signature verification and PING handshake.
- Discloud Gateway bot scaffold in `bot/` using discord.js v14.
- Message-based XP awards through an authenticated Worker API, with per-server cooldown and level-up announcements.
- `/ping`, `/rank` and `/leaderboard` bot commands plus a command-registration script.
- Authenticated bot rank and top-10 leaderboard APIs.
- Initial `/ping` and `/rank` interactions.
- D1 tables for users, sessions, server settings, XP, rewards and audit events.
- GitHub Actions type-check workflow.

## Still to build

- Add tests and deploy the Discloud Gateway service.
- Role management, moderation/configuration tools and audit UI.
- Slash-command registration and end-to-end tests.
- Production security review and deployment verification.

Server configuration pages are available from the dashboard. Do not expose any bot token or OAuth client secret in frontend code.


## Discloud bot setup

The deployable bot source is in `bot/`. Upload the contents of that folder to Discloud (including `package.json`, `discloud.config`, and `src/`). Configure these environment variables in Discloud:

- `DISCORD_BOT_TOKEN`
- `DISCORD_APPLICATION_ID`
- `VEXORA_API_URL` — your deployed Worker URL, without a trailing slash
- `BOT_API_SECRET` — exactly the same secret configured on the Worker

Enable the **Message Content Intent** in the Discord Developer Portal for XP tracking. Register slash commands from the bot folder with `npm run register` after setting `DISCORD_BOT_TOKEN` and `DISCORD_APPLICATION_ID`. The Worker must be deployed and the D1 schema applied before starting the bot.
