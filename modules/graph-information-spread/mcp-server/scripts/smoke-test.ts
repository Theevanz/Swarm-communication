import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express from "express";
import { z } from "zod";
import { type BulletinBus, type BulletinMessage, type BulletinRoom, HttpBulletinBus } from "../src/bulletin.js";
import {
  computeBeliefUpdate,
  conversionProbability,
  DEFAULT_PERSUASION,
  generateTraits,
  rollConversion,
} from "../src/persuasion.js";
import { SimulationManager } from "../src/simulator.js";
import { buildTopology } from "../src/topology.js";
import { ToolError } from "../src/types.js";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "graph-info-spread-smoke-"));
process.env.LOG_DIR = tempDir;
const { app, simulator } = await import("../src/index.js");

/** In-memory BulletinBus for deterministic unit tests (mirrors Core bulletin-mcp behaviour). */
class InMemoryBulletinBus implements BulletinBus {
  rooms = new Map<string, { info: BulletinRoom; messages: BulletinMessage[]; seq: number }>();
  listeners = new Set<(m: BulletinMessage) => void>();

  async ping(): Promise<void> {}

  async createRoom(opts: {
    room_id: string;
    name: string;
    topic: string;
    member_names: string[];
  }): Promise<BulletinRoom> {
    if (this.rooms.has(opts.room_id)) {
      throw new Error(`Room "${opts.room_id}" already exists`);
    }
    const info: BulletinRoom = {
      room_id: opts.room_id,
      name: opts.name,
      topic: opts.topic,
      member_names: [...opts.member_names],
    };
    this.rooms.set(opts.room_id, { info, messages: [], seq: 0 });
    return info;
  }

  async getMessages(roomId: string): Promise<BulletinMessage[]> {
    const r = this.rooms.get(roomId);
    if (!r) throw new Error(`Room "${roomId}" not found`);
    return r.messages.map((m) => ({ ...m }));
  }

  async postMessage(
    roomId: string,
    sender: string,
    text: string,
    replyTo?: string | null
  ): Promise<BulletinMessage> {
    const r = this.rooms.get(roomId);
    if (!r) throw new Error(`Room "${roomId}" not found`);
    r.seq += 1;
    const msg: BulletinMessage = {
      room_id: roomId,
      message_id: `msg_${String(r.seq).padStart(3, "0")}`,
      sender,
      text,
      timestamp: new Date().toISOString(),
      reply_to_message_id: replyTo ?? null,
    };
    r.messages.push(msg);
    for (const cb of this.listeners) cb(msg);
    return { ...msg };
  }

  subscribe(onMessage: (m: BulletinMessage) => void): () => void {
    this.listeners.add(onMessage);
    return () => this.listeners.delete(onMessage);
  }
}

