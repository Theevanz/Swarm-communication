export interface MinecraftRoomLogPayload {
  room_id: string;
  group_id?: string | null;
  module?: "minecraft" | "system";
  source: "minecraft";
  category: "action" | "action_result" | "communication" | "status";
  event: string;
  agent?: string | null;
  summary: string;
  data?: Record<string, unknown>;
  timestamp?: string;
}

export interface MinecraftBotSnapshot {
  bot_name: string;
  position: { x: number; y: number; z: number } | null;
  health: number | null;
  food: number | null;
  gameMode: string | null;
  inventory_count: number;
  connected: boolean;
  last_action: string | null;
  updated_at: string;
}

export interface MinecraftSessionSnapshot {
  room_id: string;
  server: string;
  bots: MinecraftBotSnapshot[];
  action_count: number;
  blocks_placed: number;
  blocks_dug: number;
  updated_at: string;
}

/**
 * Non-blocking HTTP client that forwards Minecraft world actions, tool results,
 * bot lifecycle events, snapshots, and chat-bridge events to Core bulletin-mcp's
 * write-only room log endpoint.
 */
export class MinecraftRoomLogger {
  private readonly baseUrl: string;
  private pendingSnapshots = new Map<string, MinecraftSessionSnapshot>();
  private snapshotInFlight = new Set<string>();

  constructor(bulletinUrl: string) {
    this.baseUrl = bulletinUrl.replace(/\/+$/, "");
  }

