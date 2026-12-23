import { handleDiscordInteraction, verifyDiscordRequest } from "./discord";
import type { DiscordGuild, DiscordUser, Env } from "./types";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const COOKIE_BASE = "Path=/; HttpOnly; Secure; SameSite=Lax";

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers }
  });
}

function cookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get("Cookie") ?? "";
  const found = raw.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return found ? decodeURIComponent(found[1]) : null;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function createSession(env: Env, userId: string, accessToken: string, refreshToken: string, expiresIn: number): Promise<string> {
  const token = `${crypto.randomUUID()}.${crypto.randomUUID()}`;
  const tokenHash = await sha256(token);
  const expiresAt = Math.floor(Date.now() / 1000) + Math.min(expiresIn, SESSION_TTL_SECONDS);
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, access_token, refresh_token, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(tokenHash, userId, accessToken, refreshToken, expiresAt).run();
  return token;
}

async function currentSession(request: Request, env: Env) {
  const token = cookieValue(request, "vexora_session");
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT s.user_id, s.access_token, s.refresh_token, s.expires_at, u.username, u.global_name, u.avatar FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?"
  ).bind(tokenHash).first<{
    user_id: string; access_token: string; refresh_token: string | null;
    expires_at: number; username: string; global_name: string | null; avatar: string | null;
  }>();
  if (!row) return null;

  const now = Math.floor(Date.now() / 1000);
  // Refresh Discord access tokens shortly before expiry, keeping the dashboard session alive.
  if (row.expires_at <= now + 300) {
    if (!row.refresh_token || !env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) {
      if (row.expires_at <= now) {
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
        return null;
      }
      return { ...row, tokenHash };
    }

    try {
      const response = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: env.DISCORD_CLIENT_ID,
          client_secret: env.DISCORD_CLIENT_SECRET,
          grant_type: "refresh_token",
          refresh_token: row.refresh_token
        })
      });

      if (response.ok) {
        const tokens = await response.json() as {
          access_token: string; refresh_token?: string; expires_in: number;
        };
        const expiresAt = now + Math.min(tokens.expires_in, SESSION_TTL_SECONDS);
        await env.DB.prepare(
          "UPDATE sessions SET access_token = ?, refresh_token = ?, expires_at = ? WHERE token_hash = ?"
        ).bind(tokens.access_token, tokens.refresh_token ?? row.refresh_token, expiresAt, tokenHash).run();
        row.access_token = tokens.access_token;
        row.refresh_token = tokens.refresh_token ?? row.refresh_token;
        row.expires_at = expiresAt;
      } else if (row.expires_at <= now) {
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
        return null;
      }
    } catch {
      if (row.expires_at <= now) {
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
        return null;
      }
    }
  }

  if (row.expires_at <= now) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return { ...row, tokenHash };
}

