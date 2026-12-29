import mineflayer, { type Bot } from "mineflayer";
import pathfinderPkg from "mineflayer-pathfinder";
import { chunkBulletinChat, type HumanChatEvent } from "./bulletin-bridge.js";
import type { ServerConfig } from "./config.js";
import { type BotEntry, ToolError } from "./types.js";

const { pathfinder, Movements } = pathfinderPkg;

const BOT_NAME_REGEX = /^[a-zA-Z0-9_]{3,16}$/;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatKickReason(reason: unknown): string {
  if (typeof reason === "string") {
    return reason;
  }
  if (reason && typeof reason === "object") {
    try {
      return JSON.stringify(reason);
    } catch {
      return String(reason);
    }
  }
  return String(reason ?? "unknown");
}

export function formatPosition(pos: { x: number; y: number; z: number }): {
  x: number;
  y: number;
  z: number;
} {
  return {
    x: round1(pos.x),
    y: round1(pos.y),
    z: round1(pos.z),
  };
}

/**
 * Shared registry of active Mineflayer bots across all Streamable HTTP sessions.
 */
export class BotManager {
  private readonly bots = new Map<string, BotEntry>();
  private readonly lastDisconnect = new Map<string, { reason: string; at: string }>();
  private readonly spawnListeners = new Set<(entry: BotEntry) => void>();
  private readonly disconnectListeners = new Set<(botName: string, reason: string) => void>();
  private humanChatHandler?: (event: HumanChatEvent) => void;

  constructor(readonly config: ServerConfig) {}

  setHumanChatHandler(handler: (event: HumanChatEvent) => void): void {
    this.humanChatHandler = handler;
  }

  onBotSpawn(listener: (entry: BotEntry) => void): () => void {
    this.spawnListeners.add(listener);
    return () => {
      this.spawnListeners.delete(listener);
    };
  }