  logEvent(payload: MinecraftRoomLogPayload): void {
    void fetch(`${this.baseUrl}/internal/logs/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        module: payload.module ?? "minecraft",
        timestamp: payload.timestamp ?? new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(1500),
    }).catch(() => {
      // Never block or crash Minecraft tool execution if logging endpoint is unreachable
    });
  }

  pushSnapshot(roomId: string, snapshot: MinecraftSessionSnapshot): void {
    const cleanRoomId = roomId.trim();
    if (!cleanRoomId || cleanRoomId === "default") return;
    this.pendingSnapshots.set(cleanRoomId, snapshot);
    if (this.snapshotInFlight.has(cleanRoomId)) return;
    void this.flushSnapshot(cleanRoomId);
  }

  private async flushSnapshot(roomId: string): Promise<void> {
    this.snapshotInFlight.add(roomId);
    try {
      while (this.pendingSnapshots.has(roomId)) {
        const snapshot = this.pendingSnapshots.get(roomId)!;
        this.pendingSnapshots.delete(roomId);
        await fetch(`${this.baseUrl}/internal/logs/snapshot`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_id: roomId,
            module: "minecraft",
            snapshot: snapshot as unknown as Record<string, unknown>,
            updated_at: snapshot.updated_at,
          }),
          signal: AbortSignal.timeout(2000),
        }).catch(() => {
          // Ignore transient snapshot persistence failure
        });
      }
    } finally {
      this.snapshotInFlight.delete(roomId);
    }
  }
}

/**
 * Tracks per-room Minecraft session state for lightweight static replay snapshots.
 */
export class MinecraftSessionTracker {
  private readonly rooms = new Map<
    string,
    {
      room_id: string;
      server: string;
      bots: Map<string, MinecraftBotSnapshot>;
      action_count: number;
      blocks_placed: number;
      blocks_dug: number;
      updated_at: string;
    }
  >();

  constructor(
    private readonly logger: MinecraftRoomLogger,
    private readonly serverLabel: string
  ) {}

  private ensureRoom(roomId: string) {
    let state = this.rooms.get(roomId);
    if (!state) {
      state = {
        room_id: roomId,
        server: this.serverLabel,
        bots: new Map(),
        action_count: 0,
        blocks_placed: 0,
        blocks_dug: 0,
        updated_at: new Date().toISOString(),
      };
      this.rooms.set(roomId, state);
    }
    return state;
  }

  private persist(roomId: string): void {
    if (!roomId || roomId === "default") return;
    const state = this.rooms.get(roomId);
    if (!state) return;
    state.updated_at = new Date().toISOString();
    this.logger.pushSnapshot(roomId, {
      room_id: state.room_id,
      server: state.server,
      bots: Array.from(state.bots.values()),
      action_count: state.action_count,
      blocks_placed: state.blocks_placed,
      blocks_dug: state.blocks_dug,
      updated_at: state.updated_at,
    });
  }

  recordBotSpawn(
    roomId: string,
    bot: {
      bot_name: string;
      position?: { x: number; y: number; z: number } | null;
      health?: number | null;
      food?: number | null;
      gameMode?: string | null;
    }
  ): void {
    if (!roomId || roomId === "default") return;
    const state = this.ensureRoom(roomId);
    const now = new Date().toISOString();
    const prev = state.bots.get(bot.bot_name);
    state.bots.set(bot.bot_name, {
      bot_name: bot.bot_name,
      position: bot.position ?? prev?.position ?? null,
      health: typeof bot.health === "number" ? bot.health : prev?.health ?? null,
      food: typeof bot.food === "number" ? bot.food : prev?.food ?? null,
      gameMode: typeof bot.gameMode === "string" ? bot.gameMode : prev?.gameMode ?? null,
      inventory_count: prev?.inventory_count ?? 0,
      connected: true,
      last_action: "spawn_bot",
      updated_at: now,
    });
    this.persist(roomId);
  }

  recordBotDisconnect(roomId: string, botName: string): void {
    if (!roomId || roomId === "default") return;
    const state = this.ensureRoom(roomId);
    const now = new Date().toISOString();
    const prev = state.bots.get(botName);
    state.bots.set(botName, {
      bot_name: botName,
      position: prev?.position ?? null,
      health: prev?.health ?? null,
      food: prev?.food ?? null,
      gameMode: prev?.gameMode ?? null,
      inventory_count: prev?.inventory_count ?? 0,
      connected: false,
      last_action: "disconnect_bot",
      updated_at: now,
    });
    this.persist(roomId);
  }

  recordToolResult(
    roomId: string,
    toolName: string,
    botName: string | null,
    result: unknown,
    ok: boolean
  ): void {
    if (!roomId || roomId === "default") return;
    const state = this.ensureRoom(roomId);
    const now = new Date().toISOString();
    state.action_count += 1;

    const r = result && typeof result === "object" ? (result as Record<string, unknown>) : null;
    if (ok && r) {
      if (toolName === "place_block" && r.placed !== false) state.blocks_placed += 1;
      if (toolName === "place_blocks" && typeof r.placed_count === "number") {
        state.blocks_placed += r.placed_count;
      } else if (toolName === "place_blocks" && Array.isArray(r.placed)) {
        state.blocks_placed += r.placed.length;
      }
      if (toolName === "fill_blocks" && typeof r.placed_count === "number") {
        state.blocks_placed += r.placed_count;
      } else if (toolName === "fill_blocks" && Array.isArray(r.placed)) {
        state.blocks_placed += r.placed.length;
      }
      if (toolName === "dig_block" && r.dug !== false) state.blocks_dug += 1;
      if (toolName === "collect_blocks" && typeof r.collected_count === "number") {
        state.blocks_dug += r.collected_count;
      } else if (toolName === "collect_blocks" && Array.isArray(r.collected)) {
        state.blocks_dug += r.collected.length;
      }
    }

    if (botName) {
      const prev = state.bots.get(botName);
      const posObj = r?.position && typeof r.position === "object"
        ? (r.position as { x?: unknown; y?: unknown; z?: unknown })
        : r?.final_position && typeof r.final_position === "object"
          ? (r.final_position as { x?: unknown; y?: unknown; z?: unknown })
          : null;
      const position =
        posObj &&
        typeof posObj.x === "number" &&
        typeof posObj.y === "number" &&
        typeof posObj.z === "number"
          ? { x: posObj.x, y: posObj.y, z: posObj.z }
          : prev?.position ?? null;
      const inventoryCount = Array.isArray(r?.inventory)
        ? r.inventory.length
        : prev?.inventory_count ?? 0;
      const connected =
        toolName === "disconnect_bot" ? false : prev?.connected ?? true;

      state.bots.set(botName, {
        bot_name: botName,
        position,
        health: typeof r?.health === "number" ? r.health : prev?.health ?? null,
        food: typeof r?.food === "number" ? r.food : prev?.food ?? null,
        gameMode: typeof r?.gameMode === "string" ? r.gameMode : prev?.gameMode ?? null,
        inventory_count: inventoryCount,
        connected,
        last_action: toolName,
        updated_at: now,
      });
    }

    this.persist(roomId);
  }

  syncBots(
    roomId: string,
    bots: Array<Record<string, unknown>>
  ): void {
    if (!roomId || roomId === "default") return;
    const state = this.ensureRoom(roomId);
    for (const b of bots) {
      const name = typeof b.bot_name === "string" ? b.bot_name : null;
      if (!name) continue;
      const pos =
        b.position && typeof b.position === "object"
          ? (b.position as { x: number; y: number; z: number })
          : null;
      const prev = state.bots.get(name);
      state.bots.set(name, {
        bot_name: name,
        position: pos ?? prev?.position ?? null,
        health: typeof b.health === "number" ? b.health : prev?.health ?? null,
        food: typeof b.food === "number" ? b.food : prev?.food ?? null,
        gameMode: typeof b.gameMode === "string" ? b.gameMode : prev?.gameMode ?? null,
        inventory_count: prev?.inventory_count ?? 0,
        connected: true,
        last_action: typeof b.busyAction === "string" ? b.busyAction : prev?.last_action ?? null,
        updated_at: new Date().toISOString(),
      });
    }
    this.persist(roomId);
  }
}
