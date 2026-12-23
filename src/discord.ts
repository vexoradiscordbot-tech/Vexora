import type { DiscordInteraction, Env } from "./types";

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    throw new Error("Invalid hex input");
  }
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function verifyDiscordRequest(
  request: Request,
  rawBody: string,
  publicKey: string
): Promise<boolean> {
  const signature = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!signature || !timestamp || !/^\d{1,16}$/.test(timestamp)) return false;

  // Reject stale or future-dated requests to reduce the risk of replayed interactions.
  const signedAt = Number(timestamp);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(signedAt) || Math.abs(now - signedAt) > 300) return false;

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKey),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    return crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      hexToBytes(signature),
      new TextEncoder().encode(timestamp + rawBody)
    );
  } catch {
    return false;
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

export async function handleDiscordInteraction(
  interaction: DiscordInteraction,
  env: Env
): Promise<Response> {
  // Discord PING handshake
  if (interaction.type === 1) return json({ type: 1 });

  // Application command
  if (interaction.type === 2) {
    const command = interaction.data?.name;
    if (command === "ping") {
      return json({
        type: 4,
        data: { content: "Pong! Vexora is online." }
      });
    }

    if (command === "rank") {
      const userId = interaction.member?.user?.id ?? interaction.user?.id;
      if (!userId || !interaction.guild_id) {
        return json({
          type: 4,
          data: { content: "This command can only be used in a server." }
        });
      }

      const row = await env.DB.prepare(
        "SELECT xp, level, message_count FROM member_xp WHERE guild_id = ? AND user_id = ?"
      ).bind(interaction.guild_id, userId).first<{
        xp: number;
        level: number;
        message_count: number;
      }>();

      return json({
        type: 4,
        data: {
          content: row
            ? `Your Vexora rank: Level **${row.level}** · ${row.xp} XP · ${row.message_count} messages.`
            : "You haven't earned any XP here yet."
        }
      });
    }

    return json({
      type: 4,
      data: { content: "That Vexora command isn't available yet." }
    });
  }

  return json({ error: "Unsupported interaction type" }, 400);
}
