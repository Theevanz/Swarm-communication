import type { Server as HttpServer } from "node:http";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import { Server as SocketIOServer, type Socket } from "socket.io";
import { Vec3 } from "vec3";
import type { BotManager } from "./bot-manager.js";
import type { ServerConfig } from "./config.js";
import type { BotEntry } from "./types.js";
import {
  remapChunkJson,
  remapStateId,
  resolveRenderVersion,
} from "./viewer-remap.js";

const require = createRequire(import.meta.url);
const prismarineVersion = require("prismarine-viewer/viewer/lib/version.js") as {
  supportedVersions: string[];
};
const SUPPORTED_VERSIONS: readonly string[] = prismarineVersion.supportedVersions;

const POSITION_THROTTLE_MS = 33; // ~30 Hz

export type ViewerState =
  | "waiting_for_bot"
  | "attached"
  | "bot_not_found"
  | "bot_disconnected";

export interface ViewerBotSummary {
  bot_name: string;
  entity_id: number | null;
  mc_version: string;
  render_version: string;
  remapped: boolean;
  position: { x: number; y: number; z: number } | null;
  yaw: number | null;
  pitch: number | null;
  gameMode: string | null;
  busyAction: string | null;
}

export interface ViewerStatusPayload {
  state: ViewerState;
  bot_name: string | null;
  bot_entity_id: number | null;
  mc_version: string | null;
  render_version: string | null;
  remapped: boolean;
  view_distance: number;
  available_bots: string[];
}

interface ClientSubscription {
  socket: Socket;
  requestedBot: string | null; // null = auto-attach to first connected bot
  attachedBot: string | null;
  viewDistance: number;
  lastChunkPos: { cx: number; cz: number } | null;
  loadedChunks: Set<string>;
  detachBot?: () => void;
  posThrottleTimer?: NodeJS.Timeout;
  lastPosEmitAt: number;
  pendingPosEmit: boolean;
  chunkLoadSeq: number;
}

function clampViewDistance(raw: unknown, fallback: number): number {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(8, Math.max(2, Math.round(n)));
}

function chunkCoordsOf(pos: { x: number; z: number }): [number, number] {
  return [Math.floor(pos.x / 16), Math.floor(pos.z / 16)];
}

function serializePos(pos: { x: number; y: number; z: number }): {
  x: number;
  y: number;
  z: number;
} {
  return { x: pos.x, y: pos.y, z: pos.z };
}

function spiralChunkOffsets(viewDistance: number): Array<[number, number]> {
  const offsets: Array<[number, number]> = [];
  for (let dx = -viewDistance + 1; dx < viewDistance; dx++) {
    for (let dz = -viewDistance + 1; dz < viewDistance; dz++) {
      offsets.push([dx, dz]);
    }
  }
  offsets.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]));
  return offsets;
}

function toBotSummary(entry: BotEntry): ViewerBotSummary {
  const { renderVersion, needsRemap } = resolveRenderVersion(
    entry.bot.version,
    SUPPORTED_VERSIONS
  );
  return {
    bot_name: entry.name,
    entity_id: entry.bot.entity?.id ?? null,
    mc_version: entry.bot.version,
    render_version: renderVersion,
    remapped: needsRemap,
    position: entry.bot.entity ? serializePos(entry.bot.entity.position) : null,
    yaw: entry.bot.entity?.yaw ?? null,
    pitch: entry.bot.entity?.pitch ?? null,
    gameMode: entry.bot.game?.gameMode ?? null,
    busyAction: entry.busyAction,
  };
}

/**
 * Streams live world chunks, entities, block updates, and bot poses over
 * Socket.IO for the browser-based dual-viewport (FPV + 3rd-person) viewer.
 * Zero PNG files are rendered or persisted on disk.
 */
export class ViewerManager {
  private readonly io: SocketIOServer | null = null;
  private readonly clients = new Map<string, ClientSubscription>();
  private readonly unsubSpawn: (() => void) | null = null;
  private readonly unsubDisconnect: (() => void) | null = null;

