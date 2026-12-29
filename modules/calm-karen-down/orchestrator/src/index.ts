import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express, { type Request, type Response } from "express";
import { z } from "zod";
import { loadConfig, type OrchestratorConfig } from "./config.js";
import { createLlmProvider } from "./llm/provider.js";
import { GroupChatMcpClient } from "./mcpClient.js";
import { loadPersonaBank } from "./personaSampler.js";
import { RoomLoggerClient } from "./roomLoggerClient.js";
import { SimulationOrchestrator } from "./stateMachine.js";
import { formatExportMarkdown, TelemetryBus } from "./telemetryBus.js";
import { TelemetryInboxWatcher } from "./telemetryInbox.js";
import { TranscriptWatcher } from "./transcriptWatcher.js";

const initBodySchema = z.object({
  preset_id: z.string().optional(),
  claim: z.string().optional(),
  group_name: z.string().optional(),
  citizen_count: z.number().int().min(2).max(10).optional(),
  karen_archetype_id: z.string().optional(),
  max_messages: z.number().int().min(6).max(200).optional(),
  max_conviction_drop_per_turn: z.number().int().min(5).max(25).optional(),
  typing_delay_ms: z.number().int().min(0).max(3000).optional(),
});

const humanChatSchema = z.object({
  text: z.string().min(1).max(2000),
  reply_to_message_id: z.string().nullable().optional(),
});

const externalAgentSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).max(64),
  role: z.enum(["karen", "citizen"]).optional(),
  archetype_label: z.string().optional(),
  tactic_name: z.string().optional(),
  avatar_color: z.string().optional(),
  drawer_title: z.string().optional(),
  initial_conviction: z.number().min(0).max(100).optional(),
  initial_anger: z.number().min(1).max(10).optional(),
});

const externalSessionSchema = z.object({
  room_id: z.string().min(1).max(80).optional(),
  group_name: z.string().optional(),
  claim: z.string().optional(),
  karens: z.array(externalAgentSchema).min(1),
  citizens: z.array(externalAgentSchema).min(1),
  max_messages: z.number().int().min(6).max(200).optional(),
  create_mcp_room: z.boolean().optional(),
  reset_mcp_room: z.boolean().optional(),
});

const externalStatusesSchema = z.object({
  updates: z.array(
    z.object({
      agent_name: z.string().min(1),
      status: z.enum(["IDLE", "READING", "THINKING", "TYPING"]),
      thought_preview: z.string().optional(),
    })
  ),
});

const watchTranscriptsSchema = z.object({
  room_id: z.string().min(1).max(80).optional(),
  agents: z
    .array(
      z.object({
        agent_name: z.string().min(1).max(64),
        transcript_path: z.string().min(1).max(1024),
      })
    )
    .min(1)
    .max(50),
});

export interface OrchestratorServerHandle {
  app: express.Express;
  httpServer: http.Server;
  orchestrator: SimulationOrchestrator;
  mcpClient: GroupChatMcpClient;
  telemetryBus: TelemetryBus;
  close: () => Promise<void>;
}

