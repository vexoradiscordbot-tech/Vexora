import { handleDiscordInteraction, verifyDiscordRequest } from "./discord";
import type { Env } from "./types";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Signature-Ed25519, X-Signature-Timestamp"
};

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders }
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === "/api/health") {
      return response({
        ok: true,
        name: "Vexora",
        version: "0.1.0",
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/discord/interactions" && request.method === "POST") {
      if (!env.DISCORD_PUBLIC_KEY) {
        return response({ error: "Discord public key is not configured." }, 503);
      }

      const rawBody = await request.text();
      const valid = await verifyDiscordRequest(request, rawBody, env.DISCORD_PUBLIC_KEY);
      if (!valid) return response({ error: "Invalid request signature." }, 401);

      try {
        const interaction = JSON.parse(rawBody);
        return await handleDiscordInteraction(interaction, env);
      } catch {
        return response({ error: "Invalid interaction payload." }, 400);
      }
    }

    if (url.pathname === "/auth/discord") {
      if (!env.DISCORD_CLIENT_ID || !env.DISCORD_REDIRECT_URI) {
        return response({ error: "Discord OAuth is not configured." }, 503);
      }
      const state = crypto.randomUUID();
      const authorize = new URL("https://discord.com/oauth2/authorize");
      authorize.searchParams.set("client_id", env.DISCORD_CLIENT_ID);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("redirect_uri", env.DISCORD_REDIRECT_URI);
      authorize.searchParams.set("scope", "identify guilds");
      authorize.searchParams.set("state", state);
      return new Response(null, {
        status: 302,
        headers: {
          Location: authorize.toString(),
          "Set-Cookie": `vexora_oauth_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`
        }
      });
    }

    if (url.pathname === "/auth/callback") {
      const state = url.searchParams.get("state");
      const cookie = request.headers.get("Cookie") ?? "";
      const expected = cookie.match(/(?:^|;\s*)vexora_oauth_state=([^;]+)/)?.[1];
      if (!state || !expected || state !== expected) {
        return response({ error: "OAuth state validation failed." }, 400);
      }
      if (url.searchParams.has("error")) {
        return response({ error: "Discord authorization was cancelled." }, 400);
      }
      // Token exchange and session creation are the next implementation step.
      return response({ error: "OAuth callback received. Token exchange is not configured yet." }, 501);
    }

    if (url.pathname.startsWith("/api/")) {
      return response({ error: "Not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
} satisfies ExportedHandler<Env>;
