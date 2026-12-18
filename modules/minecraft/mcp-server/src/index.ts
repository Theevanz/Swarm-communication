import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express, { type Request, type Response } from "express";
import { BotManager } from "./bot-manager.js";
import { BulletinBridge } from "./bulletin-bridge.js";
import { loadConfig } from "./config.js";
import { createMcpServer } from "./tools.js";

const config = loadConfig();
const botManager = new BotManager(config);
const bulletinBridge = new BulletinBridge(config, async (msg, chatPrefix) => {
  await botManager.mirrorBulletinMessage(msg.sender, msg.text, chatPrefix);
});

botManager.setHumanChatHandler((event) => {
  void bulletinBridge.forwardHumanChat(event);
});
bulletinBridge.start();

const app = express();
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
  });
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

    const server = createMcpServer(botManager, bulletinBridge);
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

const httpServer = app.listen(config.port, config.host, () => {
  console.log(
    `minecraft-mcp-server listening at http://${config.host}:${config.port}/mcp (health: http://${config.host}:${config.port}/health)`
  );
  console.log(
    `Target Minecraft server: ${config.mcHost}:${config.mcPort} (auth=${config.mcAuth}, version=${config.mcVersion ?? "auto"})`
  );
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}; disconnecting bots and shutting down...`);
  void bulletinBridge.close();
  botManager.disconnectAll();
  httpServer.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