/** Part A: Pure seeded persuasion math unit tests. */
function runPersuasionUnitTests(): void {
  const t1 = generateTraits("seed-42", "agent_2");
  const t2 = generateTraits("seed-42", "agent_2");
  assert.deepEqual(t1, t2, "Traits must be deterministic per seed + agent");
  assert.ok(t1.skepticism >= 0.1 && t1.skepticism <= 0.55);
  assert.ok(t1.priorBelief >= 15 && t1.priorBelief <= 35);

  const cfg = { ...DEFAULT_PERSUASION };
  assert.equal(conversionProbability(64.9, cfg), 0, "Below threshold 65 must have 0 conversion probability");
  assert.equal(conversionProbability(65, cfg), 0.5, "Exactly at threshold 65 must be 0.5");
  assert.ok(conversionProbability(80, cfg) > 0.95, "At 80 conversion probability must be > 0.95");

  // Average agent under DEFAULT_PERSUASION converts reliably within ~2 solid pitches
  const p1 = computeBeliefUpdate({
    seed: "fast-demo",
    turn: 2,
    agent: "agent_2",
    from: "agent_1",
    belief: 25,
    skepticism: 0.32,
    trust: 0.8,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 4, addresses_doubts: 3, plausibility: 4, tone: 4 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  const p2 = computeBeliefUpdate({
    seed: "fast-demo",
    turn: 3,
    agent: "agent_2",
    from: "agent_1",
    belief: p1.beliefAfter,
    skepticism: 0.32,
    trust: p1.trustAfter,
    priorPitchesFromSender: 1,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 4, addresses_doubts: 5, plausibility: 4, tone: 5 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  assert.ok(p2.beliefAfter >= 65, `Expected belief >= 65 after 2 solid pitches, got ${p2.beliefAfter}`);
  assert.ok(conversionProbability(p2.beliefAfter, cfg) > 0.85, "Conversion probability after 2 solid pitches must be > 0.85");

  // Determinism of belief update & conversion roll
  const updA = computeBeliefUpdate({
    seed: "seed-42",
    turn: 2,
    agent: "agent_2",
    from: "agent_1",
    belief: 20,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 5, addresses_doubts: 4, plausibility: 4, tone: 5 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  const updB = computeBeliefUpdate({
    seed: "seed-42",
    turn: 2,
    agent: "agent_2",
    from: "agent_1",
    belief: 20,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 5, addresses_doubts: 4, plausibility: 4, tone: 5 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  assert.deepEqual(updA, updB, "computeBeliefUpdate must be deterministic");
  assert.ok(updA.trustAfter > 0.7, "High quality pitch increases trust");

  const rA = rollConversion("seed-42", 2, "agent_2", "agent_1", 84, cfg);
  const rB = rollConversion("seed-42", 2, "agent_2", "agent_1", 84, cfg);
  assert.deepEqual(rA, rB, "rollConversion must be deterministic");

  // Backfire test: pushy tone (1) + low quality hurts more and erodes trust
  const calmLow = computeBeliefUpdate({
    seed: "backfire-seed",
    turn: 2,
    agent: "agent_2",
    from: "agent_1",
    belief: 40,
    skepticism: 0.5,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 1, addresses_doubts: 1, plausibility: 2, tone: 4 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  const pushyLow = computeBeliefUpdate({
    seed: "backfire-seed",
    turn: 2,
    agent: "agent_2",
    from: "agent_1",
    belief: 40,
    skepticism: 0.5,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 1, addresses_doubts: 1, plausibility: 2, tone: 1 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  assert.equal(pushyLow.pushy, true);
  assert.ok(pushyLow.gain < calmLow.gain, "Pushy low-quality pitch must backfire with larger negative gain");
  assert.ok(pushyLow.trustAfter < calmLow.trustAfter, "Pushy low-quality pitch must erode trust more");

  // Social proof bonus when multiple pitchers pitch in the same turn
  const single = computeBeliefUpdate({
    seed: "sp-seed",
    turn: 2,
    agent: "agent_4",
    from: "agent_2",
    belief: 30,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 3, addresses_doubts: 3, plausibility: 3, tone: 3 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  const triple = computeBeliefUpdate({
    seed: "sp-seed",
    turn: 2,
    agent: "agent_4",
    from: "agent_2",
    belief: 30,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 3,
    rubric: { evidence: 3, addresses_doubts: 3, plausibility: 3, tone: 3 },
    didResearch: false,
    alreadyResearched: false,
    cfg,
  });
  assert.equal(single.socialProof, 0);
  assert.ok(triple.socialProof > 0, "Multiple distinct pitchers must add social proof bonus");

  // One-time research only fires when belief >= 35 and not alreadyResearched
  const tooLow = computeBeliefUpdate({
    seed: "res-seed",
    turn: 2,
    agent: "agent_2",
    from: "agent_1",
    belief: 20,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 0,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 4, addresses_doubts: 4, plausibility: 4, tone: 4 },
    didResearch: true,
    alreadyResearched: false,
    cfg,
  });
  assert.equal(tooLow.researched, false);
  assert.equal(tooLow.researchDelta, 0);

  const curious = computeBeliefUpdate({
    seed: "res-seed",
    turn: 3,
    agent: "agent_2",
    from: "agent_1",
    belief: 45,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 1,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 4, addresses_doubts: 4, plausibility: 4, tone: 4 },
    didResearch: true,
    alreadyResearched: false,
    cfg,
  });
  assert.equal(curious.researched, true);
  assert.notEqual(curious.researchDelta, 0);

  const repeatResearch = computeBeliefUpdate({
    seed: "res-seed",
    turn: 4,
    agent: "agent_2",
    from: "agent_1",
    belief: 60,
    skepticism: 0.4,
    trust: 0.7,
    priorPitchesFromSender: 2,
    distinctPitchersThisTurn: 1,
    rubric: { evidence: 4, addresses_doubts: 4, plausibility: 4, tone: 4 },
    didResearch: true,
    alreadyResearched: true,
    cfg,
  });
  assert.equal(repeatResearch.researched, false);
  assert.equal(repeatResearch.researchDelta, 0);

  console.log("✓ Part A passed (Persuasion unit tests: determinism, threshold 65, fast 2-turn conversion, backfire, social proof, research)");
}

/** Part B: SimulationManager unit tests with InMemoryBulletinBus. */
async function runSimulatorUnitTests(tempLogDir: string): Promise<void> {
  // Topology sanity checks
  const sw = buildTopology({
    topology: "small_world",
    agent_count: 10,
    k: 4,
    beta: 0.2,
    directed: false,
    seed: "sw-seed-42",
    seed_information: "test",
  });
  assert.equal(sw.nodes.length, 10);
  assert.equal(sw.edges.length, 20);

  const er1 = buildTopology({
    topology: "erdos_renyi",
    agent_count: 10,
    p: 0.3,
    directed: false,
    seed: "er-seed-99",
    seed_information: "test",
  });
  const er2 = buildTopology({
    topology: "erdos_renyi",
    agent_count: 10,
    p: 0.3,
    directed: false,
    seed: "er-seed-99",
    seed_information: "test",
  });
  assert.deepEqual(er1.edges, er2.edges);

  // 4-node directed persuasion run
  const bus = new InMemoryBulletinBus();
  const sim = new SimulationManager(
    {
      port: 0,
      host: "127.0.0.1",
      logDir: tempLogDir,
      webDir: path.resolve(process.cwd(), "../web"),
      bulletinUrl: "http://127.0.0.1:3000",
    },
    bus
  );

  const snapInit = await sim.initSimulation({
    topology: "custom",
    agent_names: ["agent_1", "agent_2", "agent_3", "agent_4"],
    directed: true,
    adjacency: {
      agent_1: ["agent_2", "agent_3"],
      agent_2: ["agent_4"],
      agent_3: ["agent_4"],
    },
    seed: "unit-sim-seed",
    seed_agents: ["agent_1"],
    seed_information: "Creatine monohydrate is safe and backed by extensive research.",
    max_turns: 10,
    auto_start: true,
    persuasion: { noiseSigma: 0, threshold: 80, maxPitchesPerEdge: 4, baseGain: 45 },
  });

  assert.equal(snapInit.status, "waiting_for_agents");
  assert.equal(snapInit.stats.roomsOpened, 0, "No bulletin rooms should exist before agents talk");
  assert.equal(bus.rooms.size, 0);

  sim.registerAgent("agent_1");
  sim.registerAgent("agent_2");
  sim.registerAgent("agent_3");
  const reg4 = sim.registerAgent("agent_4");
  assert.equal(reg4.simulationStatus, "running");
  assert.equal(reg4.currentTurn, 2);
  assert.equal(sim.getSnapshot().stats.roomsOpened, 0, "Still 0 rooms before first open_room");

  // Turn 2 Pitch Phase
  const w1 = await sim.waitForTurn({ agent_name: "agent_1", last_seen_step: 0, timeout_ms: 1000 });
  assert.equal(w1.status, "your_turn");
  assert.equal(w1.phase, "pitch");
  const pitchStep2 = w1.step as number;

  // Topology violation: agent_1 cannot open room with agent_4
  await assert.rejects(
    () => sim.openRoom({ agent_name: "agent_1", neighbor: "agent_4" }),
    (err: unknown) => err instanceof ToolError && err.message.includes("Topology violation")
  );
  assert.equal(sim.getSnapshot().stats.totalBlocked, 1);

  const r12 = (await sim.openRoom({ agent_name: "agent_1", neighbor: "agent_2" })) as { room_id: string };
  const r13 = (await sim.openRoom({ agent_name: "agent_1", neighbor: "agent_3" })) as { room_id: string };
  assert.equal(bus.rooms.size, 2, "Only the 2 active edges opened rooms (agent_2->4 and agent_3->4 remain silent)");

  // Post 1 pitch per room + test duplicate post & non-member post violations
  await bus.postMessage(r12.room_id, "agent_1", "Hey agent_2, creatine is safe and heavily researched.");
  await bus.postMessage(r12.room_id, "agent_1", "Oops, second post in same pitch phase!");
  await bus.postMessage(r12.room_id, "agent_4", "Intruder post from non-member!");
  await bus.postMessage(
    r13.room_id,
    "agent_1",
    "Hey agent_3, systematic trials show creatine monohydrate is safe for healthy adults."
  );

  const endPitch2 = await sim.endTurn({ agent_name: "agent_1" });
  assert.equal(endPitch2.advanced, true);
  assert.equal(endPitch2.phase, "evaluate");

  // Both violations must have been recorded
  assert.equal(sim.getSnapshot().stats.totalBlocked, 3);

  // Turn 2 Evaluate Phase: agent_2 is doubtful (weak rubric -> does NOT convert!), agent_3 gives strong rubric
  const e2 = await sim.waitForTurn({ agent_name: "agent_2", last_seen_step: 0, timeout_ms: 1000 });
  const e3 = await sim.waitForTurn({ agent_name: "agent_3", last_seen_step: 0, timeout_ms: 1000 });
  assert.equal(e2.phase, "evaluate");
  assert.equal(e3.phase, "evaluate");

  const v2 = sim.submitEvaluation({
    agent_name: "agent_2",
    from_agent: "agent_1",
    rubric: { evidence: 2, addresses_doubts: 2, plausibility: 2, tone: 3 },
    private_thought: "I heard it hurts kidneys, not convinced yet.",
  }) as { convinced: boolean; belief_after: number };
  assert.equal(v2.convinced, false, "Weak pitch must NOT propagate along agent_1->agent_2");
  await bus.postMessage(r12.room_id, "agent_2", "Not convinced yet, what about kidney safety?");

  const v3 = sim.submitEvaluation({
    agent_name: "agent_3",
    from_agent: "agent_1",
    rubric: { evidence: 5, addresses_doubts: 5, plausibility: 5, tone: 5 },
    private_thought: "Strong clinical studies, sounds promising.",
  }) as { convinced: boolean; belief_after: number };
  await bus.postMessage(r13.room_id, "agent_3", "That's compelling, tell me a bit more or let me check.");

  await sim.endTurn({ agent_name: "agent_2" });
  const endEval2 = await sim.endTurn({ agent_name: "agent_3" });
  assert.equal(endEval2.advanced, true);
  assert.equal(endEval2.currentTurn, 3);

  // Assert non-linear spread: agent_2 is still neutral on Turn 3!
  const snapT3 = sim.getSnapshot();
  assert.equal(snapT3.nodes.find((n) => n.name === "agent_2")?.status, "neutral");

  // Drive remaining turns until simulation completes or max turns
  for (let round = 0; round < 10 && sim.getSnapshot().status === "running"; round++) {
    const cur = sim.getSnapshot();
    assert.equal(cur.phase, "pitch");
    for (const pitcher of cur.activeAgents) {
      const wt = await sim.waitForTurn({ agent_name: pitcher, last_seen_step: pitchStep2 - 1, timeout_ms: 1000 });
      const tasks = ((wt.tasks as { pitch?: Array<{ neighbor: string }> })?.pitch ?? []);
      for (const task of tasks) {
        if (pitcher === "agent_2" && task.neighbor === "agent_4") {
          // Demonstrate giveUpOn works cleanly
          sim.giveUpOn({ agent_name: pitcher, neighbor: task.neighbor, reason: "Testing give up" });
          continue;
        }
        const rm = (await sim.openRoom({ agent_name: pitcher, neighbor: task.neighbor })) as { room_id: string };
        await bus.postMessage(
          rm.room_id,
          pitcher,
          `Follow-up pitch T${cur.currentTurn}: long-term trials show no kidney harm.`
        );
      }
      await sim.endTurn({ agent_name: pitcher });
    }
    const evalCur = sim.getSnapshot();
    if (evalCur.status !== "running") break;
    assert.equal(evalCur.phase, "evaluate");
    for (const evAgent of evalCur.activeAgents) {
      const wt = await sim.waitForTurn({ agent_name: evAgent, last_seen_step: 0, timeout_ms: 1000 });
      const tasks = ((wt.tasks as { evaluate?: Array<{ from: string; room_id: string }> })?.evaluate ?? []);
      for (const task of tasks) {
        const res = sim.submitEvaluation({
          agent_name: evAgent,
          from_agent: task.from,
          rubric: { evidence: 5, addresses_doubts: 5, plausibility: 5, tone: 5 },
          private_thought: "Checked the trials myself; makes total sense now.",
          did_research: true,
        }) as { state: string };
        await bus.postMessage(task.room_id, evAgent, `Reply (${res.state}): thanks for the studies!`);
      }
      await sim.endTurn({ agent_name: evAgent });
    }
  }

  const finalSnap = sim.getSnapshot();
  assert.ok(finalSnap.stats.informedCount >= 3, "At least agent_1, agent_3, and agent_2/4 should convert over multiple turns");
  assert.ok(finalSnap.stats.roomsOpened <= finalSnap.stats.totalEdges, "1 edge = at most 1 room");

  // Verify every non-seed converted node has belief >= 80 and a matching bulletin message with causedSpread
  for (const node of finalSnap.nodes) {
    if (node.status === "informed" && !node.isSeed) {
      assert.ok(node.belief >= 80, `${node.name} converted with belief ${node.belief} < 80`);
      const spreadMsgs = finalSnap.turns.flatMap((t) => t.messages).filter((m) => m.to === node.name && m.causedSpread);
      assert.ok(spreadMsgs.length >= 1, `${node.name} must have a matching bulletin message with causedSpread=true`);
    }
  }

  // Verify overview & logs redact private thoughts/rubrics/beliefs
  const overviewText = JSON.stringify(sim.getOverview());
  assert.ok(!overviewText.includes("hurt kidneys") && !overviewText.includes("Checked the trials"), "getOverview must not leak private thoughts");
  const logsText = JSON.stringify(sim.getLogs({}));
  assert.ok(!logsText.includes("gateRoll") && !logsText.includes("beliefBefore"), "getLogs must redact private evaluation details");

  // Verify JSONL file parses cleanly
  const logPath = sim.getLogFilePath();
  assert.ok(logPath && fs.existsSync(logPath), "JSONL log file should exist");
  for (const line of fs.readFileSync(logPath, "utf8").trim().split("\n")) {
    JSON.parse(line);
  }

  console.log("✓ Part B passed (SimulationManager: lazy rooms, 1-edge=1-room, violations, non-linear multi-turn persuasion, privacy)");
}

/** Spins up a tiny in-process Bulletin MCP + SSE server for Part C HTTP/MCP integration testing. */
async function startStubBulletinServer(): Promise<{ url: string; bus: InMemoryBulletinBus; close: () => Promise<void> }> {
  const bus = new InMemoryBulletinBus();
  const bApp = express();
  bApp.use(express.json());
  const sseClients = new Set<express.Response>();

  bus.subscribe((msg) => {
    const chunk = `event: message\ndata: ${JSON.stringify(msg)}\n\n`;
    for (const res of Array.from(sseClients)) {
      try {
        res.write(chunk);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  bApp.get("/health", (_req, res) => res.json({ status: "ok" }));
  bApp.get("/admin/messages/stream", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
  });

  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: McpServer }>();
  const makeServer = () => {
    const srv = new McpServer({ name: "stub-bulletin", version: "0.1.0" });
    srv.tool(
      "create_room",
      "create",
      {
        room_id: z.string().optional(),
        name: z.string(),
        topic: z.string().optional(),
        member_names: z.array(z.string()).optional(),
        module: z.string().optional(),
        parent_group: z.string().optional(),
      },
      async (args) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await bus.createRoom({
                room_id: args.room_id ?? randomUUID(),
                name: args.name,
                topic: args.topic ?? "",
                member_names: args.member_names ?? [],
              })
            ),
          },
        ],
      })
    );
    srv.tool("list_rooms", "list", {}, async () => ({
      content: [{ type: "text", text: JSON.stringify(Array.from(bus.rooms.values()).map((r) => r.info)) }],
    }));
    srv.tool("get_messages", "get", { room_id: z.string() }, async (args) => ({
      content: [{ type: "text", text: JSON.stringify(await bus.getMessages(args.room_id)) }],
    }));
    srv.tool(
      "post_message",
      "post",
      { room_id: z.string(), sender: z.string(), text: z.string(), reply_to_message_id: z.string().nullable().optional() },
      async (args) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, message: await bus.postMessage(args.room_id, args.sender, args.text, args.reply_to_message_id) }),
          },
        ],
      })
    );
    return srv;
  };

  bApp.post("/mcp", async (req, res) => {
    const sid = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : undefined;
    if (sid) {
      const ex = sessions.get(sid);
      if (!ex) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      await ex.transport.handleRequest(req, res, req.body);
      return;
    }
    if (!isInitializeRequest(req.body)) {
      res.status(400).json({ error: "not initialize" });
      return;
    }
    const server = makeServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, server });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const httpServer = bApp.listen(0, "127.0.0.1");
  await new Promise<void>((r) => httpServer.once("listening", r));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === "object");
  const url = `http://127.0.0.1:${addr.port}`;
  return {
    url,
    bus,
    close: async () => {
      for (const s of sessions.values()) await s.server.close().catch(() => {});
      for (const res of sseClients) res.end();
      httpServer.closeAllConnections?.();
      await new Promise<void>((r) => httpServer.close(() => r()));
    },
  };
}

/** Part C: Full HTTP + Multi-Session MCP Streamable HTTP + Stub Bulletin integration test. */
async function runHttpAndMcpTests(): Promise<void> {
  const bulletin = await startStubBulletinServer();
  simulator.setBus(new HttpBulletinBus(bulletin.url));

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const webRes = await fetch(`${baseUrl}/`);
    assert.equal(webRes.status, 200);
    const webHtml = await webRes.text();
    assert.ok(webHtml.includes("Graph Information Spread"));
    assert.ok(webHtml.includes("tab-btn-turns") && webHtml.includes("tab-btn-chart"));
    for (const removedId of ["btn-dry-run", "btn-open-config", "tab-btn-rooms", "tab-btn-logs", "config-modal"]) {
      assert.ok(!webHtml.includes(removedId), `Removed UI element ${removedId} must not appear in HTML`);
    }

    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    const clientCoord = new Client({ name: "smoke-coord", version: "0.1.0" });
    const clientWorker = new Client({ name: "smoke-worker", version: "0.1.0" });
    const clientBulletin = new Client({ name: "smoke-bulletin-worker", version: "0.1.0" });
    await clientCoord.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    await clientWorker.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    await clientBulletin.connect(new StreamableHTTPClientTransport(new URL(`${bulletin.url}/mcp`)));

    const toolsList = await clientCoord.listTools();
    const toolNames = toolsList.tools.map((t) => t.name);
    for (const expected of ["init_simulation", "open_room", "submit_evaluation", "give_up_on", "wait_for_turn", "end_turn"]) {
      assert.ok(toolNames.includes(expected), `Expected tool ${expected}`);
    }
    assert.ok(!toolNames.includes("send_message"), "Legacy send_message tool must be removed");

    const initResult = await clientCoord.callTool({
      name: "init_simulation",
      arguments: {
        topology: "custom",
        agent_names: ["agent_1", "agent_2"],
        directed: true,
        adjacency: { agent_1: ["agent_2"] },
        seed: "http-smoke",
        seed_agents: ["agent_1"],
        seed_information: "Creatine is safe and well-studied.",
        persuasion: { noiseSigma: 0, baseGain: 75 },
      },
    });
    assert.ok(!initResult.isError);

    // Register both agents -> opens Turn 2 pitch
    await clientWorker.callTool({ name: "register_agent", arguments: { agent_name: "agent_1" } });
    await clientWorker.callTool({ name: "register_agent", arguments: { agent_name: "agent_2" } });

    const pitchTurn = JSON.parse(
      ((await clientWorker.callTool({
        name: "wait_for_turn",
        arguments: { agent_name: "agent_1", last_seen_step: 0, timeout_ms: 2000 },
      })) as { content: Array<{ text: string }> }).content[0].text
    );
    assert.equal(pitchTurn.phase, "pitch");

    const opened = JSON.parse(
      ((await clientWorker.callTool({
        name: "open_room",
        arguments: { agent_name: "agent_1", neighbor: "agent_2" },
      })) as { content: Array<{ text: string }> }).content[0].text
    ) as { room_id: string };
    assert.ok(opened.room_id.startsWith("gis-"));

    await clientBulletin.callTool({
      name: "post_message",
      arguments: { room_id: opened.room_id, sender: "agent_1", text: "Check out the clinical data on creatine." },
    });
    await clientWorker.callTool({ name: "end_turn", arguments: { agent_name: "agent_1" } });

    const evalTurn = JSON.parse(
      ((await clientWorker.callTool({
        name: "wait_for_turn",
        arguments: { agent_name: "agent_2", last_seen_step: 0, timeout_ms: 2000 },
      })) as { content: Array<{ text: string }> }).content[0].text
    );
    assert.equal(evalTurn.phase, "evaluate");

    await clientWorker.callTool({
      name: "submit_evaluation",
      arguments: {
        agent_name: "agent_2",
        from_agent: "agent_1",
        rubric: { evidence: 5, addresses_doubts: 5, plausibility: 5, tone: 5 },
        private_thought: "Looks solid!",
      },
    });
    await clientBulletin.callTool({
      name: "post_message",
      arguments: { room_id: opened.room_id, sender: "agent_2", text: "Makes sense, I'm convinced." },
    });
    await clientWorker.callTool({ name: "end_turn", arguments: { agent_name: "agent_2" } });

    // Verify new /api/channels & /api/channels/:room_id/messages endpoints
    const chRes = await fetch(`${baseUrl}/api/channels`);
    assert.equal(chRes.status, 200);
    const chBody = (await chRes.json()) as { channels: Array<{ roomId: string; messageCount: number }> };
    assert.equal(chBody.channels.length, 1);
    assert.equal(chBody.channels[0].roomId, opened.room_id);
    assert.equal(chBody.channels[0].messageCount, 2);

    const msgRes = await fetch(`${baseUrl}/api/channels/${encodeURIComponent(opened.room_id)}/messages`);
    assert.equal(msgRes.status, 200);
    const msgBody = (await msgRes.json()) as { messages: Array<{ from: string; message: string }> };
    assert.equal(msgBody.messages.length, 2);

    // Verify dry-run endpoint has been removed
    const dryRes = await fetch(`${baseUrl}/api/simulation/dry-run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step_delay_ms: 90 }),
    });
    assert.equal(dryRes.status, 404, "POST /api/simulation/dry-run must be removed (404)");

    // Cleanly close clients before tearing down servers
    await simulator.dispose();
    await clientCoord.close();
    await clientWorker.close();
    await clientBulletin.close();
    console.log("✓ Part C passed (HTTP + Multi-Session MCP + Stub Bulletin + /api/channels + streamlined UI)");
  } finally {
    await simulator.dispose();
    const sharedLog = simulator.getLogFilePath();
    if (sharedLog && fs.existsSync(sharedLog)) fs.unlinkSync(sharedLog);
    const defaultLogsDir = sharedLog ? path.dirname(sharedLog) : null;
    if (defaultLogsDir && fs.existsSync(defaultLogsDir) && fs.readdirSync(defaultLogsDir).length === 0) {
      fs.rmdirSync(defaultLogsDir);
    }
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    await bulletin.close();
  }
}

async function main(): Promise<void> {
  try {
    runPersuasionUnitTests();
    await runSimulatorUnitTests(tempDir);
    await runHttpAndMcpTests();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Smoke test failed:", err);
  process.exit(1);
});
