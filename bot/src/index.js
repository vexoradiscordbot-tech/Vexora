const { Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder } = require("discord.js");

const required = ["DISCORD_BOT_TOKEN", "VEXORA_API_URL", "BOT_API_SECRET"];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing environment variable: ${key}`);
    process.exit(1);
  }
}

const apiBase = process.env.VEXORA_API_URL.replace(/\/$/, "");
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent]
});

async function api(path, options = {}) {
  const response = await fetch(apiBase + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${process.env.BOT_API_SECRET}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Vexora API returned ${response.status}`);
  return data;
}

client.once(Events.ClientReady, ready => {
  console.log(`Vexora connected as ${ready.user.tag}`);
});

client.on(Events.MessageCreate, async message => {
  if (!message.guild || message.author.bot) return;
  try {
    const result = await api("/api/bot/message", {
      method: "POST",
      body: JSON.stringify({
        guildId: message.guild.id,
        userId: message.author.id,
        username: message.author.username,
        isBot: message.author.bot
      })
    });
    if (result.levelUp) {
      for (const roleId of result.rewardRoleIds || []) {
        try {
          await message.member?.roles.add(roleId, `Vexora level ${result.level} reward`);
        } catch (error) {
          console.error(`Could not assign level reward ${roleId}:`, error.message);
        }
      }
      await message.channel.send({
        content: `🎉 <@${message.author.id}> reached **Level ${result.level}**! Keep it going.`,
        allowedMentions: { users: [message.author.id] }
      });
    }
  } catch (error) {
    console.error("XP event failed:", error.message);
  }
});

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName === "ping") {
    await interaction.reply("Pong! Vexora is online.");
    return;
  }
  if (interaction.commandName === "leaderboard") {
    if (!interaction.guildId) {
      await interaction.reply("The leaderboard is only available inside a server.");
      return;
    }
    await interaction.deferReply();
    try {
      const result = await api("/api/bot/leaderboard?guildId=" + interaction.guildId);
      if (!result.leaderboard.length) {
        await interaction.editReply("No XP rankings yet. Start chatting to appear on the leaderboard!");
        return;
      }
      const lines = result.leaderboard.map((entry, index) =>
        "**" + (index + 1) + ".** <@" + entry.user_id + "> — Level " + entry.level + " · " + entry.xp + " XP"
      );
      await interaction.editReply({
        content: "🏆 **Vexora Leaderboard**\n" + lines.join("\n"),
        allowedMentions: { parse: [] }
      });
    } catch (error) {
      await interaction.editReply("Couldn't load the leaderboard right now. Please try again.");
      console.error("Leaderboard command failed:", error.message);
    }
    return;
  }
  if (interaction.commandName === "rank") {
    await interaction.deferReply();
    try {
      const result = await api(`/api/bot/rank?guildId=${interaction.guildId}&userId=${interaction.user.id}`);
      await interaction.editReply(`**${interaction.user.username}** — Level **${result.level}**, **${result.xp} XP**, ${result.messageCount} messages.`);
    } catch (error) {
      await interaction.editReply("Couldn't load your rank right now. Please try again.");
      console.error("Rank command failed:", error.message);
    }
  }
});

client.on(Events.Error, error => console.error("Discord client error:", error));
process.on("unhandledRejection", error => console.error("Unhandled rejection:", error));

client.login(process.env.DISCORD_BOT_TOKEN);
