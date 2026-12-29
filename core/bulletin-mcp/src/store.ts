import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Response } from "express";
import { RoomLogManager } from "./roomLogger.js";
import {
  type AgentActivityEvent,
  type BulletinAction,
  type BulletinEvent,
  type BulletinMessage,
  type ModuleType,
  type PortalRoomInfo,
  type RoomInfo,
  type RoomStatus,
  RoomError,
  type WaitForMessagesResult,
} from "./types.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// Resolves to repo root `logs/bulletin/` from both `src/` and `dist/`
const DEFAULT_LOG_DIR = path.resolve(THIS_DIR, "../../../logs/bulletin");
const MAX_EVENTS_IN_MEMORY = 5000;

interface MessageWaiter {
  sinceMessageId?: string;
  ignoreSender?: string;
  resolve: (result: WaitForMessagesResult) => void;
  timer: NodeJS.Timeout;
}

interface RoomState {
  room_id: string;
  name: string;
  topic: string;
  member_names: string[];
  messages: BulletinMessage[];
  seq: number;
  created_at: string;
  last_activity_at: string;
  archived_at: string | null;
  module: ModuleType;
  status: RoomStatus;
  parent_group: string | null;
  waiters: Set<MessageWaiter>;
}

export interface CreateRoomOptions {
  name?: string;
  group_name?: string;
  topic?: string;
  member_names?: string[];
  room_id?: string;
  module?: ModuleType;
  parent_group?: string;
  agent?: string;
}

export interface UpdateRoomOptions {
  module?: ModuleType;
  status?: RoomStatus;
  name?: string;
  topic?: string;
  parent_group?: string | null;
  agent?: string;
}

export interface WaitForMessagesOptions {
  roomId?: string;
  sinceMessageId?: string;
  timeoutMs?: number;
  ignoreSender?: string;
}

export interface BulletinStoreOptions {
  logDir?: string | null;
  logFilePath?: string | null;
  roomsLogDir?: string | null;
  inboxDir?: string | null;
  hydrateFromLog?: boolean;
}

export interface EventQueryFilters {
  roomId?: string;
  module?: string;
  action?: string;
  q?: string;
  limit?: number;
}

const KAREN_HINT_NAMES = new Set(["karen", "deborah", "brenda", "susan", "linda"]);

export function inferModule(
  roomId: string,
  name: string,
  topic: string,
  memberNames: string[]
): ModuleType {
  const cleanId = roomId.trim().toLowerCase();
  if (cleanId === "default") return "system";
  if (cleanId.startsWith("gis-")) return "graph";

  const haystack = `${roomId} ${name} ${topic}`.toLowerCase();
  if (/(minecraft|mineflayer|voxel|wool|obsidian|pickaxe|creeper|mc-build|hut|heart build)/i.test(haystack)) {
    return "minecraft";
  }
  if (
    /(karen|community board|neighborhood|blender|hoa|flat earth|refund|wind chime)/i.test(haystack) ||
    memberNames.some((m) => KAREN_HINT_NAMES.has(m.trim().toLowerCase()))
  ) {
    return "karen";
  }
  return "system";
}

function slugifyName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  return slug || "room";
}

function toRoomInfo(room: RoomState): RoomInfo {
  return {
    room_id: room.room_id,
    name: room.name,
    group_name: room.name,
    topic: room.topic,
    member_names: [...room.member_names],
    message_count: room.messages.length,
    created_at: room.created_at,
    module: room.module,
    status: room.status,
    last_activity_at: room.last_activity_at,
    archived_at: room.archived_at,
    parent_group: room.parent_group,
  };
}

function toPortalRoomInfo(room: RoomState): PortalRoomInfo {
  return {
    ...toRoomInfo(room),
    recent_messages: room.messages.slice(-3).map((m) => ({ ...m })),
  };
}