async function handleOAuthCallback(request: Request, env: Env, url: URL): Promise<Response> {
  const state = url.searchParams.get("state");
  const expected = cookieValue(request, "vexora_oauth_state");
  const clearState = "vexora_oauth_state=; " + COOKIE_BASE + "; Max-Age=0";
  if (!state || !expected || state !== expected) {
    return json({ error: "OAuth state validation failed. Please try signing in again." }, 400, { "Set-Cookie": clearState });
  }
  if (url.searchParams.has("error")) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: new URL("/?login=cancelled", url.origin).toString(),
        "Set-Cookie": clearState
      }
    });
  }

  const code = url.searchParams.get("code");
  if (!code || !env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET || !env.DISCORD_REDIRECT_URI) {
    return json({ error: "Discord OAuth configuration or authorization code is missing." }, 503, { "Set-Cookie": clearState });
  }

  const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: env.DISCORD_REDIRECT_URI
    })
  });
  if (!tokenResponse.ok) {
    return json({ error: "Discord token exchange failed." }, 502, { "Set-Cookie": clearState });
  }

  const tokens = await tokenResponse.json() as {
    access_token: string; refresh_token: string; expires_in: number; token_type: string;
  };
  const userResponse = await fetch("https://discord.com/api/users/@me", {
    headers: { Authorization: `Bearer ${tokens.access_token}` }
  });
  if (!userResponse.ok) {
    return json({ error: "Could not retrieve your Discord profile." }, 502, { "Set-Cookie": clearState });
  }

  const user = await userResponse.json() as DiscordUser;
  await env.DB.prepare(
    "INSERT INTO users (id, username, global_name, avatar) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET username=excluded.username, global_name=excluded.global_name, avatar=excluded.avatar, updated_at=CURRENT_TIMESTAMP"
  ).bind(user.id, user.username, user.global_name ?? null, user.avatar ?? null).run();

  const sessionToken = await createSession(env, user.id, tokens.access_token, tokens.refresh_token, tokens.expires_in);
  const base = env.APP_BASE_URL || url.origin;
  const headers = new Headers({ Location: new URL("/dashboard/", base).toString() });
  headers.append("Set-Cookie", `vexora_session=${encodeURIComponent(sessionToken)}; ${COOKIE_BASE}; Max-Age=${SESSION_TTL_SECONDS}`);
  headers.append("Set-Cookie", clearState);
  return new Response(null, { status: 302, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true, name: "Vexora", version: "0.2.0", timestamp: new Date().toISOString() });
    }

    if (url.pathname === "/discord/interactions" && request.method === "POST") {
      if (!env.DISCORD_PUBLIC_KEY) return json({ error: "Discord public key is not configured." }, 503);
      const rawBody = await request.text();
      if (!await verifyDiscordRequest(request, rawBody, env.DISCORD_PUBLIC_KEY)) {
        return json({ error: "Invalid request signature." }, 401);
      }
      try {
        return await handleDiscordInteraction(JSON.parse(rawBody), env);
      } catch {
        return json({ error: "Invalid interaction payload." }, 400);
      }
    }

    if (url.pathname === "/auth/discord" && request.method === "GET") {
      if (!env.DISCORD_CLIENT_ID || !env.DISCORD_REDIRECT_URI) {
        return json({ error: "Discord OAuth is not configured." }, 503);
      }
      const state = crypto.randomUUID();
      const authorize = new URL("https://discord.com/oauth2/authorize");
      authorize.search = new URLSearchParams({
        client_id: env.DISCORD_CLIENT_ID,
        response_type: "code",
        redirect_uri: env.DISCORD_REDIRECT_URI,
        scope: "identify guilds",
        state
      }).toString();
      return new Response(null, {
        status: 302,
        headers: {
          Location: authorize.toString(),
          "Set-Cookie": `vexora_oauth_state=${encodeURIComponent(state)}; ${COOKIE_BASE}; Max-Age=600`
        }
      });
    }

    if (url.pathname === "/auth/callback" && request.method === "GET") {
      return handleOAuthCallback(request, env, url);
    }

    if (url.pathname === "/auth/logout" && request.method === "POST") {
      const session = await currentSession(request, env);
      if (session) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(session.tokenHash).run();
      return new Response(null, {
        status: 302,
        headers: { Location: "/", "Set-Cookie": `vexora_session=; ${COOKIE_BASE}; Max-Age=0` }
      });
    }

    if (url.pathname === "/api/me" && request.method === "GET") {
      const session = await currentSession(request, env);
      if (!session) return json({ error: "Unauthorized" }, 401);
      return json({
        id: session.user_id,
        username: session.username,
        global_name: session.global_name,
        avatar: session.avatar
      });
    }

    if (url.pathname === "/api/guilds" && request.method === "GET") {
      const session = await currentSession(request, env);
      if (!session) return json({ error: "Unauthorized" }, 401);
      const response = await fetch("https://discord.com/api/users/@me/guilds", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!response.ok) return json({ error: "Discord guild lookup failed. Please sign in again." }, 502);
      const guilds = await response.json() as DiscordGuild[];
      const manageable = guilds.filter(guild => {
        const permissions = BigInt(guild.permissions);
        return guild.owner || (permissions & 0x20n) === 0x20n || (permissions & 0x8n) === 0x8n;
      }).map(guild => ({
        id: guild.id,
        name: guild.name,
        icon: guild.icon,
        owner: guild.owner
      }));
      return json({ guilds: manageable });
    }


    // Server settings are only accessible to members who can manage that Discord server.
    const settingsMatch = url.pathname.match(/^\/api\/guilds\/(\d{15,22})\/settings$/);
    if (settingsMatch && (request.method === "GET" || request.method === "PUT")) {
      const session = await currentSession(request, env);
      if (!session) return json({ error: "Unauthorized" }, 401);
      const guildId = settingsMatch[1];
      const guildResponse = await fetch("https://discord.com/api/users/@me/guilds", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!guildResponse.ok) return json({ error: "Could not verify your Discord server permissions. Please sign in again." }, 502);
      const userGuilds = await guildResponse.json() as DiscordGuild[];
      const guild = userGuilds.find(item => item.id === guildId);
      if (!guild || (!guild.owner && (BigInt(guild.permissions) & 0x20n) !== 0x20n && (BigInt(guild.permissions) & 0x8n) !== 0x8n)) {
        return json({ error: "You don't have permission to manage this server." }, 403);
      }
      await env.DB.prepare("INSERT INTO guild_settings (guild_id, guild_name) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET guild_name=excluded.guild_name").bind(guildId, guild.name).run();
      if (request.method === "GET") {
        const settings = await env.DB.prepare(
          "SELECT leveling_enabled, xp_min, xp_max, xp_cooldown_seconds, prefix FROM guild_settings WHERE guild_id = ?"
        ).bind(guildId).first<{leveling_enabled:number;xp_min:number;xp_max:number;xp_cooldown_seconds:number;prefix:string}>();
        return json({ guild: { id: guild.id, name: guild.name, icon: guild.icon }, settings });
      }
      let body: { levelingEnabled?: unknown; xpMin?: unknown; xpMax?: unknown; xpCooldownSeconds?: unknown; prefix?: unknown };
      try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body." }, 400); }
      const levelingEnabled = body.levelingEnabled;
      const xpMin = body.xpMin;
      const xpMax = body.xpMax;
      const cooldown = body.xpCooldownSeconds;
      const prefix = body.prefix;
      if (typeof levelingEnabled !== "boolean" ||
          !Number.isInteger(xpMin) || (xpMin as number) < 0 || (xpMin as number) > 100 ||
          !Number.isInteger(xpMax) || (xpMax as number) < (xpMin as number) || (xpMax as number) > 200 ||
          !Number.isInteger(cooldown) || (cooldown as number) < 5 || (cooldown as number) > 3600 ||
          typeof prefix !== "string" || prefix.length < 1 || prefix.length > 5) {
        return json({ error: "Invalid settings. XP min: 0–100, XP max: min–200, cooldown: 5–3600 seconds, prefix: 1–5 characters." }, 400);
      }
      await env.DB.prepare(
        "UPDATE guild_settings SET leveling_enabled=?, xp_min=?, xp_max=?, xp_cooldown_seconds=?, prefix=?, updated_at=CURRENT_TIMESTAMP WHERE guild_id=?"
      ).bind(levelingEnabled ? 1 : 0, xpMin as number, xpMax as number, cooldown as number, prefix, guildId).run();
      await env.DB.prepare(
        "INSERT INTO audit_events (guild_id, actor_id, event_type, details) VALUES (?, ?, ?, ?)"
      ).bind(guildId, session.user_id, "settings.updated", JSON.stringify({levelingEnabled, xpMin, xpMax, xpCooldownSeconds: cooldown, prefix})).run();
      return json({ ok: true, settings: { levelingEnabled, xpMin, xpMax, xpCooldownSeconds: cooldown, prefix } });
    }

    // Role rewards are restricted to server managers and roles the bot can safely assign.
    const rewardDeleteMatch = url.pathname.match(/^\/api\/guilds\/(\d{15,22})\/rewards\/(\d+)$/);
    const guildToolsMatch = url.pathname.match(/^\/api\/guilds\/(\d{15,22})\/(roles|rewards|audit)$/);
    if ((rewardDeleteMatch && request.method === "DELETE") || (guildToolsMatch && (request.method === "GET" || (request.method === "POST" && guildToolsMatch[2] === "rewards")))) {
      const session = await currentSession(request, env);
      if (!session) return json({ error: "Unauthorized" }, 401);
      const guildId = rewardDeleteMatch?.[1] ?? guildToolsMatch?.[1] ?? "";
      const guildResponse = await fetch("https://discord.com/api/users/@me/guilds", {
        headers: { Authorization: `Bearer ${session.access_token}` }
      });
      if (!guildResponse.ok) return json({ error: "Could not verify your Discord server permissions." }, 502);
      const userGuilds = await guildResponse.json() as DiscordGuild[];
      const guild = userGuilds.find(item => item.id === guildId);
      if (!guild || (!guild.owner && (BigInt(guild.permissions) & 0x20n) !== 0x20n && (BigInt(guild.permissions) & 0x8n) !== 0x8n)) {
        return json({ error: "You don't have permission to manage this server." }, 403);
      }

      if (rewardDeleteMatch) {
        const rewardId = Number(rewardDeleteMatch[2]);
        const existing = await env.DB.prepare(
          "SELECT level, role_id FROM level_rewards WHERE id = ? AND guild_id = ?"
        ).bind(rewardId, guildId).first<{level:number;role_id:string}>();
        await env.DB.prepare("DELETE FROM level_rewards WHERE id = ? AND guild_id = ?")
          .bind(rewardId, guildId).run();
        if (existing) {
          await env.DB.prepare(
            "INSERT INTO audit_events (guild_id, actor_id, event_type, details) VALUES (?, ?, ?, ?)"
          ).bind(guildId, session.user_id, "level_reward.deleted", JSON.stringify(existing)).run();
        }
        return json({ ok: true });
      }

      const resource = guildToolsMatch?.[2];
      if (resource === "rewards" && request.method === "GET") {
        const rewards = await env.DB.prepare(
          "SELECT id, level, role_id FROM level_rewards WHERE guild_id = ? ORDER BY level ASC, id ASC"
        ).bind(guildId).all<{id:number;level:number;role_id:string}>();
        return json({ rewards: rewards.results });
      }
      if (resource === "audit" && request.method === "GET") {
        const events = await env.DB.prepare(
          "SELECT id, actor_id, event_type, details, created_at FROM audit_events WHERE guild_id = ? ORDER BY id DESC LIMIT 30"
        ).bind(guildId).all<{id:number;actor_id:string|null;event_type:string;details:string|null;created_at:string}>();
        return json({ events: events.results });
      }


      if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_APPLICATION_ID) return json({ error: "Vexora bot configuration is incomplete." }, 503);
      const rolesResponse = await fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, {
        headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` }
      });
      if (!rolesResponse.ok) return json({ error: "Vexora must be in this server to manage role rewards." }, 409);
      const roles = await rolesResponse.json() as Array<{
        id:string; name:string; position:number; managed:boolean; permissions:string;
      }>;
      const botMemberResponse = await fetch(
        `https://discord.com/api/v10/guilds/${guildId}/members/${env.DISCORD_APPLICATION_ID}`,
        { headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` } }
      );
      if (!botMemberResponse.ok) return json({ error: "Could not verify Vexora's role hierarchy in this server." }, 409);
      const botMember = await botMemberResponse.json() as { roles:string[] };
      const botRoles = roles.filter(role => botMember.roles.includes(role.id));
      const roleManagementPermissions = (1n << 28n) | (1n << 3n);
      const hasManageRoles = botRoles.some(role => (BigInt(role.permissions) & roleManagementPermissions) !== 0n);
      if (!hasManageRoles) return json({ error: "Vexora needs the Manage Roles permission to configure level rewards." }, 403);
      const botHighestPosition = Math.max(0, ...botRoles.map(role => role.position));
      const assignableRoles = roles
        .filter(role => role.id !== guildId && !role.managed && role.position < botHighestPosition)
        .map(role => ({ id: role.id, name: role.name, position: role.position }));
      if (resource === "roles" && request.method === "GET") {
        return json({ roles: assignableRoles });
      }

      let body: { level?: unknown; roleId?: unknown };
      try { body = await request.json() as typeof body; }
      catch { return json({ error: "Invalid JSON body." }, 400); }
      const level = body.level;
      const roleId = body.roleId;
      if (!Number.isInteger(level) || (level as number) < 1 || (level as number) > 1000 ||
          typeof roleId !== "string" || !/^\d{15,22}$/.test(roleId)) {
        return json({ error: "Choose a level from 1 to 1000 and a valid server role." }, 400);
      }
      if (!assignableRoles.some(role => role.id === roleId)) {
        return json({ error: "That role cannot be assigned by Vexora. Check the bot's role position and permissions." }, 400);
      }
      try {
        const result = await env.DB.prepare(
          "INSERT INTO level_rewards (guild_id, level, role_id) VALUES (?, ?, ?) RETURNING id, level, role_id"
        ).bind(guildId, level as number, roleId).first<{id:number;level:number;role_id:string}>();
        await env.DB.prepare(
          "INSERT INTO audit_events (guild_id, actor_id, event_type, details) VALUES (?, ?, ?, ?)"
        ).bind(guildId, session.user_id, "level_reward.created", JSON.stringify({level, roleId})).run();
        return json({ ok: true, reward: result }, 201);
      } catch {
        return json({ error: "That level reward already exists." }, 409);
      }
    }

    if (url.pathname === "/api/bot/message" && request.method === "POST") {
      if (!env.BOT_API_SECRET || request.headers.get("Authorization") !== `Bearer ${env.BOT_API_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }
      let payload: { guildId?: string; userId?: string; username?: string; isBot?: boolean };
      try { payload = await request.json() as typeof payload; }
      catch { return json({ error: "Invalid JSON" }, 400); }
      const { guildId, userId, username } = payload;
      if (!guildId || !userId || !/^\d{15,22}$/.test(guildId) || !/^\d{15,22}$/.test(userId)) {
        return json({ error: "Valid guildId and userId are required" }, 400);
      }
      if (payload.isBot) return json({ awarded: 0, ignored: true });
      await env.DB.prepare("INSERT INTO guild_settings (guild_id) VALUES (?) ON CONFLICT(guild_id) DO NOTHING").bind(guildId).run();
      const settings = await env.DB.prepare(
        "SELECT leveling_enabled, xp_min, xp_max, xp_cooldown_seconds FROM guild_settings WHERE guild_id = ?"
      ).bind(guildId).first<{leveling_enabled:number;xp_min:number;xp_max:number;xp_cooldown_seconds:number}>();
      await env.DB.prepare(
        "INSERT INTO member_xp (guild_id, user_id, message_count) VALUES (?, ?, 1) ON CONFLICT(guild_id,user_id) DO UPDATE SET message_count=message_count+1"
      ).bind(guildId,userId).run();
      if (!settings || !settings.leveling_enabled) return json({ awarded: 0, levelUp: false });
      const current = await env.DB.prepare(
        "SELECT xp, level, last_xp_at FROM member_xp WHERE guild_id = ? AND user_id = ?"
      ).bind(guildId,userId).first<{xp:number;level:number;last_xp_at:number|null}>();
      const now = Math.floor(Date.now()/1000);
      if (current?.last_xp_at && now-current.last_xp_at < settings.xp_cooldown_seconds) {
        return json({ awarded: 0, levelUp: false, xp: current.xp, level: current.level });
      }
      const min = Math.max(0, Math.min(settings.xp_min, settings.xp_max));
      const max = Math.max(min, Math.max(settings.xp_min, settings.xp_max));
      const awarded = Math.floor(Math.random()*(max-min+1))+min;
      const oldXp = current?.xp ?? 0;
      const oldLevel = current?.level ?? 0;
      const newXp = oldXp + awarded;
      let newLevel = 0;
      while (newXp >= 100 * newLevel * (newLevel + 1) / 2) newLevel++;
      newLevel = Math.max(0,newLevel-1);
      await env.DB.prepare(
        "UPDATE member_xp SET xp=?, level=?, last_xp_at=? WHERE guild_id=? AND user_id=?"
      ).bind(newXp,newLevel,now,guildId,userId).run();
      const rewardRows = newLevel > oldLevel
        ? await env.DB.prepare("SELECT role_id FROM level_rewards WHERE guild_id = ? AND level > ? AND level <= ? ORDER BY level ASC")
            .bind(guildId, oldLevel, newLevel).all<{ role_id: string }>()
        : { results: [] as Array<{ role_id: string }> };
      return json({
        awarded, xp: newXp, level: newLevel, levelUp: newLevel > oldLevel,
        previousLevel: oldLevel, rewardRoleIds: rewardRows.results.map(row => row.role_id)
      });
    }


    if (url.pathname === "/api/bot/leaderboard" && request.method === "GET") {
      if (!env.BOT_API_SECRET || request.headers.get("Authorization") !== "Bearer " + env.BOT_API_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      const guildId = url.searchParams.get("guildId") || "";
      if (!/^\d{15,22}$/.test(guildId)) return json({ error: "A valid guildId is required" }, 400);
      const rows = await env.DB.prepare(
        "SELECT user_id, xp, level, message_count FROM member_xp WHERE guild_id = ? ORDER BY xp DESC, level DESC LIMIT 10"
      ).bind(guildId).all<{user_id:string;xp:number;level:number;message_count:number}>();
      return json({ leaderboard: rows.results });
    }

    if (url.pathname === "/api/bot/rank" && request.method === "GET") {
      if (!env.BOT_API_SECRET || request.headers.get("Authorization") !== `Bearer ${env.BOT_API_SECRET}`) {
        return json({ error: "Unauthorized" }, 401);
      }
      const guildId = url.searchParams.get("guildId") || "";
      const userId = url.searchParams.get("userId") || "";
      if (!/^\d{15,22}$/.test(guildId) || !/^\d{15,22}$/.test(userId)) {
        return json({ error: "Valid guildId and userId are required" }, 400);
      }
      const row = await env.DB.prepare(
        "SELECT xp, level, message_count FROM member_xp WHERE guild_id=? AND user_id=?"
      ).bind(guildId,userId).first<{xp:number;level:number;message_count:number}>();
      return json({
        xp: row?.xp ?? 0,
        level: row?.level ?? 0,
        messageCount: row?.message_count ?? 0
      });
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);
    return env.ASSETS.fetch(request);
  }
} satisfies ExportedHandler<Env>;