export async function createOrchestratorServer(
  overrideConfig?: Partial<OrchestratorConfig>
): Promise<OrchestratorServerHandle> {
  const baseConfig = loadConfig();
  const config: OrchestratorConfig = { ...baseConfig, ...overrideConfig };
  const bank = loadPersonaBank(config.personaBankPath);
  const llm = createLlmProvider(config);
  const mcpClient = new GroupChatMcpClient(config.mcpServerUrl);
  const roomLogger = new RoomLoggerClient(config.mcpServerUrl);

  const orchestrator = new SimulationOrchestrator({
    config,
    bank,
    mcpClient,
    llm,
  });

  const app = express();
  app.use(express.json());
  const httpServer = http.createServer(app);
  const telemetryBus = new TelemetryBus(httpServer, () => orchestrator.getSnapshot());
  orchestrator.attachTelemetryBus(telemetryBus);
  const transcriptWatcher = new TranscriptWatcher(orchestrator);
  const telemetryInbox = new TelemetryInboxWatcher({
    inboxDir: config.telemetryInboxDir,
    orchestrator,
    transcriptWatcher,
    validateSession: (raw) => {
      const parsed = externalSessionSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
    validateStatuses: (raw) => {
      const parsed = externalStatusesSchema.safeParse(raw);
      return parsed.success ? parsed.data.updates : null;
    },
    validateWatchTranscripts: (raw) => {
      const parsed = watchTranscriptsSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
    onWatchTranscripts: (targetRoomId, agents) => {
      if (targetRoomId) {
        roomLogger.registerWatchTranscripts(targetRoomId, agents);
      }
    },
  });
  let lastLoggedSnapshotKey: string | null = null;
  const unsubscribeBus = telemetryBus.onBroadcast((event) => {
    telemetryInbox.scheduleStateFlush();
    const snap = orchestrator.getSnapshot();
    const roomId = snap.room_id;
    if (!roomId) return;

    if (event.type === "agent_thought") {
      const p = event.payload;
      roomLogger.logEvent({
        room_id: roomId,
        source: "karen",
        category: "thinking",
        event: "private_thought",
        agent: p.agent_name,
        dedupeKey: `thought:${p.entry_id}`,
        summary: p.thought_preview || `${p.agent_name} ${p.decision}`,
        timestamp: p.timestamp,
        data: p as unknown as Record<string, unknown>,
      });
    } else if (event.type === "agent_status") {
      const p = event.payload;
      roomLogger.logEvent({
        room_id: roomId,
        source: "karen",
        category: "status",
        event: "agent_status",
        agent: p.agent_name,
        summary: `${p.agent_name}: ${p.status}${p.thought_preview ? ` — ${p.thought_preview}` : ""}`,
        timestamp: p.updated_at,
        data: p as unknown as Record<string, unknown>,
      });
    } else if (event.type === "karen_metrics") {
      const p = event.payload;
      const ts = new Date().toISOString();
      roomLogger.logEvent({
        room_id: roomId,
        source: "karen",
        category: "metrics",
        event: "karen_metrics",
        agent: p.karen_name,
        summary: `${p.karen_name} conviction=${p.conviction_score}% anger=${p.anger_level}/10 (${p.simulation_status}${p.end_reason ? `:${p.end_reason}` : ""})`,
        timestamp: ts,
        data: p as unknown as Record<string, unknown>,
      });
      if (p.simulation_status === "completed" && snap.agents.length > 0) {
        const key = `${snap.session_id}:completed:${snap.agents.length}:${snap.scenario.claim}`;
        if (key !== lastLoggedSnapshotKey) {
          lastLoggedSnapshotKey = key;
          roomLogger.logEvent({
            room_id: roomId,
            source: "karen",
            category: "simulation",
            event: "karen_session_snapshot",
            agent: null,
            summary: `Karen session completed: ${snap.scenario.group_name} (${snap.agents.length} agents)`,
            timestamp: ts,
            data: snap as unknown as Record<string, unknown>,
          });
        }
      }
    } else if (event.type === "session_snapshot") {
      const p = event.payload;
      if (p.agents.length > 0) {
        const key = `${p.session_id}:${p.status}:${p.agents.length}:${p.scenario.claim}`;
        if (key !== lastLoggedSnapshotKey) {
          lastLoggedSnapshotKey = key;
          roomLogger.logEvent({
            room_id: roomId,
            source: "karen",
            category: "simulation",
            event: "karen_session_snapshot",
            agent: null,
            summary: `Karen session ${p.status}: ${p.scenario.group_name} (${p.agents.length} agents)`,
            data: p as unknown as Record<string, unknown>,
          });
        }
      }
    }

    if (snap.agents.length > 0) {
      roomLogger.pushSnapshot(roomId, snap);
    }
  });

  // Boot cleanly in observer mode waiting for /swarm (and mirror any external /swarm MCP posts/resets)
  await orchestrator.initEmptySwarmSession();
  telemetryInbox.start();
  mcpClient.subscribePublicMessages(
    (msg) => {
      orchestrator.handleIncomingPublicMcpMessage(msg);
    },
    (info) => {
      orchestrator.handleExternalRoomCreated(info);
    },
    (activity) => {
      orchestrator.handleExternalAgentActivity(activity);
    }
  );

  app.get("/health", (_req: Request, res: Response) => {
    const snap = orchestrator.getSnapshot();
    res.json({
      status: "ok",
      server: "calm-karen-down-orchestrator",
      mcpServerUrl: config.mcpServerUrl,
      provider: config.provider,
      impulseModel: config.impulseModel,
      chatModel: config.chatModel,
      sessionId: snap.session_id,
      simulationStatus: snap.status,
    });
  });

  app.get("/api/config", (_req: Request, res: Response) => {
    res.json({
      provider: config.provider,
      impulse_model: config.impulseModel,
      chat_model: config.chatModel,
      temperature: config.temperature,
      presets: bank.scenario_presets,
      karens: bank.karens.map((k) => ({
        id: k.id,
        name: k.name,
        archetype_label: k.archetype_label,
      })),
    });
  });

  app.get("/api/state", (_req: Request, res: Response) => {
    res.json(orchestrator.getSnapshot());
  });

  app.get("/api/rooms", async (_req: Request, res: Response) => {
    try {
      const rooms = await mcpClient.listRooms();
      res.json({
        active_room_id: orchestrator.getSnapshot().room_id,
        rooms,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/simulation/init", async (req: Request, res: Response) => {
    const parsed = initBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid init config", details: parsed.error.flatten() });
      return;
    }
    try {
      transcriptWatcher.stop();
      const snap = await orchestrator.initSession(parsed.data);
      res.json(snap);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/simulation/start", async (_req: Request, res: Response) => {
    try {
      res.json(await orchestrator.start());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/simulation/pause", (_req: Request, res: Response) => {
    res.json(orchestrator.pause());
  });

  app.post("/api/simulation/resume", async (_req: Request, res: Response) => {
    try {
      res.json(await orchestrator.resume());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/simulation/step", async (_req: Request, res: Response) => {
    try {
      res.json(await orchestrator.stepOneTurn());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/simulation/reset", async (_req: Request, res: Response) => {
    try {
      transcriptWatcher.stop();
      res.json(await orchestrator.reset());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/chat/human", async (req: Request, res: Response) => {
    const parsed = humanChatSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid message", details: parsed.error.flatten() });
      return;
    }
    try {
      const message = await orchestrator.sendHumanMessage(
        parsed.data.text,
        parsed.data.reply_to_message_id ?? null
      );
      res.json({ ok: true, message });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/export/json", (_req: Request, res: Response) => {
    const snap = orchestrator.getSnapshot();
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="calm-karen-down-${snap.session_id}.json"`
    );
    res.json(snap);
  });

  app.get("/api/export/markdown", (_req: Request, res: Response) => {
    const snap = orchestrator.getSnapshot();
    const md = formatExportMarkdown(snap);
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="calm-karen-down-${snap.session_id}.md"`
    );
    res.send(md);
  });

  // Write-only UI telemetry push endpoints for external /swarm workers (never exposed via MCP)
  app.post("/api/telemetry/session", async (req: Request, res: Response) => {
    const parsed = externalSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid external session payload", details: parsed.error.flatten() });
      return;
    }
    try {
      transcriptWatcher.stop();
      const snap = await orchestrator.registerExternalSession(parsed.data);
      res.json(snap);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/telemetry/watch-transcripts", (req: Request, res: Response) => {
    const parsed = watchTranscriptsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid watch-transcripts payload", details: parsed.error.flatten() });
      return;
    }
    const targetRoomId = parsed.data.room_id ?? orchestrator.getSnapshot().room_id;
    transcriptWatcher.watch(targetRoomId, parsed.data.agents);
    if (targetRoomId) {
      roomLogger.registerWatchTranscripts(targetRoomId, parsed.data.agents);
    }
    res.json({ ok: true, watching: parsed.data.agents.length });
  });

  app.post("/api/telemetry/status", (req: Request, res: Response) => {
    const { agent_name, status, thought_preview } = req.body ?? {};
    if (typeof agent_name === "string" && typeof status === "string") {
      orchestrator.pushExternalStatus(
        agent_name,
        status as any,
        typeof thought_preview === "string" ? thought_preview : ""
      );
    }
    res.json({ ok: true });
  });

  app.post("/api/telemetry/statuses", (req: Request, res: Response) => {
    const parsed = externalStatusesSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid statuses payload", details: parsed.error.flatten() });
      return;
    }
    orchestrator.pushExternalStatuses(parsed.data.updates);
    res.json({ ok: true });
  });

  app.post("/api/telemetry/thought", (req: Request, res: Response) => {
    if (req.body && typeof req.body.agent_name === "string") {
      orchestrator.pushExternalThought(req.body);
    }
    res.json({ ok: true });
  });

  app.post("/api/telemetry/karen-metrics", (req: Request, res: Response) => {
    if (req.body && typeof req.body === "object") {
      orchestrator.pushExternalKarenMetrics(req.body);
    }
    res.json({ ok: true });
  });

  // Serve built React Web Portal if present
  if (fs.existsSync(config.webDistDir)) {
    app.use(express.static(config.webDistDir));
    app.get("*", (req: Request, res: Response, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/ws")) {
        next();
        return;
      }
      res.sendFile(path.join(config.webDistDir, "index.html"));
    });
  }

  return {
    app,
    httpServer,
    orchestrator,
    mcpClient,
    telemetryBus,
    close: async () => {
      unsubscribeBus();
      telemetryInbox.stop();
      transcriptWatcher.stop();
      orchestrator.dispose();
      telemetryBus.close();
      await mcpClient.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

const isMainModule =
  process.argv[1] &&
  (process.argv[1].endsWith("index.js") || process.argv[1].endsWith("index.ts"));

if (isMainModule) {
  const cfg = loadConfig();
  createOrchestratorServer()
    .then((handle) => {
      handle.httpServer.listen(cfg.port, cfg.host, () => {
        console.log(`calm-karen-down orchestrator listening at http://${cfg.host}:${cfg.port}/`);
        console.log(`WebSocket telemetry: ws://${cfg.host}:${cfg.port}/ws`);
        console.log(
          `LLM Provider: ${cfg.provider} (impulse=${cfg.impulseModel}, chat=${cfg.chatModel}, temp=${cfg.temperature})`
        );
      });

      const shutdown = async (signal: string) => {
        console.log(`Received ${signal}; shutting down orchestrator...`);
        await handle.close();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown("SIGINT"));
      process.on("SIGTERM", () => void shutdown("SIGTERM"));
    })
    .catch((err) => {
      console.error("Failed to start orchestrator (is bulletin-mcp running?):", err);
      process.exit(1);
    });
}