function truncateText(text: string, maxLen = 140): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function resolveLogPaths(options: BulletinStoreOptions): {
  logDir: string | null;
  logFilePath: string | null;
} {
  const envFile = process.env.BULLETIN_LOG_FILE?.trim();
  const envDir = process.env.BULLETIN_LOG_DIR?.trim();

  if (options.logFilePath === null || envFile === "none" || envFile === "false") {
    return { logDir: null, logFilePath: null };
  }

  let logDir: string | null;
  if (options.logDir !== undefined) {
    logDir = options.logDir;
  } else if (envDir === "none" || envDir === "false") {
    logDir = null;
  } else if (envDir) {
    logDir = path.isAbsolute(envDir) ? envDir : path.resolve(process.cwd(), envDir);
  } else {
    logDir = DEFAULT_LOG_DIR;
  }

  let logFilePath: string | null;
  if (options.logFilePath !== undefined) {
    logFilePath = options.logFilePath;
  } else if (envFile) {
    logFilePath = path.isAbsolute(envFile) ? envFile : path.resolve(process.cwd(), envFile);
  } else {
    logFilePath = logDir ? path.join(logDir, "events.jsonl") : null;
  }

  return { logDir, logFilePath };
}

/**
 * In-memory multi-room bulletin store with structured JSONL event logging and portal SSE streaming.
 * Preserves every room independently by room_id and stores only public metadata and messages.
 */
export class BulletinRoomStore {
  private rooms = new Map<string, RoomState>();
  private activeRoomId: string;
  private roomSeq = 0;
  private sseClients = new Set<Response>();
  private portalSseClients = new Set<Response>();
  private events: BulletinEvent[] = [];
  private eventSeq = 0;
  private readonly logDir: string | null;
  private readonly logFilePath: string | null;
  private readonly roomLogger: RoomLogManager;
  private logDirReady = false;

  constructor(
    initialRoomName = "Lobby",
    initialMembers: string[] = [],
    options: BulletinStoreOptions = {}
  ) {
    const resolved = resolveLogPaths(options);
    this.logDir = resolved.logDir;
    this.logFilePath = resolved.logFilePath;
    this.roomLogger = new RoomLogManager({
      roomsLogDir: options.roomsLogDir,
      inboxDir: options.inboxDir,
      bulletinLogDir: options.logDir,
      bulletinLogFilePath: options.logFilePath,
    });
    const now = new Date().toISOString();
    const defaultRoom: RoomState = {
      room_id: "default",
      name: initialRoomName.trim() || "Lobby",
      topic: "Shared system bulletin channel",
      member_names: Array.from(new Set(initialMembers.map((n) => n.trim()).filter(Boolean))),
      messages: [],
      seq: 0,
      created_at: now,
      last_activity_at: now,
      archived_at: null,
      module: "system",
      status: "active",
      parent_group: null,
      waiters: new Set(),
    };
    this.rooms.set(defaultRoom.room_id, defaultRoom);
    this.activeRoomId = defaultRoom.room_id;

    const shouldHydrate =
      options.hydrateFromLog ?? process.env.BULLETIN_HYDRATE_LOG !== "0";
    if (shouldHydrate && this.logFilePath) {
      this.hydrateFromJsonl(this.logFilePath);
    }
  }

  getLogDir(): string | null {
    return this.logDir;
  }

  getLogFilePath(): string | null {
    return this.logFilePath;
  }

  getRoomLogger(): RoomLogManager {
    return this.roomLogger;
  }

  getRoomsLogDir(): string | null {
    return this.roomLogger.getRoomsLogDir();
  }

  getLogInboxDir(): string | null {
    return this.roomLogger.getInboxDir();
  }

  getEventCount(): number {
    return this.events.length;
  }

