import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { BulletinRoomStore } from "./store.js";
import { createBulletinMcpServer } from "./tools.js";
import { UniversalTranscriptWatcher } from "./transcriptWatcher.js";
import {
  createRoomBodySchema,
  internalLogEventBodySchema,
  internalLogSessionBodySchema,
  internalLogSnapshotBodySchema,
  internalWatchTranscriptsBodySchema,
  postRoomMessageBodySchema,
  resetRoomBodySchema,
  RoomError,
  savePovScreenshotBodySchema,
  updateRoomBodySchema,
} from "./types.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";
const DEFAULT_ROOM_NAME = process.env.DEFAULT_ROOM_NAME ?? "Lobby";

export const store = new BulletinRoomStore(DEFAULT_ROOM_NAME, []);
export const transcriptWatcher = new UniversalTranscriptWatcher(store.getRoomLogger(), {
  inboxDir: store.getLogInboxDir(),
});
export const app = express();
app.use(express.json({ limit: "5mb" }));

// Enable CORS for local portal & module UI development
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, mcp-session-id, Accept, Last-Event-ID"
  );
  res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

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
    eventCount: store.getEventCount(),
    logDir: store.getLogDir(),
    logFilePath: store.getLogFilePath(),
    roomsLogDir: store.getRoomsLogDir(),
    logInboxDir: store.getLogInboxDir(),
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
      module: parsed.data.module,
      parent_group: parsed.data.parent_group,
      agent: parsed.data.agent,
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

// ---------------- Unified Portal Read/Stream API ----------------

app.get("/api/rooms", (_req: Request, res: Response) => {
  res.json({
    active_room_id: store.getActiveRoomId(),
    rooms: store.listPortalRooms(),
  });
});

