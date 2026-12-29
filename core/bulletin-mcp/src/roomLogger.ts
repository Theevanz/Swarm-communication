import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BulletinMessage,
  ModuleType,
  PortalRoomInfo,
  PovScreenshotEntry,
  RecordedRunSummary,
  RoomLogCategory,
  RoomLogRecord,
  RoomLogSource,
  RoomStatus,
  RunReplayBundle,
} from "./types.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
// Resolves to repo root `logs/rooms` and `logs/inbox` from both `src/` and `dist/`
const DEFAULT_ROOMS_LOG_DIR = path.resolve(THIS_DIR, "../../../logs/rooms");
const DEFAULT_INBOX_DIR = path.resolve(THIS_DIR, "../../../logs/inbox");
const MAX_DEDUPE_KEYS = 5000;

const RESERVED_FILENAMES = new Set(["bulletin", "full_log"]);

const NON_BOT_ACTORS = new Set([
  "system",
  "coordinator",
  "mcp-client",
  "portal",
  "minecraft-mcp-server",
  "graph-information-spread",
  "bulletin-mcp",
  "karen-orchestrator",
  "calm-karen-down",
  "smoke-test",
  "you",
  "user",
  "portaluser",
  "unknown",
]);

export interface RoomLogManagerOptions {
  roomsLogDir?: string | null;
  inboxDir?: string | null;
  bulletinLogDir?: string | null;
  bulletinLogFilePath?: string | null;
}

export interface EnsureSessionInput {
  roomId: string;
  groupId?: string | null;
  module?: ModuleType;
  createdAt?: string;
  memberNames?: string[];
}

export interface EnsureSessionResult {
  folderKey: string;
  module: ModuleType;
  roomDir: string;
  bulletinLogPath: string | null;
  fullLogPath: string;
}

export interface RoomLogInput {
  room_id: string;
  group_id?: string | null;
  module?: ModuleType;
  source: RoomLogSource;
  category: RoomLogCategory;
  event: string;
  agent?: string | null;
  summary: string;
  data?: Record<string, unknown>;
  timestamp?: string;
  dedupeKey?: string;
}

export interface SaveSnapshotInput {
  room_id: string;
  group_id?: string | null;
  module?: ModuleType;
  snapshot: Record<string, unknown>;
  updated_at?: string;
}

export interface RoomLogFileSummary {
  name: string;
  size_bytes: number;
  updated_at: string;
}

interface RoomLogSession {
  folderKey: string;
  module: ModuleType;
  dir: string;
  createdAt: string;
  seq: number;
  members: Set<string>;
  seenDedupeKeys: Set<string>;
}

