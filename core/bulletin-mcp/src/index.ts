import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express, { type Request, type Response } from "express";
import { BulletinRoomStore } from "./store.js";
import { createBulletinMcpServer } from "./tools.js";
import { createRoomBodySchema, resetRoomBodySchema, RoomError } from "./types.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";
const DEFAULT_ROOM_NAME = process.env.DEFAULT_ROOM_NAME ?? "Lobby";

export const store = new BulletinRoomStore(DEFAULT_ROOM_NAME, []);
export const app = express();
app.use(express.json());

interface SessionEntry {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
}

const sessions = new Map<string, SessionEntry>();

function getHeaderSessionId(req: Request): string | undefined {
  const header = req.headers["mcp-session-id"];
  if (typeof header === "string" && header.trim()) {
    return header.trim();
  }
  return undefined;
}

app.get("/", (req: Request, res: Response) => {
  const webPortalPort = process.env.WEB_PORTAL_PORT?.trim();
  if (webPortalPort) {
    const host = req.hostname || "127.0.0.1";
    res.redirect(302, `http://${host}:${webPortalPort}/`);
    return;
  }
  res.json({
    status: "ok",
    server: "bulletin-mcp",
    mcpEndpoint: `http://${HOST}:${PORT}/mcp`,
    health: "/health",
    rooms: "/admin/rooms",
  });
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    server: "bulletin-mcp",
    mcpEndpoint: `http://${HOST}:${PORT}/mcp`,
    activeSessions: sessions.size,
    activeRoomId: store.getActiveRoomId(),
    roomCount: store.listRooms().length,
    room: store.getInfo(),
  });
});

// Public-only multi-room endpoints for orchestrator/swarm lead initialization
app.get("/admin/rooms", (_req: Request, res: Response) => {
  res.json({
    active_room_id: store.getActiveRoomId(),
    rooms: store.listRooms(),
  });
});

app.post("/admin/rooms", (req: Request, res: Response) => {
  const parsed = createRoomBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid create room payload",
      details: parsed.error.flatten(),
    });
    return;
  }
  try {
    const info = store.createRoom({
      name: parsed.data.name,
      group_name: parsed.data.group_name,
      topic: parsed.data.topic,
      member_names: parsed.data.member_names ?? [],
      room_id: parsed.data.room_id,
    });
    res.status(201).json(info);
  } catch (err) {
    if (err instanceof RoomError) {
      res.status(409).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Compatibility alias: allocates a fresh room instead of wiping prior history
app.post("/admin/room/reset", (req: Request, res: Response) => {
  const parsed = resetRoomBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid room reset payload",
      details: parsed.error.flatten(),
    });
    return;
  }
  const info = store.createRoom({
    name: parsed.data.group_name,
    member_names: parsed.data.member_names,
  });
  res.json(info);
});

// Public-only read endpoint for diagnostics/sync
app.get("/admin/messages", (req: Request, res: Response) => {
  const roomId = typeof req.query.room_id === "string" ? req.query.room_id : undefined;
  const since = typeof req.query.since_message_id === "string" ? req.query.since_message_id : undefined;
  try {
    res.json({
      info: store.getInfo(roomId),
      messages: store.getMessages(since, roomId),
    });
  } catch (err) {
    if (err instanceof RoomError) {
      res.status(404).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Public-only SSE stream so cartridges/UIs mirror public posts immediately
app.get("/admin/messages/stream", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  store.addSseClient(res);

  const keepalive = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      clearInterval(keepalive);
      store.removeSseClient(res);
    }
  }, 20000);

  req.on("close", () => {
    clearInterval(keepalive);
    store.removeSseClient(res);
  });
});

// ---------------- Isolated MCP Endpoint ----------------

app.post("/mcp", async (req: Request, res: Response) => {
  const sessionId = getHeaderSessionId(req);

  try {
    if (sessionId) {
      const existing = sessions.get(sessionId);
      if (!existing) {
        res.status(404).json({
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message: "Session not found; please re-initialize.",
          },
          id: null,
        });
        return;
      }
      await existing.transport.handleRequest(req, res, req.body);
      return;
    }

    if (!isInitializeRequest(req.body)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: {
          code: -32600,
          message: "Invalid Request: No valid session ID provided and body is not an initialize request.",
        },
        id: null,
      });
      return;
    }

    const server = createBulletinMcpServer(store);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (newSessionId) => {
        sessions.set(newSessionId, { transport, server });
      },
    });

    transport.onclose = () => {
      if (transport.sessionId) {
        sessions.delete(transport.sessionId);
      }
    };

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("Error handling POST /mcp:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "Internal server error",
        },
        id: null,
      });
    }
  }
});

app.get("/mcp", async (req: Request, res: Response) => {
  const sessionId = getHeaderSessionId(req);
  if (!sessionId) {
    res.status(400).send("Missing mcp-session-id header.");
    return;
  }
  const existing = sessions.get(sessionId);
  if (!existing) {
    res.status(404).send("Session not found.");
    return;
  }
  await existing.transport.handleRequest(req, res);
});

app.delete("/mcp", async (req: Request, res: Response) => {
  const sessionId = getHeaderSessionId(req);
  if (!sessionId) {
    res.status(400).send("Missing mcp-session-id header.");
    return;
  }
  const existing = sessions.get(sessionId);
  if (!existing) {
    res.status(404).send("Session not found.");
    return;
  }
  await existing.transport.handleRequest(req, res);
  sessions.delete(sessionId);
});

const isMainModule =
  process.argv[1] &&
  (process.argv[1].endsWith("index.js") || process.argv[1].endsWith("index.ts"));

if (isMainModule) {
  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`bulletin-mcp listening at http://${HOST}:${PORT}/mcp`);
    console.log(`Health check: http://${HOST}:${PORT}/health`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; shutting down bulletin-mcp...`);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