  constructor(
    httpServer: HttpServer,
    private readonly botManager: BotManager,
    private readonly config: ServerConfig
  ) {
    if (!config.viewerEnabled) {
      return;
    }

    this.io = new SocketIOServer(httpServer, {
      path: "/socket.io",
      cors: {
        origin: true,
        credentials: true,
      },
      maxHttpBufferSize: 16 * 1024 * 1024,
    });

    this.io.on("connection", (socket) => {
      this.handleConnection(socket);
    });

    this.unsubSpawn = this.botManager.onBotSpawn((entry) => {
      this.broadcastBotsUpdated();
      for (const sub of this.clients.values()) {
        if (sub.attachedBot) continue;
        if (sub.requestedBot === null || sub.requestedBot.toLowerCase() === entry.name.toLowerCase()) {
          void this.attachToBot(sub, entry);
        }
      }
    });

    this.unsubDisconnect = this.botManager.onBotDisconnect((botName) => {
      this.broadcastBotsUpdated();
      for (const sub of this.clients.values()) {
        if (sub.attachedBot && sub.attachedBot.toLowerCase() === botName.toLowerCase()) {
          this.detachSub(sub);
          this.emitStatus(sub, "bot_disconnected", null, null);
        }
      }
    });
  }

  private handleConnection(socket: Socket): void {
    const rawBot = socket.handshake.query.bot;
    const requestedBot =
      typeof rawBot === "string" && rawBot.trim().length > 0 ? rawBot.trim() : null;
    const viewDistance = clampViewDistance(
      socket.handshake.query.viewDistance,
      this.config.viewerViewDistance
    );

    const sub: ClientSubscription = {
      socket,
      requestedBot,
      attachedBot: null,
      viewDistance,
      lastChunkPos: null,
      loadedChunks: new Set<string>(),
      lastPosEmitAt: 0,
      pendingPosEmit: false,
      chunkLoadSeq: 0,
    };

    this.clients.set(socket.id, sub);

    socket.emit("bots_updated", {
      bots: this.getWatchableBots(),
    });

    socket.on(
      "select_bot",
      (payload?: { bot_name?: string | null; view_distance?: number }) => {
        const nextBotName =
          payload && typeof payload.bot_name === "string" && payload.bot_name.trim().length > 0
            ? payload.bot_name.trim()
            : null;
        if (payload && payload.view_distance !== undefined) {
          sub.viewDistance = clampViewDistance(payload.view_distance, sub.viewDistance);
        }
        sub.requestedBot = nextBotName;
        this.attachByRequest(sub);
      }
    );

    socket.on("disconnect", () => {
      this.detachSub(sub);
      this.clients.delete(socket.id);
    });

    this.attachByRequest(sub);
  }

  private attachByRequest(sub: ClientSubscription): void {
    this.detachSub(sub);

    if (sub.requestedBot) {
      const target = this.botManager.getBotByCaseInsensitiveName(sub.requestedBot);
      if (!target) {
        this.emitStatus(sub, "bot_not_found", null, null);
        return;
      }
      void this.attachToBot(sub, target);
      return;
    }

    const first = this.botManager.getAllBotEntries()[0];
    if (!first) {
      this.emitStatus(sub, "waiting_for_bot", null, null);
      return;
    }
    void this.attachToBot(sub, first);
  }

  private detachSub(sub: ClientSubscription): void {
    sub.chunkLoadSeq++;
    if (sub.posThrottleTimer) {
      clearTimeout(sub.posThrottleTimer);
      sub.posThrottleTimer = undefined;
    }
    sub.pendingPosEmit = false;
    if (sub.detachBot) {
      try {
        sub.detachBot();
      } catch {
        // Ignore teardown listener errors.
      }
      sub.detachBot = undefined;
    }
    sub.attachedBot = null;
    sub.lastChunkPos = null;
    sub.loadedChunks.clear();
  }

  private emitStatus(
    sub: ClientSubscription,
    state: ViewerState,
    entry: BotEntry | null,
    resolved: { renderVersion: string; needsRemap: boolean } | null
  ): void {
    const payload: ViewerStatusPayload = {
      state,
      bot_name: entry?.name ?? sub.requestedBot,
      bot_entity_id: entry?.bot.entity?.id ?? null,
      mc_version: entry?.bot.version ?? null,
      render_version: resolved?.renderVersion ?? null,
      remapped: resolved?.needsRemap ?? false,
      view_distance: sub.viewDistance,
      available_bots: this.botManager.getAllBotEntries().map((b) => b.name),
    };
    sub.socket.emit("viewer_status", payload);
  }

  private broadcastBotsUpdated(): void {
    if (!this.io) return;
    this.io.emit("bots_updated", {
      bots: this.getWatchableBots(),
    });
  }