export function formatLocalFolderPrefix(isoOrDate?: string | Date): string {
  const d =
    isoOrDate instanceof Date
      ? isoOrDate
      : isoOrDate
        ? new Date(isoOrDate)
        : new Date();
  const valid = Number.isNaN(d.getTime()) ? new Date() : d;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${valid.getFullYear()}-${pad(valid.getMonth() + 1)}-${pad(valid.getDate())}_${pad(valid.getHours())}${pad(valid.getMinutes())}`;
}

export function sanitizePathToken(raw: string): string {
  const clean = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || "room";
}

export function isBotActor(agent: string | null | undefined): agent is string {
  if (!agent) return false;
  const trimmed = agent.trim();
  if (!trimmed) return false;
  return !NON_BOT_ACTORS.has(trimmed.toLowerCase());
}

export function safeBotFilename(agent: string): string {
  const base = agent
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "agent";
  if (RESERVED_FILENAMES.has(base)) {
    return `bot_${base}`;
  }
  return base;
}

export function resolveRoomLogPaths(options: RoomLogManagerOptions = {}): {
  roomsLogDir: string | null;
  inboxDir: string | null;
} {
  const envFile = process.env.BULLETIN_LOG_FILE?.trim();
  const envRoomsDir = process.env.ROOMS_LOG_DIR?.trim();
  const envInboxDir = process.env.LOG_INBOX_DIR?.trim();
  const envBulletinDir = process.env.BULLETIN_LOG_DIR?.trim();

  if (
    options.bulletinLogFilePath === null ||
    envFile === "none" ||
    envFile === "false" ||
    options.roomsLogDir === null ||
    envRoomsDir === "none" ||
    envRoomsDir === "false"
  ) {
    return { roomsLogDir: null, inboxDir: null };
  }

  let roomsLogDir: string | null = null;
  let inboxDir: string | null = null;

  const explicitBulletinDir =
    options.bulletinLogDir !== undefined
      ? options.bulletinLogDir
      : envBulletinDir && envBulletinDir !== "none" && envBulletinDir !== "false"
        ? path.isAbsolute(envBulletinDir)
          ? envBulletinDir
          : path.resolve(process.cwd(), envBulletinDir)
        : undefined;

  if (options.roomsLogDir !== undefined) {
    roomsLogDir = options.roomsLogDir;
  } else if (envRoomsDir) {
    roomsLogDir = path.isAbsolute(envRoomsDir)
      ? envRoomsDir
      : path.resolve(process.cwd(), envRoomsDir);
  } else if (explicitBulletinDir) {
    // Keep tests/overrides that only set BULLETIN_LOG_DIR fully isolated from repo logs/
    roomsLogDir = path.join(explicitBulletinDir, "rooms");
  } else {
    roomsLogDir = DEFAULT_ROOMS_LOG_DIR;
  }

  if (options.inboxDir !== undefined) {
    inboxDir = options.inboxDir;
  } else if (envInboxDir === "none" || envInboxDir === "false") {
    inboxDir = null;
  } else if (envInboxDir) {
    inboxDir = path.isAbsolute(envInboxDir)
      ? envInboxDir
      : path.resolve(process.cwd(), envInboxDir);
  } else if (explicitBulletinDir) {
    inboxDir = path.join(explicitBulletinDir, "inbox");
  } else {
    inboxDir = DEFAULT_INBOX_DIR;
  }

  return { roomsLogDir, inboxDir };
}

/**
 * Manages unified per-room JSONL archives:
 *   logs/rooms/<module>/<YYYY-MM-DD_HHmm>_<folderKey>/
 *     - bulletin.jsonl      (public-only bulletin traffic)
 *     - <bot_name>.jsonl    (comprehensive per-bot thinking, actions, results)
 *     - full_log.jsonl      (chronological see-all timeline across all sources)
 */
export class RoomLogManager {
  private readonly roomsLogDir: string | null;
  private readonly inboxDir: string | null;
  private readonly roomIdToKey = new Map<string, string>();
  private readonly sessions = new Map<string, RoomLogSession>();

  constructor(options: RoomLogManagerOptions = {}) {
    const resolved = resolveRoomLogPaths(options);
    this.roomsLogDir = resolved.roomsLogDir;
    this.inboxDir = resolved.inboxDir;
  }

  getRoomsLogDir(): string | null {
    return this.roomsLogDir;
  }

  getInboxDir(): string | null {
    return this.inboxDir;
  }

  ensureSession(input: EnsureSessionInput): EnsureSessionResult | null {
    if (!this.roomsLogDir) return null;

    const roomId = input.roomId.trim();
    if (!roomId) return null;

    const explicitGroup = input.groupId?.trim() || null;
    const existingKey = this.roomIdToKey.get(roomId);
    const folderKey = explicitGroup || existingKey || roomId;

    this.roomIdToKey.set(roomId, folderKey);
    if (explicitGroup) {
      this.roomIdToKey.set(explicitGroup, folderKey);
    }

    let session = this.sessions.get(folderKey);
    if (session) {
      if (input.memberNames) {
        for (const m of input.memberNames) {
          const clean = m.trim();
          if (clean) session.members.add(clean);
        }
      }
      if (input.module && input.module !== "system" && session.module === "system") {
        this.moveSessionToModule(session, input.module);
      }
      return this.toSessionResult(session);
    }

    const resolvedModule: ModuleType = input.module ?? "system";
    const createdAt = input.createdAt ?? new Date().toISOString();
    const existingDir = folderKey !== "default" ? this.findRoomDirOnDisk(folderKey) : null;
    const folderName = `${formatLocalFolderPrefix(createdAt)}_${sanitizePathToken(folderKey)}`;
    const dir = existingDir ?? path.join(this.roomsLogDir, resolvedModule, folderName);

    fs.mkdirSync(dir, { recursive: true });

    session = {
      folderKey,
      module: existingDir
        ? ((path.basename(path.dirname(existingDir)) as ModuleType) || resolvedModule)
        : resolvedModule,
      dir,
      createdAt,
      seq: this.detectExistingSeq(dir),
      members: new Set((input.memberNames ?? []).map((m) => m.trim()).filter(Boolean)),
      seenDedupeKeys: new Set(),
    };
    this.sessions.set(folderKey, session);
    return this.toSessionResult(session);
  }

  registerMembers(roomId: string, memberNames: string[]): void {
    const key = this.roomIdToKey.get(roomId.trim());
    if (!key) return;
    const session = this.sessions.get(key);
    if (!session) return;
    for (const m of memberNames) {
      const clean = m.trim();
      if (clean) session.members.add(clean);
    }
  }

  relocateModule(roomId: string, nextModule: ModuleType): EnsureSessionResult | null {
    if (!this.roomsLogDir) return null;
    const key = this.roomIdToKey.get(roomId.trim());
    if (!key) return null;
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.module === nextModule) return this.toSessionResult(session);

    this.moveSessionToModule(session, nextModule);
    return this.toSessionResult(session);
  }

  log(input: RoomLogInput): RoomLogRecord | null {
    if (!this.roomsLogDir) return null;

    const roomId = input.room_id.trim();
    if (!roomId) return null;

    const existingKey = this.roomIdToKey.get(roomId);
    const groupId = input.group_id?.trim() || (existingKey && existingKey !== roomId ? existingKey : null);
    const ensured = this.ensureSession({
      roomId,
      groupId,
      module: input.module ?? "system",
      createdAt: input.timestamp,
    });
    if (!ensured) return null;

    const session = this.sessions.get(ensured.folderKey)!;
    if (input.dedupeKey) {
      if (session.seenDedupeKeys.has(input.dedupeKey)) {
        return null;
      }
      session.seenDedupeKeys.add(input.dedupeKey);
      while (session.seenDedupeKeys.size > MAX_DEDUPE_KEYS) {
        const oldest = session.seenDedupeKeys.values().next().value;
        if (oldest === undefined) break;
        session.seenDedupeKeys.delete(oldest);
      }
    }

    session.seq += 1;
    const agentValue = input.agent?.trim() || null;
    if (agentValue && isBotActor(agentValue)) {
      session.members.add(agentValue);
    }

    const record: RoomLogRecord = {
      seq: session.seq,
      timestamp: input.timestamp ?? new Date().toISOString(),
      room_id: roomId,
      group_id: groupId,
      module: session.module,
      source: input.source,
      category: input.category,
      event: input.event,
      agent: agentValue,
      summary: input.summary,
      data: input.data ?? {},
    };

    const line = `${JSON.stringify(record)}\n`;
    try {
      fs.mkdirSync(session.dir, { recursive: true });
      // 1. Always write to full_log.jsonl
      fs.appendFileSync(path.join(session.dir, "full_log.jsonl"), line, "utf8");
      // 2. Write public bulletin events to bulletin.jsonl:
      //    - For grouped multi-room sessions (e.g. Graph), attach bulletin.jsonl to each room subfolder.
      //    - For single-room sessions (Karen, Minecraft, system), write bulletin.jsonl at the session root.
      if (record.source === "bulletin") {
        if (record.group_id && record.room_id !== record.group_id) {
          const edgeRoomDir = path.join(session.dir, "rooms", sanitizePathToken(record.room_id));
          fs.mkdirSync(edgeRoomDir, { recursive: true });
          fs.appendFileSync(path.join(edgeRoomDir, "bulletin.jsonl"), line, "utf8");
        } else {
          fs.appendFileSync(path.join(session.dir, "bulletin.jsonl"), line, "utf8");
        }
      }
      // 3. Write per-bot events to <bot_name>.jsonl
      if (isBotActor(record.agent)) {
        fs.appendFileSync(
          path.join(session.dir, `${safeBotFilename(record.agent)}.jsonl`),
          line,
          "utf8"
        );
      }
    } catch (err) {
      console.error("[bulletin-mcp] Failed to append room log record:", err);
    }

    return record;
  }

  saveSnapshot(input: SaveSnapshotInput): EnsureSessionResult | null {
    if (!this.roomsLogDir) return null;
    const roomId = input.room_id.trim();
    if (!roomId) return null;

    const existingKey = this.roomIdToKey.get(roomId);
    const groupId =
      input.group_id?.trim() || (existingKey && existingKey !== roomId ? existingKey : null);
    const ensured = this.ensureSession({
      roomId,
      groupId,
      module: input.module ?? "system",
      createdAt: input.updated_at,
    });
    if (!ensured) return null;

    const session = this.sessions.get(ensured.folderKey)!;
    const snapshotPath = path.join(session.dir, "snapshot.json");
    const tmpPath = path.join(session.dir, "snapshot.json.tmp");
    try {
      fs.mkdirSync(session.dir, { recursive: true });
      fs.writeFileSync(tmpPath, `${JSON.stringify(input.snapshot)}\n`, "utf8");
      fs.renameSync(tmpPath, snapshotPath);
    } catch (err) {
      console.error("[bulletin-mcp] Failed to persist snapshot.json:", err);
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      return null;
    }

    return ensured;
  }

  readSnapshot(roomIdOrKey: string): Record<string, unknown> | null {
    const roomDir = this.getRoomDir(roomIdOrKey);
    if (!roomDir) return null;
    return this.readSnapshotFromDir(roomDir);
  }

  listRecordedRuns(): RecordedRunSummary[] {
    if (!this.roomsLogDir || !fs.existsSync(this.roomsLogDir)) return [];

    const runs: RecordedRunSummary[] = [];
    const moduleEntries = fs.readdirSync(this.roomsLogDir, { withFileTypes: true });
    for (const modEntry of moduleEntries) {
      if (!modEntry.isDirectory()) continue;
      const modRaw = modEntry.name.toLowerCase();
      const module: ModuleType =
        modRaw === "karen" || modRaw === "graph" || modRaw === "minecraft" || modRaw === "system"
          ? modRaw
          : "system";
      const modPath = path.join(this.roomsLogDir, modEntry.name);
      const roomEntries = fs.readdirSync(modPath, { withFileTypes: true });

      for (const roomEntry of roomEntries) {
        if (!roomEntry.isDirectory()) continue;
        const folderName = roomEntry.name;
        const folderPath = path.join(modPath, folderName);
        const runKey = this.extractFolderKey(folderName);
        if (!runKey || runKey === "default") continue;

        const summary = this.summarizeRunFolder(folderPath, folderName, runKey, module);
        if (summary) runs.push(summary);
      }
    }

    runs.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    return runs;
  }

  getRunReplayBundle(roomIdOrKey: string): RunReplayBundle | null {
    const roomDir = this.getRoomDir(roomIdOrKey);
    if (!roomDir || !fs.existsSync(roomDir)) return null;

    const folderName = path.basename(roomDir);
    const runKey = this.extractFolderKey(folderName);
    const modRaw = path.basename(path.dirname(roomDir)).toLowerCase();
    const module: ModuleType =
      modRaw === "karen" || modRaw === "graph" || modRaw === "minecraft" || modRaw === "system"
        ? modRaw
        : "system";

    const snapshot = this.readSnapshotFromDir(roomDir);
    const events = this.readJsonlEvents(path.join(roomDir, "full_log.jsonl"));
    const listing = this.listRoomFiles(runKey);
    const files = listing?.files ?? [];

    // Collect deduplicated bulletin messages from full_log.jsonl + nested bulletin.jsonl fallback
    const msgMap = new Map<string, BulletinMessage>();
    const addMessage = (raw: unknown, fallbackRoomId?: string) => {
      if (!raw || typeof raw !== "object") return;
      const m = raw as Record<string, unknown>;
      const roomId =
        typeof m.room_id === "string" && m.room_id.trim()
          ? m.room_id.trim()
          : fallbackRoomId ?? "";
      const messageId = typeof m.message_id === "string" ? m.message_id.trim() : "";
      if (!roomId || !messageId) return;
      const key = `${roomId}:${messageId}`;
      if (msgMap.has(key)) return;
      msgMap.set(key, {
        room_id: roomId,
        message_id: messageId,
        sender: typeof m.sender === "string" ? m.sender : "unknown",
        text: typeof m.text === "string" ? m.text : "",
        timestamp: typeof m.timestamp === "string" ? m.timestamp : "",
        reply_to_message_id:
          typeof m.reply_to_message_id === "string" ? m.reply_to_message_id : null,
      });
    };

    for (const ev of events) {
      if (ev.source === "bulletin" && ev.event === "POST") {
        const out = (ev.data?.output ?? ev.data?.message ?? null) as Record<string, unknown> | null;
        if (out) addMessage(out, ev.room_id);
      }
    }

    // Fallback: inspect root bulletin.jsonl and rooms/*/bulletin.jsonl if any message wasn't in full_log
    const bulletinSources: string[] = [];
    const rootBulletin = path.join(roomDir, "bulletin.jsonl");
    if (fs.existsSync(rootBulletin)) bulletinSources.push(rootBulletin);
    const nestedRoomsDir = path.join(roomDir, "rooms");
    if (fs.existsSync(nestedRoomsDir)) {
      for (const entry of fs.readdirSync(nestedRoomsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const p = path.join(nestedRoomsDir, entry.name, "bulletin.jsonl");
        if (fs.existsSync(p)) bulletinSources.push(p);
      }
    }
    for (const bPath of bulletinSources) {
      for (const ev of this.readJsonlEvents(bPath)) {
        if (ev.event === "POST") {
          const out = (ev.data?.output ?? ev.data?.message ?? null) as Record<string, unknown> | null;
          if (out) addMessage(out, ev.room_id);
        }
      }
    }

    const messages = Array.from(msgMap.values()).sort((a, b) =>
      String(a.timestamp).localeCompare(String(b.timestamp))
    );

    // Reconstruct PortalRoomInfo list from ROOM_OPEN / ROOM_UPDATE / ROOM_ARCHIVE events
    const roomMap = new Map<string, PortalRoomInfo>();
    const ensureRoomEntry = (roomId: string, fallbackMod: ModuleType, fallbackTs: string): PortalRoomInfo => {
      let existing = roomMap.get(roomId);
      if (!existing) {
        existing = {
          room_id: roomId,
          name: roomId,
          group_name: roomId,
          topic: "",
          member_names: [],
          message_count: 0,
          created_at: fallbackTs,
          module: fallbackMod,
          status: "archived",
          last_activity_at: fallbackTs,
          archived_at: null,
          parent_group: module === "graph" ? runKey : null,
          recent_messages: [],
        };
        roomMap.set(roomId, existing);
      }
      return existing;
    };

    for (const ev of events) {
      if (ev.source !== "bulletin") continue;
      if (ev.room_id === runKey && module === "graph") continue;
      if (ev.event === "ROOM_OPEN" || ev.event === "ROOM_UPDATE" || ev.event === "ROOM_ARCHIVE") {
        const out = (ev.data?.output ?? null) as Record<string, unknown> | null;
        const inp = (ev.data?.input ?? null) as Record<string, unknown> | null;
        const room = ensureRoomEntry(ev.room_id, ev.module || module, ev.timestamp);
        if (out) {
          if (typeof out.name === "string" && out.name.trim()) {
            room.name = out.name.trim();
            room.group_name = room.name;
          }
          if (typeof out.topic === "string") room.topic = out.topic;
          if (Array.isArray(out.member_names)) {
            room.member_names = Array.from(
              new Set(out.member_names.filter((x): x is string => typeof x === "string" && x.trim().length > 0))
            );
          }
          if (typeof out.module === "string") room.module = out.module as ModuleType;
          if (typeof out.created_at === "string") room.created_at = out.created_at;
          if (typeof out.parent_group === "string" || out.parent_group === null) {
            room.parent_group = out.parent_group as string | null;
          }
        } else if (inp) {
          if (typeof inp.name === "string" && inp.name.trim()) {
            room.name = inp.name.trim();
            room.group_name = room.name;
          }
          if (typeof inp.topic === "string") room.topic = inp.topic;
          if (Array.isArray(inp.member_names)) {
            room.member_names = Array.from(
              new Set(inp.member_names.filter((x): x is string => typeof x === "string" && x.trim().length > 0))
            );
          }
        }
        if (ev.event === "ROOM_ARCHIVE") {
          room.status = "archived";
          room.archived_at = ev.timestamp;
        } else if (ev.event === "ROOM_OPEN" && typeof out?.status === "string") {
          room.status = out.status as RoomStatus;
        }
        if (ev.timestamp > room.last_activity_at) {
          room.last_activity_at = ev.timestamp;
        }
      }
    }

    // For Graph, supplement missing rooms from snapshot.channels
    if (module === "graph" && snapshot && Array.isArray(snapshot.channels)) {
      const cfg = (snapshot.config ?? null) as Record<string, unknown> | null;
      const directed = Boolean(cfg?.directed);
      const seedInfo = typeof cfg?.seedInformation === "string" ? cfg.seedInformation : "";
      for (const rawCh of snapshot.channels) {
        if (!rawCh || typeof rawCh !== "object") continue;
        const ch = rawCh as Record<string, unknown>;
        if (typeof ch.roomId !== "string" || !ch.roomId.trim()) continue;
        const room = ensureRoomEntry(ch.roomId.trim(), "graph", typeof snapshot.createdAt === "string" ? snapshot.createdAt : "");
        if (room.name === room.room_id && typeof ch.from === "string" && typeof ch.to === "string") {
          room.name = `${ch.from} ${directed ? "→" : "↔"} ${ch.to}`;
          room.group_name = room.name;
        }
        if (!room.topic && seedInfo) room.topic = seedInfo;
        if (room.member_names.length === 0 && typeof ch.from === "string" && typeof ch.to === "string") {
          room.member_names = [ch.from, ch.to];
        }
        if (!room.parent_group) room.parent_group = runKey;
      }
    }

    // Attach messages counts and recent_messages to each reconstructed room
    const msgsByRoom = new Map<string, BulletinMessage[]>();
    for (const m of messages) {
      let arr = msgsByRoom.get(m.room_id);
      if (!arr) {
        arr = [];
        msgsByRoom.set(m.room_id, arr);
      }
      arr.push(m);
      if (!roomMap.has(m.room_id)) {
        ensureRoomEntry(m.room_id, module, m.timestamp);
      }
    }

    for (const [rId, room] of roomMap.entries()) {
      const rMsgs = msgsByRoom.get(rId) ?? [];
      room.message_count = rMsgs.length;
      room.recent_messages = rMsgs.slice(-3);
      if (rMsgs.length > 0) {
        const lastTs = rMsgs[rMsgs.length - 1].timestamp;
        if (lastTs && lastTs > room.last_activity_at) room.last_activity_at = lastTs;
      }
      for (const m of rMsgs) {
        if (m.sender && m.sender !== "You" && !room.member_names.includes(m.sender)) {
          room.member_names.push(m.sender);
        }
      }
    }

    const rooms = Array.from(roomMap.values()).sort((a, b) =>
      String(b.last_activity_at).localeCompare(String(a.last_activity_at))
    );

    return {
      run_key: runKey,
      folder_name: folderName,
      module,
      room_dir: roomDir,
      has_snapshot: snapshot !== null,
      snapshot,
      rooms,
      events,
      messages,
      files,
      pov_screenshots: this.listPovScreenshots(roomDir),
    };
  }

  savePovScreenshot(input: {
    room_id: string;
    module?: ModuleType;
    bot_name: string;
    image_data_url: string;
    position?: { x: number; y: number; z: number } | null;
    layout?: string;
    camera?: string;
    captured_at?: string;
  }):
    | { ok: true; entry: PovScreenshotEntry }
    | { ok: false; status: 400 | 500; error: string } {
    if (!this.roomsLogDir) {
      return { ok: false, status: 500, error: "Room logging is disabled." };
    }
    const match = /^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/.exec(
      input.image_data_url.trim()
    );
    if (!match) {
      return {
        ok: false,
        status: 400,
        error: "Invalid image_data_url; expected base64 data:image/jpeg or data:image/png.",
      };
    }

    const rawFmt = match[1].toLowerCase();
    const ext = rawFmt === "png" ? "png" : "jpg";
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.length === 0) {
      return { ok: false, status: 400, error: "Decoded image buffer is empty." };
    }

    const ensured = this.ensureSession({
      roomId: input.room_id,
      module: input.module ?? "minecraft",
      createdAt: input.captured_at,
    });
    if (!ensured) {
      return { ok: false, status: 500, error: "Failed to initialize room log directory." };
    }

    const povDir = path.join(ensured.roomDir, "pov");
    const fileName = `${safeBotFilename(input.bot_name)}.${ext}`;
    const targetPath = path.join(povDir, fileName);
    const tmpPath = path.join(povDir, `${fileName}.tmp`);
    const entry: PovScreenshotEntry = {
      bot_name: input.bot_name.trim(),
      file: fileName,
      position: input.position ?? null,
      layout: (input.layout || "split").slice(0, 16),
      camera: (input.camera || "follow").slice(0, 16),
      captured_at: input.captured_at || new Date().toISOString(),
    };

    try {
      fs.mkdirSync(povDir, { recursive: true });
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, targetPath);

      const existing = this.listPovScreenshots(ensured.roomDir).filter(
        (e) => e.bot_name.toLowerCase() !== entry.bot_name.toLowerCase()
      );
      existing.push(entry);
      existing.sort((a, b) => a.bot_name.localeCompare(b.bot_name));

      const manifestPath = path.join(povDir, "manifest.json");
      const manifestTmp = path.join(povDir, "manifest.json.tmp");
      fs.writeFileSync(manifestTmp, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
      fs.renameSync(manifestTmp, manifestPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      return {
        ok: false,
        status: 500,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    return { ok: true, entry };
  }

  listPovScreenshots(roomDir: string): PovScreenshotEntry[] {
    const manifestPath = path.join(roomDir, "pov", "manifest.json");
    if (!fs.existsSync(manifestPath)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
      if (!Array.isArray(raw)) return [];
      return raw.filter((item): item is PovScreenshotEntry => {
        if (!item || typeof item !== "object") return false;
        const e = item as Record<string, unknown>;
        if (typeof e.bot_name !== "string" || typeof e.file !== "string") return false;
        const filePath = path.join(roomDir, "pov", path.basename(e.file));
        return fs.existsSync(filePath);
      });
    } catch {
      return [];
    }
  }

  readPovScreenshot(
    roomIdOrKey: string,
    fileName: string
  ):
    | { ok: true; buffer: Buffer; contentType: string }
    | { ok: false; status: 400 | 404; error: string } {
    if (
      !fileName ||
      fileName.includes("/") ||
      fileName.includes("\\") ||
      fileName.includes("..") ||
      path.basename(fileName) !== fileName ||
      !/\.(jpe?g|png)$/i.test(fileName)
    ) {
      return {
        ok: false,
        status: 400,
        error: "Invalid screenshot filename; must be a plain .jpg, .jpeg, or .png file.",
      };
    }

    const roomDir = this.getRoomDir(roomIdOrKey);
    if (!roomDir) {
      return { ok: false, status: 404, error: `No log directory found for room "${roomIdOrKey}".` };
    }

    const povDir = path.resolve(roomDir, "pov");
    const resolvedFile = path.resolve(povDir, fileName);
    if (!resolvedFile.startsWith(povDir + path.sep)) {
      return { ok: false, status: 400, error: "Invalid screenshot path." };
    }

    if (!fs.existsSync(resolvedFile)) {
      return {
        ok: false,
        status: 404,
        error: `POV screenshot "${fileName}" not found for room "${roomIdOrKey}".`,
      };
    }

    const contentType = fileName.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    return { ok: true, buffer: fs.readFileSync(resolvedFile), contentType };
  }

  getRoomDir(roomIdOrKey: string): string | null {
    const clean = roomIdOrKey.trim();
    const key = this.roomIdToKey.get(clean) ?? clean;
    const session = this.sessions.get(key);
    if (session && fs.existsSync(session.dir)) {
      return session.dir;
    }
    return this.findRoomDirOnDisk(clean);
  }

  listRoomFiles(roomIdOrKey: string): { room_dir: string; files: RoomLogFileSummary[] } | null {
    const roomDir = this.getRoomDir(roomIdOrKey);
    if (!roomDir || !fs.existsSync(roomDir)) return null;

    const entries = fs.readdirSync(roomDir, { withFileTypes: true });
    const files: RoomLogFileSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const fullPath = path.join(roomDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        files.push({
          name: entry.name,
          size_bytes: stat.size,
          updated_at: stat.mtime.toISOString(),
        });
      } catch {
        // Ignore transient stat error
      }
    }

    const nestedRoomsDir = path.join(roomDir, "rooms");
    if (fs.existsSync(nestedRoomsDir)) {
      const nestedEntries = fs.readdirSync(nestedRoomsDir, { withFileTypes: true });
      for (const entry of nestedEntries) {
        if (!entry.isDirectory()) continue;
        const subDir = path.join(nestedRoomsDir, entry.name);
        const subEntries = fs.readdirSync(subDir, { withFileTypes: true });
        for (const subEntry of subEntries) {
          if (!subEntry.isFile() || !subEntry.name.endsWith(".jsonl")) continue;
          const fullPath = path.join(subDir, subEntry.name);
          try {
            const stat = fs.statSync(fullPath);
            files.push({
              name: `rooms/${entry.name}/${subEntry.name}`,
              size_bytes: stat.size,
              updated_at: stat.mtime.toISOString(),
            });
          } catch {
            // Ignore transient stat error
          }
        }
      }
    }

    files.sort((a, b) => a.name.localeCompare(b.name));
    return { room_dir: roomDir, files };
  }

  readRoomFile(roomIdOrKey: string, fileName: string): { ok: true; content: string } | { ok: false; status: 400 | 404; error: string } {
    const isTopLevelJsonl =
      !fileName.includes("/") &&
      !fileName.includes("\\") &&
      path.basename(fileName) === fileName &&
      fileName.endsWith(".jsonl");
    const isNestedRoomJsonl = /^rooms\/[^/\\]+\/[^/\\]+\.jsonl$/.test(fileName);

    if (!fileName || fileName.includes("\\") || fileName.includes("..") || (!isTopLevelJsonl && !isNestedRoomJsonl)) {
      return {
        ok: false,
        status: 400,
        error: "Invalid log filename; must be a plain .jsonl filename or rooms/<room_id>/<name>.jsonl.",
      };
    }

    const roomDir = this.getRoomDir(roomIdOrKey);
    if (!roomDir) {
      return { ok: false, status: 404, error: `No log directory found for room "${roomIdOrKey}".` };
    }

    const resolvedDir = path.resolve(roomDir);
    const resolvedFile = path.resolve(resolvedDir, fileName);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
      return { ok: false, status: 400, error: "Invalid log path." };
    }

    if (!fs.existsSync(resolvedFile)) {
      return { ok: false, status: 404, error: `Log file "${fileName}" not found for room "${roomIdOrKey}".` };
    }

    return { ok: true, content: fs.readFileSync(resolvedFile, "utf8") };
  }

  private moveSessionToModule(session: RoomLogSession, nextModule: ModuleType): void {
    if (!this.roomsLogDir || session.module === nextModule) return;
    const prevDir = session.dir;
    const nextDir = path.join(this.roomsLogDir, nextModule, path.basename(prevDir));
    if (prevDir !== nextDir && fs.existsSync(prevDir)) {
      try {
        fs.mkdirSync(path.dirname(nextDir), { recursive: true });
        try {
          fs.renameSync(prevDir, nextDir);
        } catch {
          fs.cpSync(prevDir, nextDir, { recursive: true });
          fs.rmSync(prevDir, { recursive: true, force: true });
        }
      } catch (err) {
        console.error("[bulletin-mcp] Failed to relocate room log folder:", err);
        return;
      }
    }
    session.module = nextModule;
    session.dir = nextDir;
  }

  private detectExistingSeq(dir: string): number {
    const fullLog = path.join(dir, "full_log.jsonl");
    if (!fs.existsSync(fullLog)) return 0;
    try {
      const content = fs.readFileSync(fullLog, "utf8").trim();
      if (!content) return 0;
      const lastLine = content.split("\n").pop();
      if (!lastLine) return 0;
      const parsed = JSON.parse(lastLine) as { seq?: number };
      return typeof parsed.seq === "number" && Number.isFinite(parsed.seq) ? parsed.seq : 0;
    } catch {
      return 0;
    }
  }

  private extractFolderKey(folderName: string): string {
    const m = /^\d{4}-\d{2}-\d{2}_\d{4}_(.+)$/.exec(folderName);
    return m ? m[1] : folderName;
  }

  private readSnapshotFromDir(dir: string): Record<string, unknown> | null {
    const snapPath = path.join(dir, "snapshot.json");
    if (!fs.existsSync(snapPath)) return null;
    try {
      const raw = fs.readFileSync(snapPath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  }

  private readJsonlEvents(filePath: string): RoomLogRecord[] {
    if (!fs.existsSync(filePath)) return [];
    let raw = "";
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      return [];
    }
    const out: RoomLogRecord[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as RoomLogRecord;
        if (parsed && typeof parsed === "object" && typeof parsed.event === "string") {
          out.push(parsed);
        }
      } catch {
        // Ignore truncated or malformed JSONL line
      }
    }
    return out;
  }

  private summarizeRunFolder(
    folderPath: string,
    folderName: string,
    runKey: string,
    module: ModuleType
  ): RecordedRunSummary | null {
    const snapPath = path.join(folderPath, "snapshot.json");
    const fullLogPath = path.join(folderPath, "full_log.jsonl");
    const hasSnapshot = fs.existsSync(snapPath);
    const hasFullLog = fs.existsSync(fullLogPath);
    if (!hasSnapshot && !hasFullLog) return null;

    let fallbackStatMs = 0;
    try {
      fallbackStatMs = fs.statSync(folderPath).mtimeMs;
    } catch {
      // Ignore
    }
    let createdAt = new Date(fallbackStatMs || Date.now()).toISOString();
    let updatedAt = createdAt;
    const snapshot = hasSnapshot ? this.readSnapshotFromDir(folderPath) : null;
    const events = hasFullLog ? this.readJsonlEvents(fullLogPath) : [];

    const roomIds = new Set<string>();
    const members = new Set<string>();
    let title = runKey;
    let prompt = "";
    let status = "completed";
    let messageCount = 0;
    let mcActionCount = 0;
    let outcomeSummary: string | undefined;

    if (events.length > 0) {
      createdAt = events[0].timestamp || createdAt;
      updatedAt = events[events.length - 1].timestamp || updatedAt;
      for (const ev of events) {
        if (ev.room_id && !(module === "graph" && ev.room_id === runKey)) {
          roomIds.add(ev.room_id);
        }
        if (ev.agent && isBotActor(ev.agent)) {
          members.add(ev.agent);
        }
        if (ev.source === "bulletin" && ev.event === "ROOM_OPEN") {
          const out = (ev.data?.output ?? ev.data?.input ?? null) as Record<string, unknown> | null;
          if (out) {
            if (module !== "graph" && typeof out.name === "string" && out.name.trim()) {
              title = out.name.trim();
            }
            if (!prompt && typeof out.topic === "string" && out.topic.trim()) {
              prompt = out.topic.trim();
            }
            if (Array.isArray(out.member_names)) {
              for (const m of out.member_names) {
                if (typeof m === "string" && m.trim()) members.add(m.trim());
              }
            }
          }
        }
        if (ev.source === "bulletin" && ev.event === "POST") {
          messageCount += 1;
        }
        if (ev.source === "minecraft" && ev.category === "action") {
          mcActionCount += 1;
        }
      }
    }

    if (snapshot) {
      if (module === "graph") {
        const cfg = (snapshot.config ?? null) as Record<string, unknown> | null;
        const stats = (snapshot.stats ?? null) as Record<string, unknown> | null;
        const topo = typeof cfg?.topology === "string" ? cfg.topology : "graph";
        const total = typeof stats?.totalAgents === "number" ? stats.totalAgents : 0;
        const informed = typeof stats?.informedCount === "number" ? stats.informedCount : 0;
        const totalMsgs = typeof stats?.totalMessages === "number" ? stats.totalMessages : messageCount;
        title = `Graph · ${topo}${total > 0 ? ` (${total} nodes)` : ""}`;
        if (typeof cfg?.seedInformation === "string" && cfg.seedInformation.trim()) {
          prompt = cfg.seedInformation.trim();
        }
        if (typeof snapshot.status === "string") status = snapshot.status;
        if (typeof snapshot.createdAt === "string") createdAt = snapshot.createdAt;
        if (total > 0) outcomeSummary = `Convinced ${informed}/${total}`;
        if (totalMsgs > messageCount) messageCount = totalMsgs;
        if (Array.isArray(snapshot.nodes)) {
          for (const n of snapshot.nodes) {
            if (n && typeof n === "object" && typeof (n as { name?: unknown }).name === "string") {
              members.add((n as { name: string }).name);
            }
          }
        }
        if (Array.isArray(snapshot.channels)) {
          for (const ch of snapshot.channels) {
            if (ch && typeof ch === "object" && typeof (ch as { roomId?: unknown }).roomId === "string") {
              roomIds.add((ch as { roomId: string }).roomId);
            }
          }
        }
      } else if (module === "karen") {
        const scenario = (snapshot.scenario ?? null) as Record<string, unknown> | null;
        const km = (snapshot.karen_metrics ?? null) as Record<string, unknown> | null;
        if (typeof scenario?.group_name === "string" && scenario.group_name.trim()) {
          title = scenario.group_name.trim();
        }
        if (typeof scenario?.claim === "string" && scenario.claim.trim()) {
          prompt = scenario.claim.trim();
        }
        if (typeof snapshot.status === "string") status = snapshot.status;
        if (Array.isArray(snapshot.messages) && snapshot.messages.length > messageCount) {
          messageCount = snapshot.messages.length;
        }
        if (Array.isArray(snapshot.agents)) {
          for (const a of snapshot.agents) {
            if (a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string") {
              members.add((a as { name: string }).name);
            }
          }
        }
        if (km) {
          const conv = typeof km.conviction_score === "number" ? Math.round(km.conviction_score) : null;
          const endReason = typeof km.end_reason === "string" ? km.end_reason : null;
          if (endReason === "convinced") {
            outcomeSummary = conv !== null ? `Convinced (${conv}%)` : "Convinced";
          } else if (endReason === "rage_quit") {
            outcomeSummary = "Rage-quit";
          } else if (endReason === "max_messages_reached") {
            outcomeSummary = conv !== null ? `Max msgs (${conv}%)` : "Max msgs";
          } else if (conv !== null) {
            outcomeSummary = `Conviction ${conv}%`;
          }
        }
      } else if (module === "minecraft") {
        const bots = Array.isArray(snapshot.bots) ? snapshot.bots : [];
        const actions =
          typeof snapshot.action_count === "number" ? snapshot.action_count : mcActionCount;
        for (const b of bots) {
          if (b && typeof b === "object" && typeof (b as { bot_name?: unknown }).bot_name === "string") {
            members.add((b as { bot_name: string }).bot_name);
          }
        }
        if (typeof snapshot.updated_at === "string" && snapshot.updated_at > updatedAt) {
          updatedAt = snapshot.updated_at;
        }
        outcomeSummary = `${actions} action${actions === 1 ? "" : "s"} · ${members.size} bot${
          members.size === 1 ? "" : "s"
        }`;
      }
    } else if (module === "minecraft") {
      outcomeSummary = `${mcActionCount} action${mcActionCount === 1 ? "" : "s"} · ${members.size} bot${
        members.size === 1 ? "" : "s"
      }`;
    } else if (module === "graph" && title === runKey) {
      title = `Graph · ${runKey.slice(-6)}`;
    }

    if (roomIds.size === 0) roomIds.add(runKey);
    if (hasSnapshot) {
      try {
        const snapStat = fs.statSync(snapPath).mtime.toISOString();
        if (snapStat > updatedAt) updatedAt = snapStat;
      } catch {
        // Ignore
      }
    }

    return {
      run_key: runKey,
      folder_name: folderName,
      module,
      title,
      prompt,
      created_at: createdAt,
      updated_at: updatedAt,
      status,
      has_snapshot: hasSnapshot,
      has_full_log: hasFullLog,
      event_count: events.length,
      message_count: messageCount,
      room_ids: Array.from(roomIds),
      members: Array.from(members),
      ...(outcomeSummary ? { outcome_summary: outcomeSummary } : {}),
    };
  }

  private findRoomDirOnDisk(roomIdOrKey: string): string | null {
    if (!this.roomsLogDir || !fs.existsSync(this.roomsLogDir)) return null;
    const sanitized = sanitizePathToken(roomIdOrKey);
    const targetSuffix = `_${sanitized}`;
    const moduleDirs = fs.readdirSync(this.roomsLogDir, { withFileTypes: true });
    const directMatches: string[] = [];
    const nestedMatches: string[] = [];

    for (const modEntry of moduleDirs) {
      if (!modEntry.isDirectory()) continue;
      const modPath = path.join(this.roomsLogDir, modEntry.name);
      const roomEntries = fs.readdirSync(modPath, { withFileTypes: true });
      for (const roomEntry of roomEntries) {
        if (!roomEntry.isDirectory()) continue;
        const fullDir = path.join(modPath, roomEntry.name);
        if (roomEntry.name === roomIdOrKey || roomEntry.name.endsWith(targetSuffix)) {
          directMatches.push(fullDir);
          continue;
        }
        // Also resolve Graph child edge room_ids back to their parent run folder on cold restart
        const nestedChild = path.join(fullDir, "rooms", sanitized);
        if (fs.existsSync(nestedChild)) {
          nestedMatches.push(fullDir);
        }
      }
    }

    if (directMatches.length > 0) {
      directMatches.sort();
      return directMatches[directMatches.length - 1];
    }
    if (nestedMatches.length > 0) {
      nestedMatches.sort();
      return nestedMatches[nestedMatches.length - 1];
    }
    return null;
  }

  private toSessionResult(session: RoomLogSession): EnsureSessionResult {
    return {
      folderKey: session.folderKey,
      module: session.module,
      roomDir: session.dir,
      bulletinLogPath:
        session.module === "graph" ? null : path.join(session.dir, "bulletin.jsonl"),
      fullLogPath: path.join(session.dir, "full_log.jsonl"),
    };
  }
}
