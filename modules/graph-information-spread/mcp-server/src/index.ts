import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express, { type Request, type Response } from "express";
import { loadConfig } from "./config.js";
import { SimulationManager } from "./simulator.js";
import { createMcpServer, initSimulationSchema } from "./tools.js";
import { ToolError } from "./types.js";

const config = loadConfig();
const simulator = new SimulationManager(config);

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
  const snap = simulator.getSnapshot();
  res.json({
    status: "ok",
    server: "graph-information-spread-mcp-server",
    webPortal: `http://${config.host}:${config.port}/`,
    activeSessions: sessions.size,
    simulation: {
      runId: snap.runId,
      status: snap.status,
      currentTurn: snap.currentTurn,
      stats: snap.stats,
    },
  });
});

// ---------------- Web Portal API & SSE ----------------

app.get("/api/state", (_req: Request, res: Response) => {
  res.json(simulator.getSnapshot());
});

app.get("/api/channels", (_req: Request, res: Response) => {
  res.json({
    runId: simulator.getSnapshot().runId,
    channels: simulator.getChannels(),
  });
});

app.get("/api/channels/:room_id/messages", (req: Request, res: Response) => {
  const roomId = Array.isArray(req.params.room_id) ? req.params.room_id[0] : req.params.room_id;
  const result = simulator.getChannelMessages(roomId);
  if (!result) {
    res.status(404).json({ error: `Channel room "${roomId}" not found in active simulation.` });
    return;
  }
  res.json(result);
});

app.get("/events", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  simulator.addSseClient(res);

  const keepalive = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      clearInterval(keepalive);
      simulator.removeSseClient(res);
    }
  }, 20000);

  req.on("close", () => {
    clearInterval(keepalive);
    simulator.removeSseClient(res);
  });
});

app.post("/api/simulation/init", async (req: Request, res: Response) => {
  try {
    const parsed = initSimulationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid simulation configuration",
        details: parsed.error.flatten(),
      });
      return;
    }
    const snapshot = await simulator.initSimulation(parsed.data);
    res.json(snapshot);
  } catch (err) {
    if (err instanceof ToolError) {
      res.status(400).json({ error: err.message, hint: err.hint, details: err.details });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/simulation/start", (_req: Request, res: Response) => {
  try {
    res.json(simulator.startSimulation());
  } catch (err) {
    if (err instanceof ToolError) {
      res.status(400).json({ error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/simulation/advance", async (_req: Request, res: Response) => {
  res.json(await simulator.advanceTurn());
});

app.get("/api/logs/jsonl", (_req: Request, res: Response) => {
  const filePath = simulator.getLogFilePath();
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: "No simulation JSONL log file exists yet." });
    return;
  }
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.download(filePath);
});

// ---------------- Streamable HTTP MCP ----------------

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

    const server = createMcpServer(simulator);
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

// ---------------- Static Web Portal ----------------

if (fs.existsSync(config.webDir)) {
  app.use(express.static(config.webDir));
} else {
  console.warn(`Warning: webDir not found at ${config.webDir}`);
}

export { app, config, simulator };

const isMainModule =
  process.argv[1] &&
  (process.argv[1].endsWith("index.js") || process.argv[1].endsWith("index.ts"));

if (isMainModule) {
  const httpServer = app.listen(config.port, config.host, () => {
    console.log(
      `graph-information-spread-mcp-server listening at http://${config.host}:${config.port}/mcp`
    );
    console.log(
      `Web Portal: http://${config.host}:${config.port}/ (health: http://${config.host}:${config.port}/health)`
    );
    console.log(`JSONL logs directory: ${config.logDir}`);
    console.log(`Core bulletin-mcp (agent talk): ${config.bulletinUrl}`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; shutting down graph-information-spread...`);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