  onBotDisconnect(listener: (botName: string, reason: string) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  private emitBotSpawn(entry: BotEntry): void {
    for (const listener of this.spawnListeners) {
      try {
        listener(entry);
      } catch (err) {
        console.error(`[bot:${entry.name}] spawn listener error:`, err);
      }
    }
  }

  private emitBotDisconnect(botName: string, reason: string): void {
    for (const listener of this.disconnectListeners) {
      try {
        listener(botName, reason);
      } catch (err) {
        console.error(`[bot:${botName}] disconnect listener error:`, err);
      }
    }
  }

  getAllBotEntries(): BotEntry[] {
    return Array.from(this.bots.values());
  }

  getBotByCaseInsensitiveName(name: string): BotEntry | undefined {
    const target = name.trim().toLowerCase();
    for (const entry of this.bots.values()) {
      if (entry.name.toLowerCase() === target) {
        return entry;
      }
    }
    return undefined;
  }

  validateBotName(name: string): string {
    const trimmed = name.trim();
    if (!BOT_NAME_REGEX.test(trimmed)) {
      throw new ToolError(
        `Invalid bot_name "${name}".`,
        "Use 3-16 characters containing only letters, numbers, and underscores (e.g., bot_1, mason, roofer)."
      );
    }
    return trimmed;
  }

  hasBot(username: string): boolean {
    return this.getBotByCaseInsensitiveName(username) !== undefined;
  }

  private shouldIgnoreInGameChat(username: string, message: string): boolean {
    const cleanUser = username?.trim();
    if (!cleanUser || cleanUser === "Server") {
      return true;
    }
    if (this.hasBot(cleanUser)) {
      return true;
    }
    const trimmed = message.trimStart();
    if (trimmed.startsWith("[bulletin]")) {
      return true;
    }
    const configuredPrefix = this.config.bulletinChatPrefix.trim();
    if (configuredPrefix && trimmed.startsWith(configuredPrefix)) {
      return true;
    }
    return false;
  }

  getBotEntry(botName: string): BotEntry {
    const name = this.validateBotName(botName);
    const entry = this.bots.get(name);
    if (!entry) {
      const prior = this.lastDisconnect.get(name);
      const priorNote = prior ? ` Last disconnect at ${prior.at}: ${prior.reason}` : "";
      throw new ToolError(
        `Bot "${name}" is not currently connected.${priorNote}`,
        `Call spawn_bot({ bot_name: "${name}" }) first before issuing actions.`
      );
    }
    return entry;
  }

  async withActionLock<T>(
    botName: string,
    actionName: string,
    fn: (entry: BotEntry) => Promise<T>
  ): Promise<T> {
    const entry = this.getBotEntry(botName);
    if (entry.busyAction) {
      throw new ToolError(
        `Bot "${entry.name}" is busy executing "${entry.busyAction}".`,
        `Wait for "${entry.busyAction}" to finish before issuing another movement or block action for "${entry.name}".`
      );
    }

    entry.busyAction = actionName;
    try {
      return await fn(entry);
    } finally {
      entry.busyAction = null;
    }
  }

  async spawnBot(
    botName: string,
    overrides?: { host?: string; port?: number }
  ): Promise<Record<string, unknown>> {
    const name = this.validateBotName(botName);
    const existing = this.bots.get(name);
    if (existing) {
      return {
        bot_name: name,
        status: "already_connected",
        host: existing.host,
        port: existing.port,
        version: existing.bot.version,
        position: formatPosition(existing.bot.entity.position),
        health: existing.bot.health,
        food: existing.bot.food,
        gameMode: existing.bot.game.gameMode,
      };
    }

    const host = overrides?.host?.trim() || this.config.mcHost;
    const port = overrides?.port ?? this.config.mcPort;

    const bot = mineflayer.createBot({
      host,
      port,
      username: name,
      auth: this.config.mcAuth,
      version: this.config.mcVersion ?? (false as unknown as string),
      hideErrors: false,
    });

    // Prevent unhandled EventEmitter errors from crashing the shared MCP process.
    bot.on("error", (err) => {
      console.error(`[bot:${name}] error:`, err.message);
    });

    bot.loadPlugin(pathfinder);

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        bot.removeListener("spawn", onSpawn);
        bot.removeListener("error", onError);
        bot.removeListener("kicked", onKicked);
        bot.removeListener("end", onEnd);
      };

      const fail = (message: string, hint: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          bot.end();
        } catch {
          // Ignore cleanup errors on failed startup.
        }
        reject(new ToolError(message, hint, { bot_name: name, host, port }));
      };

      const onSpawn = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const onError = (err: Error) => {
        fail(
          `Failed to connect bot "${name}" to ${host}:${port}: ${err.message}`,
          `Verify the Minecraft server is running at ${host}:${port}, offline-mode is enabled (or MC_AUTH matches), and the server version is supported (set MC_VERSION if auto-detection fails).`
        );
      };

      const onKicked = (reason: unknown) => {
        const formatted = formatKickReason(reason);
        fail(
          `Bot "${name}" was kicked during join: ${formatted}`,
          "Check server whitelist, offline-mode setting, max-players limit, or duplicate username."
        );
      };

      const onEnd = (reason: string) => {
        fail(
          `Connection closed before "${name}" spawned: ${reason || "unknown"}`,
          `Verify ${host}:${port} is reachable and speaks a compatible Minecraft protocol version.`
        );
      };

      const timer = setTimeout(() => {
        fail(
          `Timed out after ${this.config.spawnTimeoutMs}ms waiting for "${name}" to spawn at ${host}:${port}.`,
          `Check that ${host}:${port} is reachable and responsive, or increase SPAWN_TIMEOUT_MS.`
        );
      }, this.config.spawnTimeoutMs);

