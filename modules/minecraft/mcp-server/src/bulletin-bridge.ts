import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ServerConfig } from "./config.js";
import type { MinecraftRoomLogger } from "./room-logger.js";

export interface BulletinMessage {
  room_id: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp: string;
  reply_to_message_id: string | null;
}

export interface HumanChatEvent {
  username: string;
  message: string;
  whisper: boolean;
  targetBot: string;
}

export interface BulletinBridgeStatus {
  bulletinUrl: string;
  sseConnected: boolean;
  pinnedRoomId: string | null;
  activeRoomId: string | null;
  effectiveRoomId: string | null;
  forwardHumanChat: boolean;
  mirrorToChat: boolean;
  chatPrefix: string;
}

const SEEN_MESSAGE_ID_LIMIT = 1000;
const FORWARDED_KEY_TTL_MS = 5000;
const HUMAN_CHAT_DEDUPE_TTL_MS = 2000;
const SSE_RECONNECT_DELAY_MS = 2000;

function normalizePrefix(raw: string): string {
  if (raw.length > 0 && !/\s$/.test(raw)) {
    return `${raw} `;
  }
  return raw;
}

/**
 * Splits a bulletin message into word-boundary chat lines prefixed with `prefix`
 * (e.g. `[bulletin] `) so each line stays within Minecraft's chat length limit.
 */
export function chunkBulletinChat(
  text: string,
  prefix: string,
  maxLen = 240,
  maxChunks = 4
): string[] {
  const collapsed = text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!collapsed) return [];

  const effectivePrefix = normalizePrefix(prefix);
  const bodyMax = Math.max(20, maxLen - effectivePrefix.length);

  if (collapsed.length <= bodyMax) {
    return [`${effectivePrefix}${collapsed}`];
  }

  const chunks: string[] = [];
  let remaining = collapsed;

  while (remaining.length > 0 && chunks.length < maxChunks) {
    const isLastAllowed = chunks.length === maxChunks - 1;
    if (remaining.length <= bodyMax) {
      chunks.push(`${effectivePrefix}${remaining}`);
      remaining = "";
      break;
    }

    if (isLastAllowed) {
      const sliceLimit = Math.max(1, bodyMax - 3);
      let cut = remaining.lastIndexOf(" ", sliceLimit);
      if (cut < Math.floor(sliceLimit * 0.4)) {
        cut = sliceLimit;
      }
      const part = remaining.slice(0, cut).trimEnd();
      chunks.push(`${effectivePrefix}${part}...`);
      remaining = "";
      break;
    }

    let cut = remaining.lastIndexOf(" ", bodyMax);
    if (cut < Math.floor(bodyMax * 0.4)) {
      cut = bodyMax;
    }
    const part = remaining.slice(0, cut).trimEnd();
    chunks.push(`${effectivePrefix}${part}`);
    remaining = remaining.slice(cut).trimStart();
  }

  return chunks;
}

/**
 * Bridges Core `bulletin-mcp` (`:3000`) and Minecraft chat:
 * - Subscribes to public SSE `/admin/messages/stream` and mirrors room posts into MC chat.
 * - Forwards human in-game chat/whispers into the active/pinned bulletin room via MCP `post_message`.
 */
export class BulletinBridge {
  private readonly bulletinUrl: string;
  private readonly onMirrorMessage: (msg: BulletinMessage, chatPrefix: string) => Promise<void> | void;
  private readonly roomLogger?: MinecraftRoomLogger;

  private pinnedRoomId: string | null;
  private activeRoomId: string | null = null;
  private sseConnected = false;
  private forwardHumanChatEnabled: boolean;
  private mirrorToChatEnabled: boolean;
  private chatPrefix: string;

  private readonly seenMessageIds = new Set<string>();
  private readonly recentForwardedKeys = new Map<string, number>();
  private readonly humanChatDedupe = new Map<string, number>();

  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;
  private sseAbort: AbortController | null = null;

  constructor(
    config: ServerConfig,
    onMirrorMessage: (msg: BulletinMessage, chatPrefix: string) => Promise<void> | void,
    roomLogger?: MinecraftRoomLogger
  ) {
    this.bulletinUrl = config.bulletinUrl.replace(/\/+$/, "");
    this.onMirrorMessage = onMirrorMessage;
    this.roomLogger = roomLogger;
    this.pinnedRoomId = config.bulletinRoomId ?? null;
    this.forwardHumanChatEnabled = config.forwardHumanChat;
    this.mirrorToChatEnabled = config.mirrorBulletinToChat;
    this.chatPrefix = normalizePrefix(config.bulletinChatPrefix);
  }

