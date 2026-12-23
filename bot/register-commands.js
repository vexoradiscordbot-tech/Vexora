const { REST, Routes, SlashCommandBuilder } = require("discord.js");

const token = process.env.DISCORD_BOT_TOKEN;
const appId = process.env.DISCORD_APPLICATION_ID;
if (!token || !appId) {
  console.error("Set DISCORD_BOT_TOKEN and DISCORD_APPLICATION_ID before registering commands.");
  process.exit(1);
}

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Check whether Vexora is online."),
  new SlashCommandBuilder().setName("rank").setDescription("View your XP and level in this server."),
  new SlashCommandBuilder().setName("leaderboard").setDescription("Show this server’s top 10 members by XP.")
].map(command => command.toJSON());

const rest = new REST({ version: "10" }).setToken(token);
rest.put(Routes.applicationCommands(appId), { body: commands })
  .then(() => console.log("Registered Vexora slash commands."))
  .catch(error => { console.error(error); process.exit(1); });