  private async attachToBot(sub: ClientSubscription, entry: BotEntry): Promise<void> {
    const bot: Bot = entry.bot;
    if (!bot.entity) {
      this.emitStatus(sub, "waiting_for_bot", null, null);
      return;
    }

    const seq = ++sub.chunkLoadSeq;
    sub.attachedBot = entry.name;
    sub.loadedChunks.clear();

    const mcVersion = bot.version;
    const resolved = resolveRenderVersion(mcVersion, SUPPORTED_VERSIONS);
    const { renderVersion, needsRemap } = resolved;

    const emitPosition = () => {
      if (!bot.entity || sub.attachedBot !== entry.name) return;
      sub.lastPosEmitAt = Date.now();
      sub.socket.emit("position", {
        pos: serializePos(bot.entity.position),
        yaw: bot.entity.yaw,
        pitch: bot.entity.pitch,
        addMesh: true,
      });
      // Keep the watched bot's own entity updated so 3rd-person view renders it.
      sub.socket.emit("entity", {
        id: bot.entity.id,
        pos: serializePos(bot.entity.position),
        yaw: bot.entity.yaw,
        pitch: bot.entity.pitch,
      });
    };

    const schedulePositionEmit = () => {
      const elapsed = Date.now() - sub.lastPosEmitAt;
      if (elapsed >= POSITION_THROTTLE_MS) {
        if (sub.posThrottleTimer) {
          clearTimeout(sub.posThrottleTimer);
          sub.posThrottleTimer = undefined;
        }
        sub.pendingPosEmit = false;
        emitPosition();
        void syncChunksForPosition(sub, bot, mcVersion, renderVersion, needsRemap, seq);
      } else if (!sub.posThrottleTimer) {
        sub.pendingPosEmit = true;
        sub.posThrottleTimer = setTimeout(() => {
          sub.posThrottleTimer = undefined;
          if (sub.pendingPosEmit) {
            sub.pendingPosEmit = false;
            emitPosition();
            void syncChunksForPosition(sub, bot, mcVersion, renderVersion, needsRemap, seq);
          }
        }, POSITION_THROTTLE_MS - elapsed);
      }
    };

    const emitEntitySpawn = (e: Bot["entity"]) => {
      if (!e || sub.attachedBot !== entry.name) return;
      sub.socket.emit("entity", {
        id: e.id,
        name: e.name ?? (e.type === "player" ? "player" : undefined),
        pos: serializePos(e.position),
        width: e.width,
        height: e.height,
        username: e.username,
        yaw: e.yaw,
        pitch: e.pitch,
      });
    };

    const onEntitySpawn = (e: Bot["entity"]) => emitEntitySpawn(e);
    const onEntityMoved = (e: Bot["entity"]) => {
      if (!e || sub.attachedBot !== entry.name) return;
      sub.socket.emit("entity", {
        id: e.id,
        pos: serializePos(e.position),
        yaw: e.yaw,
        pitch: e.pitch,
      });
    };
    const onEntityGone = (e: Bot["entity"]) => {
      if (!e || sub.attachedBot !== entry.name) return;
      sub.socket.emit("entity", { id: e.id, delete: true });
    };

    const onChunkColumnLoad = (pos: Vec3) => {
      if (sub.attachedBot !== entry.name) return;
      void sendChunkIfInRange(sub, bot, pos, mcVersion, renderVersion, needsRemap, seq);
    };

    const onChunkColumnUnload = (pos: Vec3) => {
      if (sub.attachedBot !== entry.name) return;
      const key = `${pos.x},${pos.z}`;
      if (sub.loadedChunks.delete(key)) {
        sub.socket.emit("unloadChunk", { x: pos.x, z: pos.z });
      }
    };

    const onBlockUpdate = (
      oldBlock: { position: Vec3 } | null,
      newBlock: { position: Vec3; stateId?: number; type: number; metadata: number } | null
    ) => {
      if (sub.attachedBot !== entry.name || !newBlock) return;
      const pos = newBlock.position ?? oldBlock?.position;
      if (!pos) return;
      const rawStateId =
        typeof newBlock.stateId === "number"
          ? newBlock.stateId
          : (newBlock.type << 4) | newBlock.metadata;
      const stateId = needsRemap
        ? remapStateId(rawStateId, mcVersion, renderVersion)
        : rawStateId;
      sub.socket.emit("blockUpdate", { pos: serializePos(pos), stateId });
    };

    bot.on("move", schedulePositionEmit);
    bot.on("forcedMove", schedulePositionEmit);
    bot.on("entitySpawn", onEntitySpawn);
    bot.on("entityMoved", onEntityMoved);
    bot.on("entityGone", onEntityGone);
    bot.on("chunkColumnLoad", onChunkColumnLoad);
    bot.on("chunkColumnUnload", onChunkColumnUnload);
    bot.on("blockUpdate", onBlockUpdate);

    sub.detachBot = () => {
      bot.removeListener("move", schedulePositionEmit);
      bot.removeListener("forcedMove", schedulePositionEmit);
      bot.removeListener("entitySpawn", onEntitySpawn);
      bot.removeListener("entityMoved", onEntityMoved);
      bot.removeListener("entityGone", onEntityGone);
      bot.removeListener("chunkColumnLoad", onChunkColumnLoad);
      bot.removeListener("chunkColumnUnload", onChunkColumnUnload);
      bot.removeListener("blockUpdate", onBlockUpdate);
    };

    // Emit initial handshake & world reset in order.
    this.emitStatus(sub, "attached", entry, resolved);
    sub.socket.emit("version", renderVersion);

    // Emit all currently known entities INCLUDING the watched bot's own entity.
    emitEntitySpawn({
      ...bot.entity,
      name: "player",
      username: bot.username,
    } as Bot["entity"]);

    for (const id of Object.keys(bot.entities)) {
      const entity = bot.entities[id];
      if (!entity || entity.id === bot.entity.id) continue;
      emitEntitySpawn(entity);
    }

    emitPosition();

    // Stream initial chunk ring around the bot.
    const [cx, cz] = chunkCoordsOf(bot.entity.position);
    sub.lastChunkPos = { cx, cz };
    const positions = spiralChunkOffsets(sub.viewDistance).map(
      ([dx, dz]) => new Vec3((cx + dx) * 16, 0, (cz + dz) * 16)
    );
    await loadChunksBatched(sub, bot, positions, mcVersion, renderVersion, needsRemap, seq);
  }

