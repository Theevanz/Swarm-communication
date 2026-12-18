import { randomUUID } from "node:crypto";
import type { Response } from "express";
import {
  type AgentActivityEvent,
  type BulletinMessage,
  type RoomInfo,
  RoomError,
  type WaitForMessagesResult,
} from "./types.js";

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
  waiters: Set<MessageWaiter>;
}

export interface CreateRoomOptions {
  name?: string;
  group_name?: string;
  topic?: string;
  member_names?: string[];
  room_id?: string;
}

export interface WaitForMessagesOptions {
  roomId?: string;
  sinceMessageId?: string;
  timeoutMs?: number;
  ignoreSender?: string;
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
  };
}

/**
 * In-memory multi-room bulletin store for multi-agent swarms.
 * Preserves every room independently by room_id and stores only public metadata and messages.
 */
export class BulletinRoomStore {
  private rooms = new Map<string, RoomState>();
  private activeRoomId: string;
  private roomSeq = 0;
  private sseClients = new Set<Response>();

  constructor(initialRoomName = "Lobby", initialMembers: string[] = []) {
    const defaultRoom: RoomState = {
      room_id: "default",
      name: initialRoomName.trim() || "Lobby",
      topic: "",
      member_names: Array.from(new Set(initialMembers.map((n) => n.trim()).filter(Boolean))),
      messages: [],
      seq: 0,
      created_at: new Date().toISOString(),
      waiters: new Set(),
    };
    this.rooms.set(defaultRoom.room_id, defaultRoom);
    this.activeRoomId = defaultRoom.room_id;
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

    const room: RoomState = {
      room_id: assignedRoomId,
      name: rawName,
      topic: cleanTopic,
      member_names: cleanMembers,
      messages: [],
      seq: 0,
      created_at: new Date().toISOString(),
      waiters: new Set(),
    };

    this.rooms.set(room.room_id, room);
    this.activeRoomId = room.room_id;

    const info = toRoomInfo(room);
    this.broadcastSse("room_created", info);
    return info;
  }

  listRooms(): RoomInfo[] {
    return Array.from(this.rooms.values()).reverse().map(toRoomInfo);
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

    if (
      room.member_names.length > 0 &&
      !room.member_names.includes(cleanSender) &&
      cleanSender !== "You"
    ) {
      room.member_names.push(cleanSender);
    }

    let resolvedReplyId: string | null = null;
    if (replyToMessageId) {
      const targetExists = room.messages.some((m) => m.message_id === replyToMessageId);
      if (targetExists) {
        resolvedReplyId = replyToMessageId;
      }
    }

    room.seq += 1;
    const message: BulletinMessage = {
      room_id: room.room_id,
      message_id: `msg_${String(room.seq).padStart(3, "0")}`,
      sender: cleanSender,
      text: cleanText,
      timestamp: new Date().toISOString(),
      reply_to_message_id: resolvedReplyId,
    };

    room.messages.push(message);
    this.broadcastSse("message", message);
    this.notifyWaiters(room);
    return { ...message };
  }

  private notifyWaiters(room: RoomState): void {
    for (const waiter of Array.from(room.waiters)) {
      const delta = this.getMessagesAfter(room, waiter.sinceMessageId, waiter.ignoreSender);
      if (delta.length === 0) continue;

      clearTimeout(waiter.timer);
      room.waiters.delete(waiter);
      this.emitAgentActivity(room.room_id, waiter.ignoreSender, "reading", delta.length);
      const last = room.messages[room.messages.length - 1];
      waiter.resolve({
        status: "received",
        room_id: room.room_id,
        messages: delta,
        last_message_id: last ? last.message_id : waiter.sinceMessageId ?? null,
      });
    }
  }

  waitForMessages(opts: WaitForMessagesOptions = {}): Promise<WaitForMessagesResult> {
    const room = this.resolveRoom(opts.roomId);
    const immediate = this.getMessagesAfter(room, opts.sinceMessageId, opts.ignoreSender);
    const currentLast = room.messages[room.messages.length - 1]?.message_id ?? opts.sinceMessageId ?? null;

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
}

export { BulletinRoomStore as PublicChatRoomStore };
