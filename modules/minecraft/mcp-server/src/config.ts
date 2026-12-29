export interface ServerConfig {
  port: number;
  host: string;
  mcHost: string;
  mcPort: number;
  mcAuth: "offline" | "microsoft";
  mcVersion: string | undefined;
  spawnTimeoutMs: number;
  bulletinUrl: string;
  bulletinRoomId: string | undefined;
  bulletinChatPrefix: string;
  forwardHumanChat: boolean;
  mirrorBulletinToChat: boolean;
  viewerEnabled: boolean;
  viewerViewDistance: number;
  portalPublicUrl: string;
}

function normalizeChatPrefix(raw: string | undefined): string {
  const value = raw ?? "[bulletin] ";
  if (value.length > 0 && !/\s$/.test(value)) {
    return `${value} `;
  }
  return value;
}

/**
 * Loads server and Minecraft connection settings from environment variables.
 */
export function loadConfig(): ServerConfig {
  const port = Number.parseInt(process.env.PORT ?? "3001", 10);
  const mcPort = Number.parseInt(process.env.MC_PORT ?? "25565", 10);
  const spawnTimeoutMs = Number.parseInt(process.env.SPAWN_TIMEOUT_MS ?? "15000", 10);
  const rawAuth = (process.env.MC_AUTH ?? "offline").trim().toLowerCase();
  const mcAuth = rawAuth === "microsoft" ? "microsoft" : "offline";
  const mcVersion = process.env.MC_VERSION?.trim() || undefined;
  const bulletinUrl = (process.env.BULLETIN_MCP_URL?.trim() || "http://127.0.0.1:3000").replace(
    /\/+$/,
    ""
  );
  const bulletinRoomId = process.env.BULLETIN_ROOM_ID?.trim() || undefined;
  const bulletinChatPrefix = normalizeChatPrefix(process.env.BULLETIN_CHAT_PREFIX);
  const forwardHumanChat =
    (process.env.FORWARD_HUMAN_CHAT ?? "true").trim().toLowerCase() !== "false";
  const mirrorBulletinToChat =
    (process.env.MIRROR_BULLETIN_TO_CHAT ?? "true").trim().toLowerCase() !== "false";
  const viewerEnabled =
    (process.env.VIEWER_ENABLED ?? "true").trim().toLowerCase() !== "false";
  const rawViewDistance = Number.parseInt(process.env.VIEWER_VIEW_DISTANCE ?? "5", 10);
  const viewerViewDistance = Number.isFinite(rawViewDistance)
    ? Math.min(8, Math.max(2, rawViewDistance))
    : 5;
  const portalPublicUrl = (process.env.PORTAL_PUBLIC_URL?.trim() || "http://127.0.0.1:3003").replace(
    /\/+$/,
    ""
  );

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3001,
    host: process.env.HOST?.trim() || "0.0.0.0",
    mcHost: process.env.MC_HOST?.trim() || "openmediavault",
    mcPort: Number.isFinite(mcPort) && mcPort > 0 ? mcPort : 25565,
    mcAuth,
    mcVersion,
    spawnTimeoutMs: Number.isFinite(spawnTimeoutMs) && spawnTimeoutMs > 0 ? spawnTimeoutMs : 15000,
    bulletinUrl,
    bulletinRoomId,
    bulletinChatPrefix,
    forwardHumanChat,
    mirrorBulletinToChat,
    viewerEnabled,
    viewerViewDistance,
    portalPublicUrl,
  };
}