  getWatchableBots(): ViewerBotSummary[] {
    return this.botManager.getAllBotEntries().map(toBotSummary);
  }

  getStatus(): Record<string, unknown> {
    const bots = this.getWatchableBots();
    const versionInfo = bots[0]
      ? {
          mc_version: bots[0].mc_version,
          render_version: bots[0].render_version,
          remapped: bots[0].remapped,
        }
      : {
          mc_version: this.config.mcVersion ?? "auto",
          render_version: this.config.mcVersion
            ? resolveRenderVersion(this.config.mcVersion, SUPPORTED_VERSIONS).renderVersion
            : "1.21.4",
          remapped: this.config.mcVersion
            ? resolveRenderVersion(this.config.mcVersion, SUPPORTED_VERSIONS).needsRemap
            : false,
        };

    return {
      enabled: this.config.viewerEnabled,
      supportedVersions: SUPPORTED_VERSIONS,
      defaultViewDistance: this.config.viewerViewDistance,
      connectedClients: this.clients.size,
      activeStreams: Array.from(this.clients.values()).filter((c) => c.attachedBot !== null)
        .length,
      socketioPath: "/socket.io",
      portalSocketioPath: "/apps/minecraft/socket.io",
      viewerUrl: `http://${this.config.host}:${this.config.port}/viewer/`,
      portalViewerUrl: `${this.config.portalPublicUrl}/apps/minecraft/viewer/`,
      ...versionInfo,
      bots,
    };
  }

  getBotViewerInfo(botName?: string): Record<string, unknown> {
    const base = this.getStatus();
    const directBase = `http://${this.config.host}:${this.config.port}`;
    const portalPathBase = "/apps/minecraft/viewer/";
    const query = botName ? `?bot=${encodeURIComponent(botName)}` : "";
    const embedQuery = botName
      ? `?bot=${encodeURIComponent(botName)}&layout=split&embed=1`
      : `?layout=split&embed=1`;

    return {
      ...base,
      selectedBot: botName ?? null,
      urls: {
        direct: `${directBase}/viewer/${query}`,
        directFpv: `${directBase}/viewer/${botName ? `?bot=${encodeURIComponent(botName)}&layout=fpv` : "?layout=fpv"}`,
        directThirdPerson: `${directBase}/viewer/${botName ? `?bot=${encodeURIComponent(botName)}&layout=third` : "?layout=third"}`,
        portalRelative: `${portalPathBase}${query}`,
        portalEmbedRelative: `${portalPathBase}${embedQuery}`,
        portalAbsolute: `${this.config.portalPublicUrl}${portalPathBase}${embedQuery}`,
      },
      socketProtocol: {
        directPath: "/socket.io",
        portalProxyPath: "/apps/minecraft/socket.io",
        clientQuery: {
          bot: "Optional bot_name string (defaults to first active bot)",
          viewDistance: "Optional integer 2-8 (default 5)",
        },
        clientToServerEvents: ["select_bot"],
        serverToClientEvents: [
          "viewer_status",
          "bots_updated",
          "version",
          "position",
          "loadChunk",
          "unloadChunk",
          "blockUpdate",
          "entity",
        ],
      },
      note: "Live WebGL feed renders in browser with zero PNG files saved to disk.",
    };
  }

