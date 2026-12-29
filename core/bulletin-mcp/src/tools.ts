import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { BulletinRoomStore } from "./store.js";
import {
  createRoomInputSchema,
  errResult,
  getMessagesInputSchema,
  getRoomInfoInputSchema,
  okResult,
  postMessageInputSchema,
  RoomError,
  waitForMessagesInputSchema,
} from "./types.js";

function wrapTool<Args>(
  fn: (args: Args) => unknown | Promise<unknown>
): (args: Args) => Promise<CallToolResult> {
  return async (args: Args) => {
    try {
      const value = await fn(args);
      return okResult(value);
    } catch (err) {
      if (err instanceof RoomError) {
        return errResult(err.message, err.hint);
      }
      return errResult(err instanceof Error ? err.message : String(err));
    }
  };
}

/**
 * Registers ONLY the 6 canonical public-only bulletin MCP tools.
 * Zero private thoughts, drafts, personas, or metrics ever touch this MCP server.
 */
export function createBulletinMcpServer(store: BulletinRoomStore): McpServer {
  const server = new McpServer({
    name: "bulletin-mcp",
    version: "0.1.0",
  });

  server.tool(
    "create_room",
    "Creates a fresh isolated bulletin room with a unique room_id without wiping prior rooms.",
    createRoomInputSchema.shape,
    wrapTool((args) =>
      store.createRoom({
        name: args.name,
        group_name: args.group_name,
        topic: args.topic,
        member_names: args.member_names ?? [],
        room_id: args.room_id,
        module: args.module,
        parent_group: args.parent_group,
        agent: args.agent,
      })
    )
  );

  server.tool(
    "list_rooms",
    "Lists all public bulletin rooms and their message counts (newest first).",
    {},
    wrapTool(() => store.listRooms())
  );

  server.tool(
    "get_room_info",
    "Returns public metadata for a room: room_id, name, topic, member_names, and message_count.",
    getRoomInfoInputSchema.shape,
    wrapTool((args) => {
      try {
        const info = store.getInfo(args.room_id);
        store.recordReadEvent(
          info.room_id,
          args.agent,
          "get_room_info",
          { room_id: info.room_id },
          { message_count: info.message_count, status: info.status },
          undefined,
          info
        );
        return info;
      } catch (err) {
        if (err instanceof RoomError) {
          store.recordMcpError(args.room_id, args.agent, "get_room_info", { room_id: args.room_id ?? null }, err.message);
        }
        throw err;
      }
    })
  );

  server.tool(
    "get_messages",
    "Returns public messages sent in a room (optionally after since_message_id).",
    getMessagesInputSchema.shape,
    wrapTool((args) => {
      try {
        const resolvedId = store.resolveRoomId(args.room_id);
        const messages = store.getMessages(args.since_message_id ?? undefined, resolvedId);
        store.recordReadEvent(
          resolvedId,
          args.agent,
          "get_messages",
          {
            room_id: resolvedId,
            since_message_id: args.since_message_id ?? null,
          },
          { message_count: messages.length },
          messages.length,
          messages
        );
        return messages;
      } catch (err) {
        if (err instanceof RoomError) {
          store.recordMcpError(
            args.room_id,
            args.agent,
            "get_messages",
            { room_id: args.room_id ?? null, since_message_id: args.since_message_id ?? null },
            err.message
          );
        }
        throw err;
      }
    })
  );

  server.tool(
    "post_message",
    "Posts a public message into a room so all members in that room_id see it.",
    postMessageInputSchema.shape,
    wrapTool((args) => {
      try {
        const message = store.addMessage(
          args.sender,
          args.text,
          args.reply_to_message_id ?? null,
          args.room_id
        );
        return { ok: true, message };
      } catch (err) {
        if (err instanceof RoomError) {
          store.recordMcpError(
            args.room_id,
            args.sender,
            "post_message",
            {
              room_id: args.room_id ?? null,
              sender: args.sender,
              text: args.text,
              reply_to_message_id: args.reply_to_message_id ?? null,
            },
            err.message
          );
        }
        throw err;
      }
    })
  );

  server.tool(
    "wait_for_messages",
    "Blocks at zero token cost until a new message arrives in room_id after since_message_id (or timeout).",
    waitForMessagesInputSchema.shape,
    wrapTool(async (args) => {
      const startedAt = Date.now();
      try {
        const result = await store.waitForMessages({
          roomId: args.room_id,
          sinceMessageId: args.since_message_id ?? undefined,
          timeoutMs: args.timeout_ms,
          ignoreSender: args.ignore_sender,
        });
        const durationMs = Date.now() - startedAt;
        store.recordWaitEvent(
          result.room_id,
          args.ignore_sender,
          result,
          {
            room_id: result.room_id,
            since_message_id: args.since_message_id ?? null,
            timeout_ms: args.timeout_ms ?? 25000,
            ignore_sender: args.ignore_sender ?? null,
          },
          durationMs
        );
        return result;
      } catch (err) {
        if (err instanceof RoomError) {
          store.recordMcpError(
            args.room_id,
            args.ignore_sender,
            "wait_for_messages",
            {
              room_id: args.room_id ?? null,
              since_message_id: args.since_message_id ?? null,
              timeout_ms: args.timeout_ms ?? 25000,
              ignore_sender: args.ignore_sender ?? null,
            },
            err.message
          );
        }
        throw err;
      }
    })
  );

  return server;
}
