import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AgentActivityEvent, PublicMcpMessage } from "./types.js";

export interface GroupChatInfo {
  room_id: string;
  name?: string;
  group_name: string;
  topic?: string;
  member_names: string[];
  message_count: number;
  created_at?: string;
  module?: string;
  status?: string;
}

/**
 * Isolated MCP Client that communicates ONLY with core bulletin-mcp (:3000).
 * Never exposes or touches any private thoughts or metrics.
 */
export class GroupChatMcpClient {
  private readonly baseUrl: string;
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;
  private sseAbort: AbortController | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async connect(): Promise<void> {
    if (this.client) return;
    const client = new Client({ name: "calm-karen-down-orchestrator", version: "0.2.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${this.baseUrl}/mcp`));
    await client.connect(transport);
    this.client = client;
    this.transport = transport;
  }

  async ensureConnected(): Promise<Client> {
    if (!this.client) {
      await this.connect();
    }
    return this.client!;
  }

  async close(): Promise<void> {
    this.sseAbort?.abort();
    this.sseAbort = null;
    await this.client?.close().catch(() => {});
    this.client = null;
    this.transport = null;
  }

  private parseResult<T>(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }): T {
    const textItem = result.content.find((c) => c.type === "text");
    if (!textItem?.text) {
      throw new Error("MCP tool returned empty response.");
    }
    const parsed = JSON.parse(textItem.text);
    if (result.isError) {
      throw new Error(parsed.error || "MCP tool returned an error.");
    }
    return parsed as T;
  }

  private async callWithRetry<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const client = await this.ensureConnected();
    try {
      const res = await client.callTool({ name, arguments: args });
      return this.parseResult<T>(res as any);
    } catch {
      this.client = null;
      const reconnected = await this.ensureConnected();
      const res = await reconnected.callTool({ name, arguments: args });
      return this.parseResult<T>(res as any);
    }
  }

  async createRoom(
    groupName: string,
    memberNames: string[] = [],
    roomId?: string
  ): Promise<GroupChatInfo> {
    const args: Record<string, unknown> = {
      name: groupName,
      member_names: memberNames,
      module: "karen",
    };
    if (roomId) {
      args.room_id = roomId;
    }
    return this.callWithRetry<GroupChatInfo>("create_room", args);
  }

  async tagRoomModule(roomId: string, module = "karen"): Promise<void> {
    await fetch(`${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ module, agent: "calm-karen-down" }),
    }).catch(() => {});
  }

  async archiveRoom(roomId: string): Promise<void> {
    await fetch(`${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "calm-karen-down" }),
    }).catch(() => {});
  }

  async listRooms(): Promise<GroupChatInfo[]> {
    return this.callWithRetry<GroupChatInfo[]>("list_rooms", {});
  }

  async resetRoom(groupName: string, memberNames: string[]): Promise<GroupChatInfo> {
    return this.createRoom(groupName, memberNames);
  }

  async getGroupChatInfo(roomId?: string): Promise<GroupChatInfo> {
    const args: Record<string, unknown> = roomId ? { room_id: roomId } : {};
    return this.callWithRetry<GroupChatInfo>("get_room_info", args);
  }

  async getGroupMessages(sinceMessageId?: string, roomId?: string): Promise<PublicMcpMessage[]> {
    const args: Record<string, unknown> = {};
    if (roomId) args.room_id = roomId;
    if (sinceMessageId) args.since_message_id = sinceMessageId;
    return this.callWithRetry<PublicMcpMessage[]>("get_messages", args);
  }

  async sendGroupMessage(
    sender: string,
    text: string,
    replyToMessageId?: string | null,
    roomId?: string
  ): Promise<PublicMcpMessage> {
    const args: Record<string, unknown> = {
      sender,
      text,
      reply_to_message_id: replyToMessageId ?? null,
    };
    if (roomId) args.room_id = roomId;
    const parsed = await this.callWithRetry<{ ok: boolean; message: PublicMcpMessage }>(
      "post_message",
      args
    );
    return parsed.message;
  }

  /**
   * Subscribes to public SSE stream on bulletin-mcp so messages posted by
   * external /swarm agents (and external room creations) appear immediately in the Web UI.
   */
  subscribePublicMessages(
    onMessage: (msg: PublicMcpMessage) => void,
    onRoomCreated?: (info: GroupChatInfo) => void,
    onAgentActivity?: (ev: AgentActivityEvent) => void
  ): void {
    this.sseAbort?.abort();
    const controller = new AbortController();
    this.sseAbort = controller;

    const pump = async () => {
      while (!controller.signal.aborted) {
        try {
          const res = await fetch(`${this.baseUrl}/admin/messages/stream`, {
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (!controller.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() ?? "";
            for (const chunk of chunks) {
              const lines = chunk.split("\n");
              let eventName = "";
              let dataLine = "";
              for (const line of lines) {
                if (line.startsWith("event:")) eventName = line.slice(6).trim();
                if (line.startsWith("data:")) dataLine += line.slice(5).trim();
              }
              if (eventName === "message" && dataLine) {
                try {
                  onMessage(JSON.parse(dataLine) as PublicMcpMessage);
                } catch {
                  // Ignore malformed frame
                }
              } else if (
                (eventName === "room_created" || eventName === "reset") &&
                dataLine &&
                onRoomCreated
              ) {
                try {
                  onRoomCreated(JSON.parse(dataLine) as GroupChatInfo);
                } catch {
                  // Ignore malformed frame
                }
              } else if (eventName === "agent_activity" && dataLine && onAgentActivity) {
                try {
                  onAgentActivity(JSON.parse(dataLine) as AgentActivityEvent);
                } catch {
                  // Ignore malformed frame
                }
              }
            }
          }
        } catch {
          if (!controller.signal.aborted) {
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      }
    };

    void pump();
  }
}
