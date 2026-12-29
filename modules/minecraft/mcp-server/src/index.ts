import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express, { type Request, type Response } from "express";
import { BotManager } from "./bot-manager.js";
import { BulletinBridge } from "./bulletin-bridge.js";
import { loadConfig } from "./config.js";
import { MinecraftRoomLogger, MinecraftSessionTracker } from "./room-logger.js";
import { createMcpServer } from "./tools.js";
import { ViewerManager } from "./viewer-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const viewerDistDir = path.join(__dirname, "public");
const prismarinePublicDir = path.resolve(
  __dirname,
  "..",
  "node_modules",
  "prismarine-viewer",
  "public"
);

const config = loadConfig();
const botManager = new BotManager(config);
const roomLogger = new MinecraftRoomLogger(config.bulletinUrl);
const sessionTracker = new MinecraftSessionTracker(
  roomLogger,
  `${config.mcHost}:${config.mcPort}`
);
const bulletinBridge = new BulletinBridge(
  config,
  async (msg, chatPrefix) => {
    await botManager.mirrorBulletinMessage(msg.sender, msg.text, chatPrefix);
  },
  roomLogger
);

botManager.onBotSpawn((entry) => {
  const roomId = bulletinBridge.getStatus().effectiveRoomId ?? "default";
  const pos = entry.bot.entity
    ? {
        x: Math.round(entry.bot.entity.position.x * 10) / 10,
        y: Math.round(entry.bot.entity.position.y * 10) / 10,
        z: Math.round(entry.bot.entity.position.z * 10) / 10,
      }
    : null;
  roomLogger.logEvent({
    room_id: roomId,
    source: "minecraft",
    category: "status",
    event: "mc_bot_spawned",
    agent: entry.name,
    summary: `${entry.name} spawned at ${pos ? `(${pos.x}, ${pos.y}, ${pos.z})` : "world"}`,
    data: {
      bot_name: entry.name,
      host: entry.host,
      port: entry.port,
      version: entry.bot.version,
      position: pos,
      health: entry.bot.health,
      food: entry.bot.food,
      gameMode: entry.bot.game?.gameMode ?? null,
    },
  });
  sessionTracker.recordBotSpawn(roomId, {
    bot_name: entry.name,
    position: pos,
    health: entry.bot.health,
    food: entry.bot.food,
    gameMode: entry.bot.game?.gameMode ?? null,
  });
});

botManager.onBotDisconnect((botName, reason) => {
  const roomId = bulletinBridge.getStatus().effectiveRoomId ?? "default";
  roomLogger.logEvent({
    room_id: roomId,
    source: "minecraft",
    category: "status",
    event: "mc_bot_disconnected",
    agent: botName,
    summary: `${botName} disconnected (${reason})`,
    data: { bot_name: botName, reason },
  });
  sessionTracker.recordBotDisconnect(roomId, botName);
});

botManager.setHumanChatHandler((event) => {
  void bulletinBridge.forwardHumanChat(event);
});
bulletinBridge.start();

const app = express();
app.use(express.json());
const httpServer = http.createServer(app);
const viewerManager = new ViewerManager(httpServer, botManager, config);

function sendViewerHtml(res: Response, baseHref: string | null): void {
  const htmlPath = path.join(viewerDistDir, "viewer.html");
  if (!fs.existsSync(htmlPath)) {
    res
      .status(503)
      .send("Viewer bundle not built. Run `npm run build` in modules/minecraft/mcp-server.");
    return;
  }
  let html = fs.readFileSync(htmlPath, "utf8");
  if (baseHref) {
    html = html.replace("<head>", `<head>\n  <base href="${baseHref}" />`);
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(html);
}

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

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    server: "minecraft-mcp-server",
    minecraft: {
      host: config.mcHost,
      port: config.mcPort,
      auth: config.mcAuth,
      version: config.mcVersion ?? "auto",
    },
    activeSessions: sessions.size,
    activeBots: botManager.listBots(),
    bulletin: bulletinBridge.getStatus(),
    viewer: viewerManager.getStatus(),
  });
});

app.get("/api/viewer/status", (_req: Request, res: Response) => {
  res.json(viewerManager.getStatus());
});

app.use("/viewer", express.static(viewerDistDir, { index: false, redirect: false }));
app.use("/viewer", express.static(prismarinePublicDir, { index: false, redirect: false }));

app.get("/viewer", (req: Request, res: Response) => {
  const pathname = req.originalUrl.split("?")[0] ?? "";
  sendViewerHtml(res, pathname.endsWith("/") ? null : "viewer/");
});

app.get("/viewer/:botName", (req: Request, res: Response) => {
  const botName = Array.isArray(req.params.botName)
    ? req.params.botName[0]
    : req.params.botName;
  if (botName && botName.includes(".")) {
    res.status(404).send("Not found");
    return;
  }
  const pathname = req.originalUrl.split("?")[0] ?? "";
  sendViewerHtml(res, pathname.endsWith("/") ? "../../" : "../");
});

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

    const server = createMcpServer(
      botManager,
      bulletinBridge,
      viewerManager,
      roomLogger,
      sessionTracker
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (newSessionId) => {
        sessions.set(newSessionId, { transport, server });
      },
    });

    // Keep bots alive across client reconnects; only clean up the HTTP session entry.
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

httpServer.listen(config.port, config.host, () => {
  console.log(
    `minecraft-mcp-server listening at http://${config.host}:${config.port}/mcp (health: http://${config.host}:${config.port}/health)`
  );
  console.log(
    `Target Minecraft server: ${config.mcHost}:${config.mcPort} (auth=${config.mcAuth}, version=${config.mcVersion ?? "auto"})`
  );
  if (config.viewerEnabled) {
    console.log(
      `Remote viewer live feed: http://${config.host}:${config.port}/viewer/ (socket.io: /socket.io)`
    );
  }
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}; disconnecting bots and shutting down...`);
  viewerManager.close();
  void bulletinBridge.close();
  botManager.disconnectAll();
  httpServer.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