  close(): void {
    this.unsubSpawn?.();
    this.unsubDisconnect?.();
    for (const sub of this.clients.values()) {
      this.detachSub(sub);
    }
    this.clients.clear();
    if (this.io) {
      this.io.close();
    }
  }
}

async function sendChunkIfInRange(
  sub: ClientSubscription,
  bot: Bot,
  pos: Vec3,
  mcVersion: string,
  renderVersion: string,
  needsRemap: boolean,
  seq: number
): Promise<void> {
  if (sub.chunkLoadSeq !== seq || !bot.entity) return;
  const [botCx, botCz] = chunkCoordsOf(bot.entity.position);
  const chunkCx = Math.floor(pos.x / 16);
  const chunkCz = Math.floor(pos.z / 16);
  if (
    Math.abs(botCx - chunkCx) >= sub.viewDistance ||
    Math.abs(botCz - chunkCz) >= sub.viewDistance
  ) {
    return;
  }

  const worldPos = new Vec3(chunkCx * 16, 0, chunkCz * 16);
  const key = `${worldPos.x},${worldPos.z}`;
  if (sub.loadedChunks.has(key)) return;

  try {
    const column = await bot.world.getColumnAt(worldPos);
    if (!column || sub.chunkLoadSeq !== seq) return;
    const rawJson = column.toJson();
    const chunk = needsRemap ? remapChunkJson(rawJson, mcVersion, renderVersion) : rawJson;
    if (sub.chunkLoadSeq !== seq) return;
    sub.loadedChunks.add(key);
    sub.socket.emit("loadChunk", { x: worldPos.x, z: worldPos.z, chunk });
  } catch (err) {
    console.warn(`[viewer:${bot.username}] failed to serialize chunk (${worldPos.x},${worldPos.z}):`, err);
  }
}

async function loadChunksBatched(
  sub: ClientSubscription,
  bot: Bot,
  positions: Vec3[],
  mcVersion: string,
  renderVersion: string,
  needsRemap: boolean,
  seq: number,
  batchSize = 5
): Promise<void> {
  for (let i = 0; i < positions.length; i += batchSize) {
    if (sub.chunkLoadSeq !== seq) return;
    await Promise.all(
      positions
        .slice(i, i + batchSize)
        .map((p) => sendChunkIfInRange(sub, bot, p, mcVersion, renderVersion, needsRemap, seq))
    );
    await new Promise((r) => setTimeout(r, 0));
  }
}

async function syncChunksForPosition(
  sub: ClientSubscription,
  bot: Bot,
  mcVersion: string,
  renderVersion: string,
  needsRemap: boolean,
  seq: number
): Promise<void> {
  if (!bot.entity || sub.chunkLoadSeq !== seq) return;
  const [cx, cz] = chunkCoordsOf(bot.entity.position);
  if (sub.lastChunkPos && sub.lastChunkPos.cx === cx && sub.lastChunkPos.cz === cz) {
    return;
  }
  sub.lastChunkPos = { cx, cz };

  for (const key of Array.from(sub.loadedChunks)) {
    const [wxStr, wzStr] = key.split(",");
    const wx = Number.parseInt(wxStr, 10);
    const wz = Number.parseInt(wzStr, 10);
    const chunkCx = Math.floor(wx / 16);
    const chunkCz = Math.floor(wz / 16);
    if (
      Math.abs(cx - chunkCx) >= sub.viewDistance ||
      Math.abs(cz - chunkCz) >= sub.viewDistance
    ) {
      sub.loadedChunks.delete(key);
      sub.socket.emit("unloadChunk", { x: wx, z: wz });
    }
  }

  const missing = spiralChunkOffsets(sub.viewDistance)
    .map(([dx, dz]) => new Vec3((cx + dx) * 16, 0, (cz + dz) * 16))
    .filter((p) => !sub.loadedChunks.has(`${p.x},${p.z}`));

  if (missing.length > 0) {
    await loadChunksBatched(sub, bot, missing, mcVersion, renderVersion, needsRemap, seq);
  }
}
