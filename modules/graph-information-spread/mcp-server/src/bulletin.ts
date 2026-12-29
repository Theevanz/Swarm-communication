import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface BulletinMessage {
  room_id: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp: string;
  reply_to_message_id: string | null;
}

export interface BulletinRoom {
  room_id: string;
  name?: string;
  topic?: string;
  member_names?: string[];
}

/**
 * Minimal view of Core bulletin-mcp that the graph cartridge needs.
 * The graph server only ever *creates rooms* and *reads* them; agents do all the talking.
 * (postMessage is kept on the interface for testing / programmatic posting.)
 */
export interface BulletinBus {
  ping(): Promise<void>;
  createRoom(opts: {
    room_id: string;
    name: string;
    topic: string;
    member_names: string[];
    module?: string;
    parent_group?: string;
  }): Promise<BulletinRoom>;
  archiveRoom?(roomId: string): Promise<void>;
  getMessages(roomId: string): Promise<BulletinMessage[]>;
  postMessage(roomId: string, sender: string, text: string, replyTo?: string | null): Promise<BulletinMessage>;
  /** Optional live feed of every public post on the bulletin. Returns an unsubscribe function. */
  subscribe?(onMessage: (m: BulletinMessage) => void): () => void;
  /** Optional write-only unified room logging session initializer on Core bulletin-mcp. */
  initLogSession?(opts: {
    room_id: string;
    group_id: string;
    module: string;
    member_names: string[];
  }): Promise<{ roomDir: string; fullLogPath: string } | null>;
  /** Optional write-only unified room log event forwarder on Core bulletin-mcp. */
  pushLogEvent?(event: Record<string, unknown>): Promise<void>;
  /** Optional write-only snapshot persistence forwarder on Core bulletin-mcp. */
  pushSnapshot?(opts: {
    room_id: string;
    group_id: string;
    module: "graph";
    snapshot: Record<string, unknown>;
  }): Promise<void>;
  close?(): Promise<void>;
}

function parseToolText<T>(result: unknown): T {
  const r = result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  const item = r.content?.find((c) => c.type === "text");
  if (!item?.text) throw new Error("bulletin MCP returned an empty response");
  const parsed = JSON.parse(item.text);
  if (r.isError) {
    throw new Error(parsed.error ? `${parsed.error}${parsed.hint ? ` (${parsed.hint})` : ""}` : "bulletin MCP error");
  }
  return parsed as T;
}

/** Talks to Core bulletin-mcp (:3000) via MCP Streamable HTTP + the public SSE stream. */
export class HttpBulletinBus implements BulletinBus {
  private client: Client | null = null;
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async getClient(): Promise<Client> {
    if (this.client) return this.client;
    const client = new Client({ name: "graph-information-spread", version: "0.2.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${this.baseUrl}/mcp`)));
    this.client = client;
    return client;
  }

  private async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const client = await this.getClient();
        return parseToolText<T>(await client.callTool({ name, arguments: args }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const transportIssue = /fetch failed|ECONN|session|terminated|closed|not connected/i.test(msg);
        if (attempt === 0 && transportIssue) {
          await this.client?.close().catch(() => {});
          this.client = null;
          continue;
        }
        throw err;
      }
    }
    throw new Error("unreachable");
  }

  async ping(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3000) }).catch((err) => {
      throw new Error(`cannot reach Core bulletin-mcp at ${this.baseUrl} (${err instanceof Error ? err.message : err})`);
    });
    if (!res.ok) throw new Error(`Core bulletin-mcp health check failed with HTTP ${res.status}`);
  }

  createRoom(opts: {
    room_id: string;
    name: string;
    topic: string;
    member_names: string[];
    module?: string;
    parent_group?: string;
  }): Promise<BulletinRoom> {
    return this.call<BulletinRoom>("create_room", {
      ...opts,
      module: opts.module ?? "graph",
    });
  }

  async archiveRoom(roomId: string): Promise<void> {
    await fetch(`${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "graph-information-spread" }),
    }).catch(() => {});
  }

  getMessages(roomId: string): Promise<BulletinMessage[]> {
    return this.call<BulletinMessage[]>("get_messages", { room_id: roomId });
  }

  async postMessage(roomId: string, sender: string, text: string, replyTo?: string | null): Promise<BulletinMessage> {
    const res = await this.call<{ message: BulletinMessage }>("post_message", {
      room_id: roomId,
      sender,
      text,
      ...(replyTo ? { reply_to_message_id: replyTo } : {}),
    });
    return res.message;
  }

  subscribe(onMessage: (m: BulletinMessage) => void): () => void {
    const abort = new AbortController();
    const run = async () => {
      while (!abort.signal.aborted) {
        try {
          const res = await fetch(`${this.baseUrl}/admin/messages/stream`, {
            headers: { Accept: "text/event-stream" },
            signal: abort.signal,
          });
          if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let idx: number;
            while ((idx = buf.indexOf("\n\n")) !== -1) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              let event = "message";
              const dataLines: string[] = [];
              for (const line of block.split("\n")) {
                if (line.startsWith("event:")) event = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
              }
              if (event !== "message" || dataLines.length === 0) continue;
              try {
                onMessage(JSON.parse(dataLines.join("\n")) as BulletinMessage);
              } catch {
                // ignore malformed event
              }
            }
          }
        } catch {
          if (abort.signal.aborted) return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    };
    void run();
    return () => abort.abort();
  }

  async initLogSession(opts: {
    room_id: string;
    group_id: string;
    module: string;
    member_names: string[];
  }): Promise<{ roomDir: string; fullLogPath: string } | null> {
    try {
      const res = await fetch(`${this.baseUrl}/internal/logs/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts),
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        roomDir?: string | null;
        fullLogPath?: string | null;
      };
      if (body.roomDir && body.fullLogPath) {
        return { roomDir: body.roomDir, fullLogPath: body.fullLogPath };
      }
      return null;
    } catch {
      return null;
    }
  }

  async pushLogEvent(event: Record<string, unknown>): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/internal/logs/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // Never block simulation progression if logging endpoint is unreachable
    }
  }

  async pushSnapshot(opts: {
    room_id: string;
    group_id: string;
    module: "graph";
    snapshot: Record<string, unknown>;
  }): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/internal/logs/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...opts,
          updated_at: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // Never block simulation progression if snapshot endpoint is unreachable
    }
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
    this.client = null;
  }
}
