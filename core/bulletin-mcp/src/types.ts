import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * STRICT PUBLIC-ONLY TYPES
 * No private thoughts, persona cards, SPEAK/PASS decisions, urgency scores,
 * or internal agent metrics may EVER exist in this server.
 */

export type ModuleType = "karen" | "graph" | "minecraft" | "system";
export type RoomStatus = "active" | "archived";
export type RoomLogSource = "bulletin" | "transcript" | "minecraft" | "karen" | "graph" | "system";
export type RoomLogCategory =
  | "bulletin"
  | "thinking"
  | "action"
  | "action_result"
  | "communication"
  | "metrics"
  | "status"
  | "simulation";

export interface RoomLogRecord {
  seq: number;
  timestamp: string;
  room_id: string;
  group_id: string | null;
  module: ModuleType;
  source: RoomLogSource;
  category: RoomLogCategory;
  event: string;
  agent: string | null;
  summary: string;
  data: Record<string, unknown>;
}

export interface RecordedRunSummary {
  run_key: string;
  folder_name: string;
  module: ModuleType;
  title: string;
  prompt: string;
  created_at: string;
  updated_at: string;
  status: string;
  has_snapshot: boolean;
  has_full_log: boolean;
  event_count: number;
  message_count: number;
  room_ids: string[];
  members: string[];
  outcome_summary?: string;
}

export interface PovScreenshotEntry {
  bot_name: string;
  file: string;
  position: { x: number; y: number; z: number } | null;
  layout: string;
  camera: string;
  captured_at: string;
}

export interface RunReplayBundle {
  run_key: string;
  folder_name: string | null;
  module: ModuleType;
  room_dir: string | null;
  has_snapshot: boolean;
  snapshot: Record<string, unknown> | null;
  rooms: PortalRoomInfo[];
  events: RoomLogRecord[];
  messages: BulletinMessage[];
  files: Array<{ name: string; size_bytes: number; updated_at: string }>;
  pov_screenshots?: PovScreenshotEntry[];
  pre_patch_only?: boolean;
}

export type BulletinAction =
  | "ROOM_OPEN"
  | "ROOM_ARCHIVE"
  | "ROOM_UPDATE"
  | "POST"
  | "READ"
  | "WAIT"
  | "AGENT_JOIN";

export interface BulletinEvent {
  id: string;
  seq: number;
  timestamp: string;
  roomId: string;
  roomName: string;
  module: ModuleType;
  roomStatus: RoomStatus;
  action: BulletinAction;
  agent: string;
  summary: string;
  payload: Record<string, unknown>;
}

export interface BulletinMessage {
  room_id: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp: string;
  reply_to_message_id: string | null;
}

export interface RoomInfo {
  room_id: string;
  name: string;
  group_name: string;
  topic: string;
  member_names: string[];
  message_count: number;
  created_at: string;
  module: ModuleType;
  status: RoomStatus;
  last_activity_at: string;
  archived_at: string | null;
  parent_group: string | null;
}

export interface PortalRoomInfo extends RoomInfo {
  recent_messages: BulletinMessage[];
}

export interface WaitForMessagesResult {
  status: "received" | "timeout";
  room_id: string;
  messages: BulletinMessage[];
  last_message_id: string | null;
}

export interface AgentActivityEvent {
  room_id: string;
  agent_name: string;
  activity: "reading" | "listening";
  message_count?: number;
  timestamp: string;
}

export const moduleTypeSchema = z.enum(["karen", "graph", "minecraft", "system"]);
export const roomStatusSchema = z.enum(["active", "archived"]);

export const createRoomInputSchema = z
  .object({
    name: z.string().min(1).max(120).optional().describe("Display name for the new bulletin room."),
    group_name: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("Alias for name; display name for the new bulletin room."),
    topic: z
      .string()
      .max(300)
      .optional()
      .describe("Optional short topic or goal for this room."),
    member_names: z
      .array(z.string().min(1).max(64))
      .max(50)
      .optional()
      .describe("Optional initial participant names for this room."),
    room_id: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Optional custom room_id; if omitted, a unique room_id is assigned."),
    module: moduleTypeSchema
      .optional()
      .describe("Optional module tag (karen | graph | minecraft | system)."),
    parent_group: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("Optional parent run/group identifier (e.g. graph runId)."),
    agent: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("Optional caller/creator agent name for audit logging."),
  })
  .strict();

export const getRoomInfoInputSchema = z
  .object({
    room_id: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Target room_id; defaults to the currently active room if omitted."),
    agent: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("Optional caller agent name for audit logging."),
  })
  .strict();

export const getMessagesInputSchema = z
  .object({
    room_id: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Target room_id; defaults to the currently active room if omitted."),
    since_message_id: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe("Optional message_id cursor; returns only messages sent after this ID."),
    agent: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("Optional caller agent name for audit logging."),
  })
  .strict();