app.get("/api/rooms/:roomId", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  try {
    res.json({
      info: store.getInfo(roomId),
      messages: store.getMessages(undefined, roomId),
    });
  } catch (err) {
    if (err instanceof RoomError) {
      res.status(404).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/rooms/:roomId/messages", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const parsed = postRoomMessageBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid message payload",
      details: parsed.error.flatten(),
    });
    return;
  }
  try {
    const message = store.addMessage(
      parsed.data.sender?.trim() || "You",
      parsed.data.text,
      parsed.data.reply_to_message_id ?? null,
      roomId
    );
    res.status(201).json(message);
  } catch (err) {
    if (err instanceof RoomError) {
      const status = err.message.toLowerCase().includes("not found") ? 404 : 400;
      res.status(status).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.patch("/api/rooms/:roomId", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const parsed = updateRoomBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid room update payload", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json(store.updateRoomMetadata(roomId, parsed.data));
  } catch (err) {
    if (err instanceof RoomError) {
      res.status(404).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/rooms/:roomId/archive", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const agent = typeof req.body?.agent === "string" ? req.body.agent : "portal";
  try {
    res.json(store.archiveRoom(roomId, agent));
  } catch (err) {
    if (err instanceof RoomError) {
      res.status(400).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/rooms/:roomId/unarchive", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const agent = typeof req.body?.agent === "string" ? req.body.agent : "portal";
  try {
    res.json(store.unarchiveRoom(roomId, agent));
  } catch (err) {
    if (err instanceof RoomError) {
      res.status(400).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get("/api/events", (req: Request, res: Response) => {
  const roomId = typeof req.query.roomId === "string" ? req.query.roomId : undefined;
  const mod = typeof req.query.module === "string" ? req.query.module : undefined;
  const action = typeof req.query.action === "string" ? req.query.action : undefined;
  const q = typeof req.query.q === "string" ? req.query.q : undefined;
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
  const limit = rawLimit && Number.isFinite(rawLimit) ? rawLimit : undefined;

  res.json(store.queryEvents({ roomId, module: mod, action, q, limit }));
});

app.get("/api/events/stream", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  store.addPortalSseClient(res);

  const keepalive = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      clearInterval(keepalive);
      store.removePortalSseClient(res);
    }
  }, 15000);

  req.on("close", () => {
    clearInterval(keepalive);
    store.removePortalSseClient(res);
  });
});

app.get("/api/export", (req: Request, res: Response) => {
  const roomId = typeof req.query.roomId === "string" ? req.query.roomId : undefined;
  const mod = typeof req.query.module === "string" ? req.query.module : undefined;
  const jsonl = store.exportEventsJsonl({ roomId, module: mod });
  const safeSlug = (roomId || mod || "all").replace(/[^a-zA-Z0-9_-]+/g, "-");
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="bulletin-events-${safeSlug}.jsonl"`
  );
  res.send(jsonl);
});

app.get("/api/rooms/:roomId/logs", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const listing = store.getRoomLogger().listRoomFiles(roomId);
  if (!listing) {
    res.status(404).json({ error: `No logs found for room "${roomId}".` });
    return;
  }
  res.json(listing);
});

app.get("/api/rooms/:roomId/logs/rooms/:subRoom/:file", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const subRoom = Array.isArray(req.params.subRoom) ? req.params.subRoom[0] : req.params.subRoom;
  const fileName = Array.isArray(req.params.file) ? req.params.file[0] : req.params.file;
  const result = store.getRoomLogger().readRoomFile(roomId, `rooms/${subRoom}/${fileName}`);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.send(result.content);
});

app.get("/api/rooms/:roomId/logs/:file", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const fileName = Array.isArray(req.params.file) ? req.params.file[0] : req.params.file;
  const result = store.getRoomLogger().readRoomFile(roomId, fileName);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.send(result.content);
});

app.post("/api/rooms/:roomId/pov", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const parsed = savePovScreenshotBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid POV screenshot payload", details: parsed.error.flatten() });
    return;
  }
  let resolvedModule: "karen" | "graph" | "minecraft" | "system" = "minecraft";
  try {
    resolvedModule = store.getInfo(roomId).module;
  } catch {
    // Keep default "minecraft" if room isn't in store yet
  }
  const result = store.getRoomLogger().savePovScreenshot({
    room_id: roomId,
    module: resolvedModule,
    bot_name: parsed.data.bot_name,
    image_data_url: parsed.data.image_data_url,
    position: parsed.data.position ?? null,
    layout: parsed.data.layout,
    camera: parsed.data.camera,
    captured_at: parsed.data.captured_at,
  });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true, entry: result.entry });
});

app.get("/api/rooms/:roomId/pov/:file", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.roomId) ? req.params.roomId[0] : req.params.roomId;
  const fileName = Array.isArray(req.params.file) ? req.params.file[0] : req.params.file;
  const result = store.getRoomLogger().readPovScreenshot(roomId, fileName);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.setHeader("Content-Type", result.contentType);
  res.setHeader("Cache-Control", "no-store");
  res.send(result.buffer);
});

app.get("/api/runs", (_req: Request, res: Response) => {
  const recorded = store.getRoomLogger().listRecordedRuns();
  const portalRooms = store.listPortalRooms();
  const activeIds = new Set(
    portalRooms.filter((r) => r.status === "active").map((r) => r.room_id)
  );
  const runs = recorded.map((run) => ({
    ...run,
    is_live:
      activeIds.has(run.run_key) || run.room_ids.some((id) => activeIds.has(id)),
  }));
  res.json({ runs });
});

app.get("/api/runs/:runKey/replay", (req: Request, res: Response) => {
  const runKey = Array.isArray(req.params.runKey) ? req.params.runKey[0] : req.params.runKey;
  const bundle = store.getRoomLogger().getRunReplayBundle(runKey);
  if (bundle) {
    res.json(bundle);
    return;
  }

  // Fallback for pre-patch runs that only exist in store/events.jsonl
  const matchingRooms = store
    .listPortalRooms()
    .filter((r) => r.room_id === runKey || r.parent_group === runKey);
  if (matchingRooms.length === 0) {
    res.status(404).json({ error: `No recorded run or room found for "${runKey}".` });
    return;
  }

  const messages = matchingRooms
    .flatMap((r) => store.getMessages(undefined, r.room_id))
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));

  res.json({
    run_key: runKey,
    folder_name: null,
    module: matchingRooms[0].module,
    room_dir: null,
    has_snapshot: false,
    pre_patch_only: true,
    snapshot: null,
    rooms: matchingRooms,
    events: [],
    messages,
    files: [],
  });
});

// ---------------- Write-Only Internal Logging API (Never Exposed on /mcp) ----------------

app.post("/internal/logs/snapshot", (req: Request, res: Response) => {
  const parsed = internalLogSnapshotBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid log snapshot payload", details: parsed.error.flatten() });
    return;
  }
  const saved = store.getRoomLogger().saveSnapshot({
    room_id: parsed.data.room_id,
    group_id: parsed.data.group_id ?? null,
    module: parsed.data.module,
    snapshot: parsed.data.snapshot,
    updated_at: parsed.data.updated_at,
  });
  if (!saved) {
    res.status(500).json({ error: "Failed to persist snapshot." });
    return;
  }
  res.json({ ok: true, folderKey: saved.folderKey, module: saved.module, roomDir: saved.roomDir });
});

app.post("/internal/logs/session", (req: Request, res: Response) => {
  const parsed = internalLogSessionBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid log session payload", details: parsed.error.flatten() });
    return;
  }
  const session = store.getRoomLogger().ensureSession({
    roomId: parsed.data.room_id,
    groupId: parsed.data.group_id ?? null,
    module: parsed.data.module,
    memberNames: parsed.data.member_names,
    createdAt: parsed.data.created_at,
  });
  res.json({
    ok: true,
    ...(session ?? { folderKey: null, module: null, roomDir: null, bulletinLogPath: null, fullLogPath: null }),
  });
});

app.post("/internal/logs/event", (req: Request, res: Response) => {
  const parsed = internalLogEventBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid log event payload", details: parsed.error.flatten() });
    return;
  }
  const logger = store.getRoomLogger();
  const items = "events" in parsed.data ? parsed.data.events : [parsed.data];
  let logged = 0;
  for (const item of items) {
    const rec = logger.log(item);
    if (rec) logged += 1;
  }
  res.json({ ok: true, logged });
});

app.post("/internal/logs/watch-transcripts", (req: Request, res: Response) => {
  const parsed = internalWatchTranscriptsBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid watch-transcripts payload",
      details: parsed.error.flatten(),
    });
    return;
  }
  const watching = transcriptWatcher.watchRoom({
    room_id: parsed.data.room_id,
    group_id: parsed.data.group_id ?? null,
    module: parsed.data.module,
    agents: parsed.data.agents,
  });
  res.json({ ok: true, watching });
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
  if (store.getLogInboxDir()) {
    transcriptWatcher.start();
  }
  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`bulletin-mcp listening at http://${HOST}:${PORT}/mcp`);
    console.log(`Health check: http://${HOST}:${PORT}/health`);
    if (store.getRoomsLogDir()) {
      console.log(`Room log archive: ${store.getRoomsLogDir()}`);
    }
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; shutting down bulletin-mcp...`);
    transcriptWatcher.stop();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