  private hydrateFromJsonl(filePath: string): void {
    if (!fs.existsSync(filePath)) return;
    let content = "";
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      return;
    }
    const lines = content.split("\n").filter((l) => l.trim().length > 0);
    for (const line of lines) {
      let ev: BulletinEvent;
      try {
        ev = JSON.parse(line) as BulletinEvent;
      } catch {
        continue;
      }
      if (!ev || typeof ev.roomId !== "string" || typeof ev.action !== "string") continue;

      if (typeof ev.seq === "number" && ev.seq > this.eventSeq) {
        this.eventSeq = ev.seq;
      } else {
        this.eventSeq += 1;
      }
      this.pushMemoryEvent(ev);

      if (ev.roomId === "default") continue;

      let room = this.rooms.get(ev.roomId);
      if (!room) {
        const input = (ev.payload?.input ?? {}) as Record<string, unknown>;
        const output = (ev.payload?.output ?? {}) as Record<string, unknown>;
        const members = Array.isArray(output.member_names)
          ? (output.member_names as string[])
          : Array.isArray(input.member_names)
            ? (input.member_names as string[])
            : [];
        const topic =
          typeof output.topic === "string"
            ? output.topic
            : typeof input.topic === "string"
              ? input.topic
              : "";
        const parentGroup =
          typeof output.parent_group === "string"
            ? output.parent_group
            : typeof input.parent_group === "string"
              ? input.parent_group
              : null;
        const resolvedMod = ev.module || inferModule(ev.roomId, ev.roomName || "", topic, members);
        room = {
          room_id: ev.roomId,
          name: ev.roomName || ev.roomId,
          topic,
          member_names: [...members],
          messages: [],
          seq: 0,
          created_at: ev.timestamp,
          last_activity_at: ev.timestamp,
          // Historical rooms from prior server runs start archived in the left rail
          archived_at: ev.timestamp,
          module: resolvedMod,
          status: "archived",
          parent_group: parentGroup,
          waiters: new Set(),
        };
        this.rooms.set(ev.roomId, room);
      }

      room.last_activity_at = ev.timestamp;
      if (ev.module && ev.module !== "system" && ev.module !== room.module) {
        room.module = ev.module;
      }

      if (ev.action === "POST") {
        const msg = (ev.payload?.output ?? null) as BulletinMessage | null;
        if (msg && typeof msg.message_id === "string" && !room.messages.some((m) => m.message_id === msg.message_id)) {
          room.messages.push(msg);
          room.seq = Math.max(room.seq, room.messages.length);
          if (msg.sender && !room.member_names.includes(msg.sender) && msg.sender !== "You") {
            room.member_names.push(msg.sender);
          }
        }
      } else if (ev.action === "ROOM_UPDATE") {
        const patch = (ev.payload?.patch ?? {}) as Record<string, unknown>;
        if (typeof patch.name === "string") room.name = patch.name;
        if (typeof patch.topic === "string") room.topic = patch.topic;
        if (typeof patch.module === "string") room.module = patch.module as ModuleType;
      }
    }
  }

  private pushMemoryEvent(ev: BulletinEvent): void {
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS_IN_MEMORY) {
      this.events.splice(0, this.events.length - MAX_EVENTS_IN_MEMORY);
    }
  }

  private appendEventToDisk(ev: BulletinEvent): void {
    const line = `${JSON.stringify(ev)}\n`;
    if (this.logFilePath) {
      try {
        if (!this.logDirReady) {
          fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
          this.logDirReady = true;
        }
        fs.appendFileSync(this.logFilePath, line, "utf8");
      } catch (err) {
        console.error("[bulletin-mcp] Failed to append master JSONL event:", err);
      }
    }
  }

  private recordEvent(params: {
    room: RoomState;
    action: BulletinAction;
    agent: string;
    summary: string;
    payload: Record<string, unknown>;
    roomLogEvent?: string;
    roomLogAgent?: string | null;
    roomLogData?: Record<string, unknown>;
  }): BulletinEvent {
    this.eventSeq += 1;
    const now = new Date().toISOString();
    const ev: BulletinEvent = {
      id: `evt_${String(this.eventSeq).padStart(6, "0")}`,
      seq: this.eventSeq,
      timestamp: now,
      roomId: params.room.room_id,
      roomName: params.room.name,
      module: params.room.module,
      roomStatus: params.room.status,
      action: params.action,
      agent: params.agent.trim() || "system",
      summary: params.summary,
      payload: params.payload,
    };
    this.pushMemoryEvent(ev);
    this.appendEventToDisk(ev);
    this.roomLogger.log({
      room_id: params.room.room_id,
      group_id: params.room.parent_group,
      module: params.room.module,
      source: "bulletin",
      category: "bulletin",
      event: params.roomLogEvent ?? params.action,
      agent: params.roomLogAgent !== undefined ? params.roomLogAgent : ev.agent,
      summary: params.summary,
      timestamp: now,
      data: params.roomLogData ?? {
        bulletin_event_id: ev.id,
        room_name: ev.roomName,
        room_status: ev.roomStatus,
        ...params.payload,
      },
    });
    this.broadcastPortalSse("bulletin_event", ev);
    return ev;
  }

  resolveRoomId(roomId?: string): string {
    return this.resolveRoom(roomId).room_id;
  }

  private resolveRoom(roomId?: string): RoomState {
    if (roomId !== undefined) {
      const cleanId = roomId.trim();
      const found = this.rooms.get(cleanId);
      if (!found) {
        throw new RoomError(
          `Room "${roomId}" not found.`,
          "Call create_room or list_rooms to get a valid room_id."
        );
      }
      return found;
    }
    return this.rooms.get(this.activeRoomId)!;
  }

  createRoom(opts: CreateRoomOptions): RoomInfo {
    const rawName = (opts.name ?? opts.group_name ?? "").trim();
    if (!rawName) {
      throw new RoomError(
        "Room name cannot be empty.",
        "Provide either `name` or `group_name` when calling create_room."
      );
    }

    const cleanTopic = (opts.topic ?? "").trim();
    const cleanMembers = Array.from(
      new Set((opts.member_names ?? []).map((n) => n.trim()).filter(Boolean))
    );

    let assignedRoomId: string;
    if (opts.room_id !== undefined) {
      const cleanId = opts.room_id.trim();
      if (!cleanId) {
        throw new RoomError("room_id cannot be empty.", "Omit room_id to auto-generate one.");
      }
      if (this.rooms.has(cleanId)) {
        throw new RoomError(
          `Room "${cleanId}" already exists.`,
          "Omit room_id or provide a unique room_id."
        );
      }
      assignedRoomId = cleanId;
    } else {
      const slug = slugifyName(rawName);
      do {
        this.roomSeq += 1;
        assignedRoomId = `${slug}-${String(this.roomSeq).padStart(2, "0")}-${randomUUID().slice(0, 4)}`;
      } while (this.rooms.has(assignedRoomId));
    }

    const resolvedModule: ModuleType =
      opts.module ?? inferModule(assignedRoomId, rawName, cleanTopic, cleanMembers);
    const now = new Date().toISOString();

    const room: RoomState = {
      room_id: assignedRoomId,
      name: rawName,
      topic: cleanTopic,
      member_names: cleanMembers,
      messages: [],
      seq: 0,
      created_at: now,
      last_activity_at: now,
      archived_at: null,
      module: resolvedModule,
      status: "active",
      parent_group: opts.parent_group?.trim() || null,
      waiters: new Set(),
    };

    this.rooms.set(room.room_id, room);
    this.activeRoomId = room.room_id;

    this.roomLogger.ensureSession({
      roomId: room.room_id,
      groupId: room.parent_group,
      module: room.module,
      createdAt: room.created_at,
      memberNames: room.member_names,
    });

    const info = toRoomInfo(room);
    this.recordEvent({
      room,
      action: "ROOM_OPEN",
      agent: opts.agent?.trim() || "coordinator",
      summary: `Opened ${resolvedModule} room "${room.name}" (${room.member_names.length} members)`,
      payload: { input: opts, output: info },
    });

    this.broadcastSse("room_created", info);
    this.broadcastRoomsUpdated();
    return info;
  }

  archiveRoom(roomId: string, agent = "system"): RoomInfo {
    const room = this.resolveRoom(roomId);
    if (room.room_id === "default") {
      throw new RoomError("Cannot archive the default system room.", "Select a non-default room.");
    }
    if (room.status !== "archived") {
      room.status = "archived";
      room.archived_at = new Date().toISOString();
      room.last_activity_at = room.archived_at;
      const info = toRoomInfo(room);
      this.recordEvent({
        room,
        action: "ROOM_ARCHIVE",
        agent,
        summary: `Archived room "${room.name}" (${room.messages.length} messages)`,
        payload: { input: { room_id: room.room_id, agent }, output: info },
      });
      this.broadcastRoomsUpdated();
      return info;
    }
    return toRoomInfo(room);
  }

  unarchiveRoom(roomId: string, agent = "system"): RoomInfo {
    const room = this.resolveRoom(roomId);
    if (room.status !== "active") {
      room.status = "active";
      room.archived_at = null;
      room.last_activity_at = new Date().toISOString();
      const info = toRoomInfo(room);
      this.recordEvent({
        room,
        action: "ROOM_OPEN",
        agent,
        summary: `Reopened room "${room.name}"`,
        payload: { input: { room_id: room.room_id, agent }, output: info },
      });
      this.broadcastRoomsUpdated();
      return info;
    }
    return toRoomInfo(room);
  }

  private setRoomModule(room: RoomState, nextModule: ModuleType): void {
    if (nextModule === room.module) return;
    room.module = nextModule;
    this.roomLogger.relocateModule(room.room_id, nextModule);
  }

  updateRoomMetadata(roomId: string, patch: UpdateRoomOptions): RoomInfo {
    const room = this.resolveRoom(roomId);
    if (patch.module !== undefined) {
      this.setRoomModule(room, patch.module);
    }
    if (patch.name !== undefined && patch.name.trim()) room.name = patch.name.trim();
    if (patch.topic !== undefined) room.topic = patch.topic.trim();
    if (patch.parent_group !== undefined) {
      room.parent_group = patch.parent_group ? patch.parent_group.trim() : null;
    }

    let action: BulletinAction = "ROOM_UPDATE";
    if (patch.status !== undefined && patch.status !== room.status) {
      room.status = patch.status;
      if (patch.status === "archived") {
        room.archived_at = new Date().toISOString();
        action = "ROOM_ARCHIVE";
      } else {
        room.archived_at = null;
      }
    }
    room.last_activity_at = new Date().toISOString();

    const info = toRoomInfo(room);
    this.recordEvent({
      room,
      action,
      agent: patch.agent?.trim() || "system",
      summary:
        action === "ROOM_ARCHIVE"
          ? `Archived room "${room.name}"`
          : `Updated room metadata (${room.module} · ${room.status})`,
      payload: { patch, output: info },
    });
    this.broadcastRoomsUpdated();
    return info;
  }

  listRooms(): RoomInfo[] {
    return Array.from(this.rooms.values()).reverse().map(toRoomInfo);
  }

  listPortalRooms(): PortalRoomInfo[] {
    return Array.from(this.rooms.values())
      .sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at))
      .map(toPortalRoomInfo);
  }

  getActiveRoomId(): string {
    return this.activeRoomId;
  }

  getInfo(roomId?: string): RoomInfo {
    return toRoomInfo(this.resolveRoom(roomId));
  }

  private getMessagesAfter(
    room: RoomState,
    sinceMessageId?: string,
    ignoreSender?: string
  ): BulletinMessage[] {
    let slice: BulletinMessage[];
    if (!sinceMessageId) {
      slice = room.messages;
    } else {
      const idx = room.messages.findIndex((m) => m.message_id === sinceMessageId);
      slice = idx === -1 ? room.messages : room.messages.slice(idx + 1);
    }

    const cleanIgnore = ignoreSender?.trim().toLowerCase();
    const filtered = cleanIgnore
      ? slice.filter((m) => m.sender.toLowerCase() !== cleanIgnore)
      : slice;

    return filtered.map((m) => ({ ...m }));
  }

  getMessages(sinceMessageId?: string, roomId?: string): BulletinMessage[] {
    const room = this.resolveRoom(roomId);
    return this.getMessagesAfter(room, sinceMessageId);
  }

  addMessage(
    sender: string,
    text: string,
    replyToMessageId?: string | null,
    roomId?: string
  ): BulletinMessage {
    const room = this.resolveRoom(roomId);
    const cleanSender = sender.trim();
    const cleanText = text.trim();
    if (!cleanSender) {
      throw new RoomError("Sender name cannot be empty.", "Provide a valid sender name.");
    }
    if (!cleanText) {
      throw new RoomError("Message text cannot be empty.", "Provide non-empty public text.");
    }

    const isNewMember = !room.member_names.includes(cleanSender) && cleanSender !== "You";
    if (isNewMember) {
      room.member_names.push(cleanSender);
      if (room.module === "system" && room.room_id !== "default") {
        const inferred = inferModule(room.room_id, room.name, room.topic, room.member_names);
        if (inferred !== "system") {
          this.setRoomModule(room, inferred);
        }
      }
      this.recordEvent({
        room,
        action: "AGENT_JOIN",
        agent: cleanSender,
        summary: `${cleanSender} joined "${room.name}"`,
        payload: { room_id: room.room_id, member_names: [...room.member_names] },
      });
    }

    let resolvedReplyId: string | null = null;
    if (replyToMessageId) {
      const targetExists = room.messages.some((m) => m.message_id === replyToMessageId);
      if (targetExists) {
        resolvedReplyId = replyToMessageId;
      }
    }

    room.seq += 1;
    const now = new Date().toISOString();
    const message: BulletinMessage = {
      room_id: room.room_id,
      message_id: `msg_${String(room.seq).padStart(3, "0")}`,
      sender: cleanSender,
      text: cleanText,
      timestamp: now,
      reply_to_message_id: resolvedReplyId,
    };

    room.messages.push(message);
    room.last_activity_at = now;
    if (room.status === "archived") {
      room.status = "active";
      room.archived_at = null;
    }

    const wokenAgents = this.notifyWaiters(room);

    this.recordEvent({
      room,
      action: "POST",
      agent: cleanSender,
      summary: truncateText(cleanText),
      payload: {
        input: {
          room_id: room.room_id,
          sender: cleanSender,
          text: cleanText,
          reply_to_message_id: resolvedReplyId,
        },
        output: message,
      },
      roomLogData: {
        tool: "post_message",
        input: {
          room_id: room.room_id,
          sender: cleanSender,
          text: cleanText,
          reply_to_message_id: resolvedReplyId,
        },
        output: message,
        woken_waiters: wokenAgents,
      },
    });

    this.broadcastSse("message", message);
    this.broadcastRoomsUpdated();
    return { ...message };
  }

  recordReadEvent(
    roomId: string | undefined,
    agent: string | undefined,
    toolName: string,
    input: Record<string, unknown>,
    outputSummary: Record<string, unknown>,
    count?: number,
    fullOutput?: unknown
  ): void {
    const room = this.resolveRoom(roomId);
    const cleanAgent = agent?.trim() || "mcp-client";
    const countLabel = typeof count === "number" ? ` (${count} msgs)` : "";
    this.recordEvent({
      room,
      action: "READ",
      agent: cleanAgent,
      summary: `${toolName}${countLabel}`,
      payload: { tool: toolName, input, output: outputSummary },
      roomLogData: {
        tool: toolName,
        input,
        output: fullOutput !== undefined ? fullOutput : outputSummary,
        ...(typeof count === "number" ? { message_count: count } : {}),
      },
    });
  }

  recordWaitEvent(
    roomId: string | undefined,
    agent: string | undefined,
    result: WaitForMessagesResult,
    input: Record<string, unknown>,
    durationMs?: number
  ): void {
    const room = this.resolveRoom(roomId);
    const cleanAgent = agent?.trim() || "mcp-client";
    const received = result.status === "received";
    this.recordEvent({
      room,
      action: received ? "READ" : "WAIT",
      agent: cleanAgent,
      summary: received
        ? `wait_for_messages woke with ${result.messages.length} msg${result.messages.length === 1 ? "" : "s"}`
        : `wait_for_messages timed out`,
      payload: {
        tool: "wait_for_messages",
        input,
        output: {
          status: result.status,
          room_id: result.room_id,
          message_count: result.messages.length,
          last_message_id: result.last_message_id,
        },
      },
      roomLogEvent: received ? "WAIT_WAKE" : "WAIT_TIMEOUT",
      roomLogData: {
        tool: "wait_for_messages",
        input,
        output: result,
        message_count: result.messages.length,
        ...(typeof durationMs === "number" ? { duration_ms: durationMs } : {}),
      },
    });
  }

  recordMcpError(
    roomId: string | undefined,
    agent: string | undefined,
    toolName: string,
    input: Record<string, unknown>,
    errorMessage: string
  ): void {
    if (!roomId) return;
    const room = this.rooms.get(roomId.trim());
    if (!room) return;
    this.roomLogger.log({
      room_id: room.room_id,
      group_id: room.parent_group,
      module: room.module,
      source: "bulletin",
      category: "bulletin",
      event: "MCP_ERROR",
      agent: agent?.trim() || null,
      summary: `${toolName} error: ${truncateText(errorMessage, 110)}`,
      data: {
        tool: toolName,
        input,
        error: errorMessage,
      },
    });
  }

  private notifyWaiters(room: RoomState): string[] {
    const woken: string[] = [];
    for (const waiter of Array.from(room.waiters)) {
      const delta = this.getMessagesAfter(room, waiter.sinceMessageId, waiter.ignoreSender);
      if (delta.length === 0) continue;

      clearTimeout(waiter.timer);
      room.waiters.delete(waiter);
      if (waiter.ignoreSender?.trim()) {
        woken.push(waiter.ignoreSender.trim());
      }
      this.emitAgentActivity(room.room_id, waiter.ignoreSender, "reading", delta.length);
      const last = room.messages[room.messages.length - 1];
      waiter.resolve({
        status: "received",
        room_id: room.room_id,
        messages: delta,
        last_message_id: last ? last.message_id : waiter.sinceMessageId ?? null,
      });
    }
    return woken;
  }

  waitForMessages(opts: WaitForMessagesOptions = {}): Promise<WaitForMessagesResult> {
    const room = this.resolveRoom(opts.roomId);
    const immediate = this.getMessagesAfter(room, opts.sinceMessageId, opts.ignoreSender);
    const currentLast =
      room.messages[room.messages.length - 1]?.message_id ?? opts.sinceMessageId ?? null;

    if (immediate.length > 0) {
      this.emitAgentActivity(room.room_id, opts.ignoreSender, "reading", immediate.length);
      return Promise.resolve({
        status: "received",
        room_id: room.room_id,
        messages: immediate,
        last_message_id: currentLast,
      });
    }

    this.emitAgentActivity(room.room_id, opts.ignoreSender, "listening");

    const timeoutMs = Math.max(500, Math.min(60000, opts.timeoutMs ?? 25000));
    this.roomLogger.log({
      room_id: room.room_id,
      group_id: room.parent_group,
      module: room.module,
      source: "bulletin",
      category: "bulletin",
      event: "WAIT_START",
      agent: opts.ignoreSender?.trim() || null,
      summary: `wait_for_messages listening (since ${opts.sinceMessageId ?? "start"}, timeout ${timeoutMs}ms)`,
      data: {
        tool: "wait_for_messages",
        input: {
          room_id: room.room_id,
          since_message_id: opts.sinceMessageId ?? null,
          timeout_ms: timeoutMs,
          ignore_sender: opts.ignoreSender ?? null,
        },
      },
    });
    return new Promise<WaitForMessagesResult>((resolve) => {
      const waiter: MessageWaiter = {
        sinceMessageId: opts.sinceMessageId,
        ignoreSender: opts.ignoreSender,
        resolve,
        timer: setTimeout(() => {
          room.waiters.delete(waiter);
          const latestLast =
            room.messages[room.messages.length - 1]?.message_id ?? opts.sinceMessageId ?? null;
          resolve({
            status: "timeout",
            room_id: room.room_id,
            messages: [],
            last_message_id: latestLast,
          });
        }, timeoutMs),
      };
      room.waiters.add(waiter);
    });
  }

  /**
   * Non-destructive compatibility alias: allocates a fresh room instead of wiping prior history.
   */
  resetRoom(groupName: string, memberNames: string[]): RoomInfo {
    return this.createRoom({ name: groupName, member_names: memberNames });
  }

  queryEvents(filters: EventQueryFilters = {}): { total: number; events: BulletinEvent[] } {
    const roomId = filters.roomId?.trim();
    const mod = filters.module?.trim().toLowerCase();
    const action = filters.action?.trim().toUpperCase();
    const q = filters.q?.trim().toLowerCase();
    const limit = Math.max(1, Math.min(2000, filters.limit ?? 300));

    let filtered = this.events;
    if (roomId) {
      filtered = filtered.filter((ev) => ev.roomId === roomId);
    }
    if (mod && mod !== "all") {
      filtered = filtered.filter((ev) => ev.module.toLowerCase() === mod);
    }
    if (action && action !== "ALL") {
      filtered = filtered.filter((ev) => ev.action.toUpperCase() === action);
    }
    if (q) {
      filtered = filtered.filter(
        (ev) =>
          ev.summary.toLowerCase().includes(q) ||
          ev.agent.toLowerCase().includes(q) ||
          ev.roomId.toLowerCase().includes(q) ||
          ev.roomName.toLowerCase().includes(q) ||
          ev.action.toLowerCase().includes(q)
      );
    }

    const total = filtered.length;
    const sliced = filtered.slice(-limit);
    return { total, events: sliced };
  }

  exportEventsJsonl(filters: { roomId?: string; module?: string } = {}): string {
    const roomId = filters.roomId?.trim();
    const mod = filters.module?.trim().toLowerCase();

    let source: BulletinEvent[] = this.events;
    if (this.logFilePath && fs.existsSync(this.logFilePath)) {
      try {
        const lines = fs
          .readFileSync(this.logFilePath, "utf8")
          .split("\n")
          .filter((l) => l.trim().length > 0);
        source = lines
          .map((l) => {
            try {
              return JSON.parse(l) as BulletinEvent;
            } catch {
              return null;
            }
          })
          .filter((ev): ev is BulletinEvent => ev !== null);
      } catch {
        source = this.events;
      }
    }

    if (roomId) {
      source = source.filter((ev) => ev.roomId === roomId);
    }
    if (mod && mod !== "all") {
      source = source.filter((ev) => ev.module.toLowerCase() === mod);
    }

    if (source.length === 0) return "";
    return `${source.map((ev) => JSON.stringify(ev)).join("\n")}\n`;
  }

  addSseClient(res: Response): void {
    this.sseClients.add(res);
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        active_room_id: this.activeRoomId,
        info: this.getInfo(),
        messages: this.getMessages(),
      })}\n\n`
    );
  }

  removeSseClient(res: Response): void {
    this.sseClients.delete(res);
  }

  addPortalSseClient(res: Response): void {
    this.portalSseClients.add(res);
    res.write(
      `event: init\ndata: ${JSON.stringify({
        active_room_id: this.activeRoomId,
        rooms: this.listPortalRooms(),
        events: this.events.slice(-250),
      })}\n\n`
    );
  }

  removePortalSseClient(res: Response): void {
    this.portalSseClients.delete(res);
  }

  private emitAgentActivity(
    roomId: string,
    agentName: string | undefined,
    activity: "reading" | "listening",
    messageCount?: number
  ): void {
    const cleanName = agentName?.trim();
    if (!cleanName) return;
    const payload: AgentActivityEvent = {
      room_id: roomId,
      agent_name: cleanName,
      activity,
      ...(typeof messageCount === "number" ? { message_count: messageCount } : {}),
      timestamp: new Date().toISOString(),
    };
    this.broadcastSse("agent_activity", payload);
  }

  private broadcastRoomsUpdated(): void {
    this.broadcastPortalSse("rooms_updated", {
      active_room_id: this.activeRoomId,
      rooms: this.listPortalRooms(),
    });
  }

  private broadcastSse(event: string, data: unknown): void {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(chunk);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private broadcastPortalSse(event: string, data: unknown): void {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.portalSseClients) {
      try {
        client.write(chunk);
      } catch {
        this.portalSseClients.delete(client);
      }
    }
  }
}

export { BulletinRoomStore as PublicChatRoomStore };