export const postMessageInputSchema = z
  .object({
    room_id: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Target room_id; defaults to the currently active room if omitted."),
    sender: z.string().min(1).max(64).describe("Public display name of the sender."),
    text: z.string().min(1).max(2000).describe("Public message text to post to the bulletin room."),
    reply_to_message_id: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe("Optional message_id this message replies to."),
  })
  .strict();

export const waitForMessagesInputSchema = z
  .object({
    room_id: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("Target room_id; defaults to the currently active room if omitted."),
    since_message_id: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe("Message ID cursor; returns immediately if newer messages already exist."),
    timeout_ms: z
      .number()
      .int()
      .min(500)
      .max(60000)
      .optional()
      .describe("Max milliseconds to wait before returning status 'timeout' (default 25000)."),
    ignore_sender: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("Optional sender name (usually your own) to ignore when waking on new messages."),
  })
  .strict();

export const createRoomBodySchema = createRoomInputSchema;

export const resetRoomBodySchema = z
  .object({
    group_name: z.string().min(1).max(120),
    member_names: z.array(z.string().min(1).max(64)).min(1).max(50),
  })
  .strict();

export const updateRoomBodySchema = z
  .object({
    module: moduleTypeSchema.optional(),
    status: roomStatusSchema.optional(),
    name: z.string().min(1).max(120).optional(),
    topic: z.string().max(300).optional(),
    parent_group: z.string().min(1).max(120).nullable().optional(),
    agent: z.string().min(1).max(64).optional(),
  })
  .strict();

export const postRoomMessageBodySchema = z
  .object({
    sender: z.string().min(1).max(64).optional(),
    text: z.string().min(1).max(2000),
    reply_to_message_id: z.string().min(1).nullable().optional(),
  })
  .strict();

export const roomLogSourceSchema = z.enum([
  "bulletin",
  "transcript",
  "minecraft",
  "karen",
  "graph",
  "system",
]);

export const roomLogCategorySchema = z.enum([
  "bulletin",
  "thinking",
  "action",
  "action_result",
  "communication",
  "metrics",
  "status",
  "simulation",
]);

export const internalLogSessionBodySchema = z
  .object({
    room_id: z.string().min(1).max(160),
    group_id: z.string().min(1).max(160).nullable().optional(),
    module: moduleTypeSchema.optional(),
    member_names: z.array(z.string().min(1).max(64)).max(100).optional(),
    created_at: z.string().optional(),
  })
  .strict();

export const internalLogEventSchema = z
  .object({
    room_id: z.string().min(1).max(160),
    group_id: z.string().min(1).max(160).nullable().optional(),
    module: moduleTypeSchema.optional(),
    source: roomLogSourceSchema,
    category: roomLogCategorySchema,
    event: z.string().min(1).max(80),
    agent: z.string().min(1).max(64).nullable().optional(),
    summary: z.string().max(500).default(""),
    data: z.record(z.string(), z.unknown()).optional(),
    timestamp: z.string().optional(),
    dedupeKey: z.string().max(200).optional(),
  })
  .strict();

export const internalLogEventBodySchema = z.union([
  internalLogEventSchema,
  z.object({ events: z.array(internalLogEventSchema).min(1).max(200) }).strict(),
]);

export const internalLogSnapshotBodySchema = z
  .object({
    room_id: z.string().min(1).max(160),
    group_id: z.string().min(1).max(160).nullable().optional(),
    module: moduleTypeSchema.optional(),
    snapshot: z.record(z.string(), z.unknown()),
    updated_at: z.string().optional(),
  })
  .strict();

export const savePovScreenshotBodySchema = z
  .object({
    bot_name: z.string().min(1).max(64),
    image_data_url: z.string().min(30).max(4_000_000),
    position: z
      .object({
        x: z.number(),
        y: z.number(),
        z: z.number(),
      })
      .nullable()
      .optional(),
    layout: z.string().max(16).optional(),
    camera: z.string().max(16).optional(),
    captured_at: z.string().optional(),
  })
  .strict();

export const internalWatchTranscriptsBodySchema = z
  .object({
    room_id: z.string().min(1).max(160),
    group_id: z.string().min(1).max(160).nullable().optional(),
    module: moduleTypeSchema.optional(),
    agents: z
      .array(
        z.object({
          agent_name: z.string().min(1).max(64),
          transcript_path: z.string().min(1).max(1024),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export class RoomError extends Error {
  readonly hint: string;
  constructor(message: string, hint: string) {
    super(message);
    this.name = "RoomError";
    this.hint = hint;
  }
}

export function okResult(payload: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

export function errResult(message: string, hint?: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: message, hint }, null, 2),
      },
    ],
  };
}