  private rememberMessageId(messageId: string): void {
    if (!messageId) return;
    if (this.seenMessageIds.has(messageId)) return;
    this.seenMessageIds.add(messageId);
    while (this.seenMessageIds.size > SEEN_MESSAGE_ID_LIMIT) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest === undefined) break;
      this.seenMessageIds.delete(oldest);
    }
  }

  private pruneExpired(map: Map<string, number>, now: number): void {
    for (const [key, expiresAt] of map.entries()) {
      if (expiresAt <= now) {
        map.delete(key);
      }
    }
  }

  private getEffectiveRoomId(): string | null {
    return this.pinnedRoomId ?? this.activeRoomId;
  }

  private async ensureMcpClient(): Promise<Client> {
    if (this.client) return this.client;
    const client = new Client({ name: "minecraft-bulletin-bridge", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${this.bulletinUrl}/mcp`));
    await client.connect(transport);
    this.client = client;
    this.transport = transport;
    return client;
  }

  private async postMessageToBulletin(args: {
    sender: string;
    text: string;
    room_id?: string;
  }): Promise<void> {
    try {
      const client = await this.ensureMcpClient();
      const res = await client.callTool({ name: "post_message", arguments: args });
      if (res.isError) {
        const textItem = Array.isArray(res.content)
          ? res.content.find((c) => c.type === "text")
          : undefined;
        throw new Error(textItem && "text" in textItem ? String(textItem.text) : "post_message error");
      }
    } catch {
      await this.client?.close().catch(() => undefined);
      this.client = null;
      this.transport = null;
      const reconnected = await this.ensureMcpClient();
      const res = await reconnected.callTool({ name: "post_message", arguments: args });
      if (res.isError) {
        const textItem = Array.isArray(res.content)
          ? res.content.find((c) => c.type === "text")
          : undefined;
        throw new Error(textItem && "text" in textItem ? String(textItem.text) : "post_message error");
      }
    }
  }

  start(): void {
    if (this.sseAbort) return;
    const controller = new AbortController();
    this.sseAbort = controller;

    const pump = async () => {
      while (!controller.signal.aborted) {
        try {
          const res = await fetch(`${this.bulletinUrl}/admin/messages/stream`, {
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            this.sseConnected = false;
            await new Promise((r) => setTimeout(r, SSE_RECONNECT_DELAY_MS));
            continue;
          }

          this.sseConnected = true;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() ?? "";

            for (const chunk of chunks) {
              const lines = chunk.split("\n");
              let eventName = "";
              const dataLines: string[] = [];
              for (const line of lines) {
                if (line.startsWith("event:")) {
                  eventName = line.slice(6).trim();
                } else if (line.startsWith("data:")) {
                  dataLines.push(line.slice(5).trimStart());
                }
              }
              const dataPayload = dataLines.join("\n").trim();
              if (!eventName || !dataPayload) continue;
              await this.handleSseEvent(eventName, dataPayload);
            }
          }
        } catch (err) {
          if (!controller.signal.aborted) {
            console.warn(
              `[bulletin-bridge] SSE connection lost (${err instanceof Error ? err.message : String(err)}); retrying...`
            );
          }
        } finally {
          this.sseConnected = false;
        }

        if (!controller.signal.aborted) {
          await new Promise((r) => setTimeout(r, SSE_RECONNECT_DELAY_MS));
        }
      }
    };

    void pump();
  }

  private async handleSseEvent(eventName: string, dataPayload: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataPayload);
    } catch {
      return;
    }

    if (eventName === "snapshot" && parsed && typeof parsed === "object") {
      const snap = parsed as {
        active_room_id?: string;
        info?: { room_id?: string };
        messages?: Array<{ message_id?: string }>;
      };
      this.activeRoomId = snap.active_room_id ?? snap.info?.room_id ?? this.activeRoomId;
      if (Array.isArray(snap.messages)) {
        for (const msg of snap.messages) {
          if (typeof msg?.message_id === "string") {
            this.rememberMessageId(msg.message_id);
          }
        }
      }
      return;
    }

    if ((eventName === "room_created" || eventName === "reset") && parsed && typeof parsed === "object") {
      const info = parsed as { room_id?: string; module?: string };
      if (info.module && info.module !== "minecraft" && info.module !== "system") {
        return;
      }
      if (typeof info.room_id === "string" && info.room_id.trim()) {
        this.activeRoomId = info.room_id.trim();
      }
      return;
    }

    if (eventName === "message" && parsed && typeof parsed === "object") {
      const msg = parsed as BulletinMessage;
      if (typeof msg.message_id !== "string" || this.seenMessageIds.has(msg.message_id)) {
        return;
      }
      this.rememberMessageId(msg.message_id);

      const effectiveRoomId = this.getEffectiveRoomId();
      if (effectiveRoomId && msg.room_id !== effectiveRoomId) {
        return;
      }

      if (!this.mirrorToChatEnabled) {
        return;
      }

      const now = Date.now();
      this.pruneExpired(this.recentForwardedKeys, now);
      const forwardKey = `${msg.sender.trim().toLowerCase()}|${msg.text.trim()}`;
      if (this.recentForwardedKeys.has(forwardKey)) {
        return;
      }

      try {
        await this.onMirrorMessage(msg, this.chatPrefix);
        this.roomLogger?.logEvent({
          room_id: msg.room_id,
          source: "minecraft",
          category: "communication",
          event: "mc_chat_mirrored",
          agent: msg.sender,
          summary: `Mirrored ${msg.sender} to MC chat: ${msg.text.slice(0, 100)}`,
          data: {
            message_id: msg.message_id,
            sender: msg.sender,
            text: msg.text,
            chat_prefix: this.chatPrefix,
          },
        });
      } catch (err) {
        console.warn(
          `[bulletin-bridge] Failed to mirror message ${msg.message_id}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
  }

  async forwardHumanChat(event: HumanChatEvent): Promise<void> {
    if (!this.forwardHumanChatEnabled) return;

    const cleanMsg = event.message.trim();
    if (!cleanMsg) return;

    const now = Date.now();
    this.pruneExpired(this.humanChatDedupe, now);
    const dedupeKey = `${
      event.whisper ? `w:${event.targetBot.trim().toLowerCase()}` : "p"
    }|${event.username.trim().toLowerCase()}|${cleanMsg}`;

    if (this.humanChatDedupe.has(dedupeKey)) {
      return;
    }
    this.humanChatDedupe.set(dedupeKey, now + HUMAN_CHAT_DEDUPE_TTL_MS);

    const text = event.whisper ? `[whisper to ${event.targetBot}] ${cleanMsg}` : cleanMsg;

    // Record before posting so the resulting SSE event cannot race ahead and echo back.
    this.pruneExpired(this.recentForwardedKeys, now);
    this.recentForwardedKeys.set(
      `${event.username.trim().toLowerCase()}|${text.trim()}`,
      now + FORWARDED_KEY_TTL_MS
    );

    const targetRoomId = this.getEffectiveRoomId() ?? undefined;
    try {
      await this.postMessageToBulletin({
        sender: event.username.trim(),
        text,
        ...(targetRoomId ? { room_id: targetRoomId } : {}),
      });
      this.roomLogger?.logEvent({
        room_id: targetRoomId ?? "default",
        source: "minecraft",
        category: "communication",
        event: "mc_human_chat_forwarded",
        agent: null,
        summary: `Forwarded MC ${event.whisper ? "whisper" : "chat"} from ${event.username.trim()}: ${cleanMsg.slice(0, 100)}`,
        data: {
          username: event.username.trim(),
          message: cleanMsg,
          whisper: event.whisper,
          target_bot: event.targetBot,
        },
      });
    } catch (err) {
      console.warn(
        `[bulletin-bridge] Failed to forward human chat from "${event.username}": ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  private async tagRoomAsMinecraft(roomId: string): Promise<void> {
    await fetch(`${this.bulletinUrl}/api/rooms/${encodeURIComponent(roomId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ module: "minecraft", agent: "minecraft-mcp-server" }),
    }).catch(() => undefined);
  }

  bindRoom(opts: {
    room_id?: string | null;
    forward_human_chat?: boolean;
    mirror_to_chat?: boolean;
    chat_prefix?: string;
  }): BulletinBridgeStatus {
    if (opts.room_id !== undefined) {
      this.pinnedRoomId = opts.room_id?.trim() || null;
      if (this.pinnedRoomId) {
        void this.tagRoomAsMinecraft(this.pinnedRoomId);
      }
    }
    if (opts.forward_human_chat !== undefined) {
      this.forwardHumanChatEnabled = opts.forward_human_chat;
    }
    if (opts.mirror_to_chat !== undefined) {
      this.mirrorToChatEnabled = opts.mirror_to_chat;
    }
    if (opts.chat_prefix !== undefined) {
      this.chatPrefix = normalizePrefix(opts.chat_prefix);
    }
    return this.getStatus();
  }

  getStatus(): BulletinBridgeStatus {
    return {
      bulletinUrl: this.bulletinUrl,
      sseConnected: this.sseConnected,
      pinnedRoomId: this.pinnedRoomId,
      activeRoomId: this.activeRoomId,
      effectiveRoomId: this.getEffectiveRoomId(),
      forwardHumanChat: this.forwardHumanChatEnabled,
      mirrorToChat: this.mirrorToChatEnabled,
      chatPrefix: this.chatPrefix,
    };
  }

  async close(): Promise<void> {
    this.sseAbort?.abort();
    this.sseAbort = null;
    this.sseConnected = false;
    await this.client?.close().catch(() => undefined);
    this.client = null;
    this.transport = null;
  }
}
