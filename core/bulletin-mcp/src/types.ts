import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * STRICT PUBLIC-ONLY TYPES
 * No private thoughts, persona cards, SPEAK/PASS decisions, urgency scores,
 * or internal agent metrics may EVER exist in this server.
 */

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