      bot.once("spawn", onSpawn);
      bot.on("error", onError);
      bot.on("kicked", onKicked);
      bot.on("end", onEnd);
    });

    const movements = new Movements(bot);
    movements.canDig = false;
    movements.allowSprinting = true;
    bot.pathfinder.setMovements(movements);

    const entry: BotEntry = {
      bot,
      name,
      host,
      port,
      spawnedAt: new Date().toISOString(),
      busyAction: null,
    };

    this.lastDisconnect.delete(name);
    this.bots.set(name, entry);

    bot.on("chat", (username, message) => {
      if (this.shouldIgnoreInGameChat(username, message)) return;
      this.humanChatHandler?.({ username, message, whisper: false, targetBot: name });
    });

    bot.on("whisper", (username, message) => {
      if (this.shouldIgnoreInGameChat(username, message)) return;
      this.humanChatHandler?.({ username, message, whisper: true, targetBot: name });
    });

    bot.on("kicked", (reason) => {
      const formatted = formatKickReason(reason);
      const fullReason = `kicked: ${formatted}`;
      this.lastDisconnect.set(name, {
        reason: fullReason,
        at: new Date().toISOString(),
      });
      if (this.bots.delete(name)) {
        this.emitBotDisconnect(name, fullReason);
      }
      console.warn(`[bot:${name}] kicked: ${formatted}`);
    });

    bot.on("end", (reason) => {
      const endReason = reason || "connection ended";
      if (!this.lastDisconnect.has(name)) {
        this.lastDisconnect.set(name, {
          reason: endReason,
          at: new Date().toISOString(),
        });
      }
      if (this.bots.delete(name)) {
        this.emitBotDisconnect(name, endReason);
      }
      console.log(`[bot:${name}] disconnected (${reason || "end"})`);
    });

    this.emitBotSpawn(entry);

    return {
      bot_name: name,
      status: "spawned",
      host,
      port,
      version: bot.version,
      position: formatPosition(bot.entity.position),
      health: bot.health,
      food: bot.food,
      gameMode: bot.game.gameMode,
    };
  }

  disconnectBot(botName: string): Record<string, unknown> {
    const name = this.validateBotName(botName);
    const entry = this.bots.get(name);
    if (!entry) {
      return {
        bot_name: name,
        status: "not_connected",
      };
    }

    try {
      entry.bot.pathfinder.stop();
    } catch {
      // Ignore pathfinder stop errors during teardown.
    }

    this.lastDisconnect.set(name, {
      reason: "disconnected by tool",
      at: new Date().toISOString(),
    });
    this.bots.delete(name);
    this.emitBotDisconnect(name, "disconnected by tool");

    try {
      entry.bot.quit("Disconnected via MCP");
    } catch {
      try {
        entry.bot.end();
      } catch {
        // Ignore teardown errors.
      }
    }

    return {
      bot_name: name,
      status: "disconnected",
    };
  }

  async mirrorBulletinMessage(sender: string, text: string, prefix: string): Promise<boolean> {
    const entry = this.getBotByCaseInsensitiveName(sender);
    if (!entry) {
      return false;
    }

    const lines = chunkBulletinChat(text, prefix, 240, 4);
    for (let i = 0; i < lines.length; i++) {
      entry.bot.chat(lines[i]);
      if (i < lines.length - 1) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    return true;
  }

  listBots(): Array<Record<string, unknown>> {
    const result: Array<Record<string, unknown>> = [];
    for (const entry of this.bots.values()) {
      result.push({
        bot_name: entry.name,
        host: entry.host,
        port: entry.port,
        version: entry.bot.version,
        entityId: entry.bot.entity?.id ?? null,
        position: entry.bot.entity ? formatPosition(entry.bot.entity.position) : null,
        yaw: entry.bot.entity?.yaw ?? null,
        pitch: entry.bot.entity?.pitch ?? null,
        health: entry.bot.health,
        food: entry.bot.food,
        gameMode: entry.bot.game?.gameMode ?? null,
        busyAction: entry.busyAction,
        spawnedAt: entry.spawnedAt,
      });
    }
    return result;
  }

  disconnectAll(): void {
    for (const name of Array.from(this.bots.keys())) {
      this.disconnectBot(name);
    }
  }
}
