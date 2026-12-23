export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  DISCORD_APPLICATION_ID?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_REDIRECT_URI?: string;
  APP_BASE_URL?: string;
  SESSION_SECRET?: string;
  BOT_API_SECRET?: string;
}

export interface DiscordInteraction {
  id: string;
  application_id: string;
  type: number;
  token: string;
  version: number;
  data?: {
    name?: string;
    options?: Array<{ name: string; value?: string | number | boolean }>;
  };
  guild_id?: string;
  channel_id?: string;
  member?: { user?: { id: string; username: string } };
  user?: { id: string; username: string };
}

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

export interface DiscordGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}
