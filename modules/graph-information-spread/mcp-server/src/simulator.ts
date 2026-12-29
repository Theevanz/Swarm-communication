import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Response } from "express";
import type { BulletinBus, BulletinMessage } from "./bulletin.js";
import { HttpBulletinBus } from "./bulletin.js";
import type { ServerConfig } from "./config.js";
import {
  computeBeliefUpdate,
  generateTraits,
  normalizeRubric,
  resolvePersuasion,
  rollConversion,
  skepticismLabel,
  stateForBelief,
} from "./persuasion.js";
import { buildTopology, validateAgentName } from "./topology.js";
import {
  type AgentNodeState,
  type BlockedAttempt,
  type Channel,
  type Edge,
  type Evaluation,
  type GraphMetrics,
  type InitSimulationArgs,
  type LogEvent,
  type LogEventType,
  type Phase,
  type Rubric,
  type SimMessage,
  type SimulationConfigSummary,
  type SimulationSnapshot,
  type SimulationStatus,
  ToolError,
  type TurnRecord,
  type TurnWaiter,
} from "./types.js";

function nowIso(): string {
  return new Date().toISOString();
}

interface PitchTask {
  channel_key: string;
  neighbor: string;
  room_id: string | null;
  pitches_so_far: number;
  max_pitches: number;
}

interface EvalTask {
  channel_key: string;
  from: string;
  room_id: string;
  pitch_message_id: string;
  pitch_text: string;
}

export interface SubmitEvaluationArgs {
  agent_name: string;
  from_agent: string;
  rubric: Partial<Rubric>;
  private_thought?: string;
  did_research?: boolean;
}

export class SimulationManager {
  private runId: string | null = null;
  private status: SimulationStatus = "idle";
  private createdAt: string | null = null;
  private simConfig: SimulationConfigSummary | null = null;
  private metrics: GraphMetrics | null = null;
  private nodes = new Map<string, AgentNodeState>();
  private edges: Edge[] = [];
  private channels = new Map<string, Channel>();
  private channelByRoom = new Map<string, Channel>();
  private currentTurn = 0;
  private phase: Phase | null = null;
  private step = 0;
  private activeAgents = new Set<string>();
  private endedTurnAgents = new Set<string>();
  private pitchTasks = new Map<string, PitchTask[]>();
  private pitchRoles = new Map<string, { pitcher: string; target: string }>();
  private pitchRecords = new Map<string, SimMessage>();
  private evalTasks = new Map<string, Map<string, EvalTask>>();
  private evaluatedKeys = new Set<string>();
  private seenMessages = new Set<string>();
  private roomLocks = new Map<string, Promise<void>>();
  private turns: TurnRecord[] = [];
  private logs: LogEvent[] = [];
  private eventSeq = 0;
  private messageSeq = 0;
  private blockedSeq = 0;
  private evalSeq = 0;
  private transitioning = false;
  private logFilePath: string | null = null;
  private remoteLoggingEnabled = false;
  private snapshotDirty = false;
  private snapshotInFlight = false;
  private waiters = new Map<string, Set<TurnWaiter>>();
  private sseClients = new Set<Response>();
  private bus: BulletinBus;
  private unsubscribeBus: (() => void) | null = null;

  constructor(private readonly serverConfig: ServerConfig, bus?: BulletinBus) {
    this.bus = bus ?? new HttpBulletinBus(serverConfig.bulletinUrl);
  }

  setBus(bus: BulletinBus): void {
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    void this.bus.close?.();
    this.bus = bus;
  }

  async dispose(): Promise<void> {
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    this.resolveAllWaiters((agentName) => ({
      status: "reset",
      agent_name: agentName,
      message: "Simulation manager disposed.",
    }));
    await this.bus.close?.();
  }

  // ---------------------------------------------------------------- plumbing

  private resolveAllWaiters(payloadFactory: (agentName: string) => Record<string, unknown>): void {
    for (const [agentName, set] of Array.from(this.waiters.entries())) {
      for (const waiter of Array.from(set)) {
        set.delete(waiter);
        waiter.resolve(payloadFactory(agentName));
      }
      if (set.size === 0) this.waiters.delete(agentName);
    }
  }

  private resolveAgentWaiters(agentName: string, payload: Record<string, unknown>): void {
    const set = this.waiters.get(agentName);
    if (!set || set.size === 0) return;
    for (const waiter of Array.from(set)) {
      set.delete(waiter);
      waiter.resolve(payload);
    }
    if (set.size === 0) this.waiters.delete(agentName);
  }

  private appendLog(
    type: LogEventType,
    data: {
      turn?: number;
      from?: string;
      to?: string;
      message?: string;
      carriesInfo?: boolean;
      causedSpread?: boolean;
      details?: Record<string, unknown>;
    } = {}
  ): LogEvent {
    this.eventSeq += 1;
    const event: LogEvent = {
      seq: this.eventSeq,
      timestamp: nowIso(),
      runId: this.runId ?? "none",
      turn: data.turn ?? this.currentTurn,
      type,
      ...(data.from !== undefined ? { from: data.from } : {}),
      ...(data.to !== undefined ? { to: data.to } : {}),
      ...(data.message !== undefined ? { message: data.message } : {}),
      ...(data.carriesInfo !== undefined ? { carriesInfo: data.carriesInfo } : {}),
      ...(data.causedSpread !== undefined ? { causedSpread: data.causedSpread } : {}),
      ...(data.details !== undefined ? { details: data.details } : {}),
    };
    this.logs.push(event);
    if (this.remoteLoggingEnabled) {
      const category =
        type === "evaluation"
          ? "metrics"
          : type === "message_mirrored" || type === "message_blocked"
            ? "communication"
            : type === "room_opened" || type === "channel_abandoned" || type === "turn_note"
              ? "action"
              : "simulation";
      const agent =
        type === "evaluation"
          ? (data.to ?? null)
          : type === "agent_registered" ||
              type === "room_opened" ||
              type === "channel_abandoned" ||
              type === "turn_note" ||
              type === "message_blocked"
            ? (data.from ?? null)
            : null;
      const roomIdFromDetails =
        data.details && typeof data.details.roomId === "string"
          ? data.details.roomId
          : null;
      const summary =
        data.message
          ? `${type}: ${data.message.slice(0, 110)}`
          : agent
            ? `${type} (${agent}${data.to && data.to !== agent ? ` -> ${data.to}` : ""})`
            : `${type} (turn ${event.turn})`;
      void this.bus.pushLogEvent?.({
        room_id: roomIdFromDetails || this.runId || "graph",
        group_id: this.runId,
        module: "graph",
        source: "graph",
        category,
        event: `graph_${type}`,
        agent,
        summary,
        timestamp: event.timestamp,
        data: {
          seq: event.seq,
          turn: event.turn,
          ...(data.from !== undefined ? { from: data.from } : {}),
          ...(data.to !== undefined ? { to: data.to } : {}),
          ...(data.message !== undefined ? { message: data.message } : {}),
          ...(data.carriesInfo !== undefined ? { carriesInfo: data.carriesInfo } : {}),
          ...(data.causedSpread !== undefined ? { causedSpread: data.causedSpread } : {}),
          ...(data.details ?? {}),
        },
      });
    } else if (this.logFilePath) {
      try {
        fs.appendFileSync(this.logFilePath, `${JSON.stringify(event)}\n`, "utf8");
      } catch (err) {
        console.error("Failed to append JSONL log:", err);
      }
    }
    return event;
  }

  private getInformedNames(): string[] {
    return Array.from(this.nodes.values())
      .filter((n) => n.status === "informed")
      .map((n) => n.name);
  }

  private beliefSnapshot(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const n of this.nodes.values()) out[n.name] = n.belief;
    return out;
  }

  private getNodeOrThrow(agentName: string): AgentNodeState {
    if (this.status === "idle" || !this.runId) {
      throw new ToolError(
        "No simulation is currently initialized.",
        "Call init_simulation first."
      );
    }
    const clean = validateAgentName(agentName);
    const node = this.nodes.get(clean);
    if (!node) {
      throw new ToolError(
        `Agent "${clean}" is not part of the current simulation.`,
        `Valid agent names are: ${Array.from(this.nodes.keys()).join(", ")}`
      );
    }
    return node;
  }

  private currentTurnRecord(): TurnRecord | undefined {
    return this.turns[this.turns.length - 1];
  }

  // ---------------------------------------------------------------- snapshots

  getSnapshot(): SimulationSnapshot {
    const nodesList = Array.from(this.nodes.values()).map((n) => structuredClone(n));
    const informedCount = nodesList.filter((n) => n.status === "informed").length;
    const registeredAgents = nodesList.filter((n) => n.registered).length;
    const channels = Array.from(this.channels.values()).map((c) => structuredClone(c));
    return {
      runId: this.runId,
      status: this.status,
      createdAt: this.createdAt,
      config: this.simConfig ? structuredClone(this.simConfig) : null,
      metrics: this.metrics ? { ...this.metrics } : null,
      nodes: nodesList,
      edges: this.edges.map((e) => ({ ...e })),
      channels,
      currentTurn: this.currentTurn,
      phase: this.phase,
      step: this.step,
      activeAgents: Array.from(this.activeAgents),
      endedTurnAgents: Array.from(this.endedTurnAgents),
      turns: structuredClone(this.turns),
      logs: this.logs.map((l) => ({ ...l })),
      stats: {
        totalAgents: nodesList.length,
        registeredAgents,
        informedCount,
        neutralCount: nodesList.length - informedCount,
        totalMessages: this.messageSeq,
        totalBlocked: this.blockedSeq,
        roomsOpened: channels.filter((c) => c.roomId).length,
        totalEdges: channels.length,
      },
    };
  }

  /** Worker-safe overview: never exposes beliefs, traits or private thoughts. */
  getOverview(): Record<string, unknown> {
    const snap = this.getSnapshot();
    return {
      runId: snap.runId,
      status: snap.status,
      currentTurn: snap.currentTurn,
      phase: snap.phase,
      config: snap.config ? { ...snap.config, persuasion: undefined } : null,
      metrics: snap.metrics,
      stats: snap.stats,
      activeAgents: snap.activeAgents,
      endedTurnAgents: snap.endedTurnAgents,
      agents: snap.nodes.map((n) => ({
        name: n.name,
        registered: n.registered,
        status: n.status,
        isSeed: n.isSeed,
        informedAtTurn: n.informedAtTurn,
        informedBy: n.informedBy,
        neighbors: n.neighbors,
      })),
      edges: snap.edges,
      channels: snap.channels.map((c) => ({
        key: c.key,
        state: c.state,
        room_id: c.roomId,
        pitchCount: c.pitchCount,
        messageCount: c.messageCount,
      })),
      turns: snap.turns.map((t) => ({
        turn: t.turn,
        kind: t.kind,
        pitchers: t.pitchers,
        evaluators: t.evaluators,
        newlyInformed: t.newlyInformed,
        informedCount: t.informedSnapshot.length,
        messageCount: t.messages.length,
        blockedCount: t.blockedAttempts.length,
      })),
    };
  }

  getLogFilePath(): string | null {
    return this.logFilePath;
  }

  getChannels(): Channel[] {
    return Array.from(this.channels.values()).map((c) => structuredClone(c));
  }

  getChannelMessages(roomId: string): { channel: Channel; messages: SimMessage[] } | null {
    const ch = this.channelByRoom.get(roomId);
    if (!ch) return null;
    const messages: SimMessage[] = [];
    for (const turn of this.turns) {
      for (const msg of turn.messages) {
        if (msg.roomId === roomId) {
          messages.push({ ...msg });
        }
      }
    }
    return { channel: structuredClone(ch), messages };
  }

  addSseClient(res: Response): void {
    this.sseClients.add(res);
    res.write(`event: state\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`);
  }

  removeSseClient(res: Response): void {
    this.sseClients.delete(res);
  }

  private broadcastState(): void {
    if (this.sseClients.size === 0) return;
    const payload = `event: state\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`;
    for (const client of Array.from(this.sseClients)) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  private scheduleSnapshotPersist(): void {
    if (!this.runId || (!this.remoteLoggingEnabled && !this.logFilePath)) return;
    this.snapshotDirty = true;
    if (this.snapshotInFlight) return;
    void this.flushSnapshotPersist();
  }

  private async flushSnapshotPersist(): Promise<void> {
    if (this.snapshotInFlight) return;
    this.snapshotInFlight = true;
    try {
      while (this.snapshotDirty && this.runId) {
        this.snapshotDirty = false;
        const runId = this.runId;
        const snap = this.getSnapshot() as unknown as Record<string, unknown>;
        if (this.remoteLoggingEnabled && this.bus.pushSnapshot) {
          await this.bus.pushSnapshot({
            room_id: runId,
            group_id: runId,
            module: "graph",
            snapshot: snap,
          });
        } else if (this.logFilePath) {
          try {
            const dir = path.dirname(this.logFilePath);
            fs.mkdirSync(dir, { recursive: true });
            const target = path.join(dir, "snapshot.json");
            const tmp = path.join(dir, "snapshot.json.tmp");
            fs.writeFileSync(tmp, `${JSON.stringify(snap)}\n`, "utf8");
            fs.renameSync(tmp, target);
          } catch (err) {
            console.error("Failed to persist graph snapshot.json:", err);
          }
        }
      }
    } finally {
      this.snapshotInFlight = false;
    }
  }

  // ---------------------------------------------------------------- init

  async initSimulation(args: InitSimulationArgs): Promise<SimulationSnapshot> {
    const seedInfo = args.seed_information?.trim();
    if (!seedInfo) {
      throw new ToolError(
        "seed_information cannot be empty.",
        "Provide a non-empty seed_information string for the seed agent(s) to spread."
      );
    }

    const built = buildTopology(args);
    const seedInput = args.seed_agents && args.seed_agents.length > 0 ? args.seed_agents : [built.nodes[0]];
    const seedAgents = Array.from(new Set(seedInput.map(validateAgentName)));
    for (const s of seedAgents) {
      if (!built.nodes.includes(s)) {
        throw new ToolError(
          `Seed agent "${s}" does not exist in this topology.`,
          `Valid agent names are: ${built.nodes.join(", ")}`
        );
      }
    }

    try {
      await this.bus.ping();
    } catch (err) {
      throw new ToolError(
        `Core bulletin-mcp is not reachable: ${err instanceof Error ? err.message : String(err)}`,
        "Start Core first (npm start / npm run start:graph from the repo root). Agents talk to each other ONLY through bulletin rooms."
      );
    }

    const maxTurns = Math.max(2, Math.min(50, Math.floor(args.max_turns ?? 20)));
    const autoStart = args.auto_start ?? true;
    const persuasion = resolvePersuasion(args.persuasion);

    // Reset prior simulation
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    this.resolveAllWaiters((agentName) => ({
      status: "reset",
      agent_name: agentName,
      message: "Simulation was reset with a new graph.",
    }));

    const timestamp = nowIso();
    const runId = `run-${timestamp.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 6)}`;
    this.runId = runId;
    this.createdAt = timestamp;
    this.status = "waiting_for_agents";
    this.currentTurn = 1;
    this.phase = null;
    this.step = 0;
    this.activeAgents = new Set();
    this.endedTurnAgents = new Set();
    this.pitchTasks = new Map();
    this.pitchRoles = new Map();
    this.pitchRecords = new Map();
    this.evalTasks = new Map();
    this.evaluatedKeys = new Set();
    this.seenMessages = new Set();
    this.roomLocks = new Map();
    this.channels = new Map();
    this.channelByRoom = new Map();
    this.transitioning = false;
    this.turns = [];
    this.logs = [];
    this.eventSeq = 0;
    this.messageSeq = 0;
    this.blockedSeq = 0;
    this.evalSeq = 0;

    this.remoteLoggingEnabled = false;
    const remoteSession = await this.bus.initLogSession?.({
      room_id: runId,
      group_id: runId,
      module: "graph",
      member_names: built.nodes,
    });
    if (remoteSession?.fullLogPath) {
      this.logFilePath = remoteSession.fullLogPath;
      this.remoteLoggingEnabled = true;
    } else {
      const d = new Date(timestamp);
      const pad = (n: number) => String(n).padStart(2, "0");
      const prefix = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
      const localRunDir = path.join(this.serverConfig.logDir, `${prefix}_${runId}`);
      fs.mkdirSync(localRunDir, { recursive: true });
      this.logFilePath = path.join(localRunDir, "full_log.jsonl");
    }

    this.simConfig = {
      topology: args.topology,
      directed: built.directed,
      seed: built.seed,
      params: built.params,
      seedAgents,
      seedInformation: seedInfo,
      maxTurns,
      autoStart,
      persuasion,
      bulletinUrl: this.serverConfig.bulletinUrl,
    };
    this.metrics = built.metrics;
    this.edges = built.edges;
    this.nodes = new Map();

    const seedSet = new Set(seedAgents);
    built.nodes.forEach((name, idx) => {
      const isSeed = seedSet.has(name);
      const traits = generateTraits(built.seed, name);
      const belief = isSeed ? 100 : traits.priorBelief;
      this.nodes.set(name, {
        name,
        index: idx,
        registered: false,
        status: isSeed ? "informed" : "neutral",
        isSeed,
        informedAtTurn: isSeed ? 1 : null,
        informedBy: null,
        knowledge: isSeed ? [seedInfo] : [],
        neighbors: built.outgoing.get(name) ?? [],
        incomingNeighbors: built.incoming.get(name) ?? [],
        belief,
        beliefState: isSeed ? "convinced" : "unaware",
        traits,
        trust: {},
        researched: false,
        beliefHistory: [{ turn: 1, belief, state: isSeed ? "convinced" : "unaware" }],
        evaluations: [],
        sentMessagesCount: 0,
        receivedMessagesCount: 0,
      });
    });

    // 1 edge = 1 channel = (eventually) 1 bulletin room. Rooms are NOT created yet: only when agents talk.
    for (const e of built.edges) {
      const key = built.directed ? `${e.from}->${e.to}` : [e.from, e.to].sort().join("--");
      if (this.channels.has(key)) continue;
      const [a, b] = built.directed ? [e.from, e.to] : [e.from, e.to].sort();
      this.channels.set(key, {
        key,
        from: a,
        to: b,
        directed: built.directed,
        roomId: null,
        state: "silent",
        openedAtTurn: null,
        pitchCount: {},
        messageCount: 0,
      });
    }

    this.turns.push({
      turn: 1,
      kind: "seed",
      startedAt: timestamp,
      endedAt: timestamp,
      activeAgents: [...seedAgents],
      pitchers: [...seedAgents],
      evaluators: [],
      newlyInformed: [...seedAgents],
      informedSnapshot: [...seedAgents],
      beliefSnapshot: this.beliefSnapshot(),
      messages: [],
      blockedAttempts: [],
      evaluations: [],
    });

    this.appendLog("simulation_init", {
      turn: 0,
      details: {
        topology: args.topology,
        directed: built.directed,
        seed: built.seed,
        params: built.params,
        nodeCount: built.nodes.length,
        edgeCount: built.edges.length,
        maxTurns,
        autoStart,
        persuasion,
        bulletinUrl: this.serverConfig.bulletinUrl,
        nodes: built.nodes,
        edges: built.edges,
        metrics: built.metrics,
        seedAgents,
        seedInformation: seedInfo,
        initialNodes: Array.from(this.nodes.values()).map((n) => ({
          name: n.name,
          index: n.index,
          isSeed: n.isSeed,
          belief: n.belief,
          traits: n.traits,
          neighbors: n.neighbors,
          incomingNeighbors: n.incomingNeighbors,
        })),
      },
    });
    this.appendLog("seed", { turn: 1, message: seedInfo, details: { seedAgents } });

    if (this.bus.subscribe) {
      this.unsubscribeBus = this.bus.subscribe((m: BulletinMessage) => {
        if (this.channelByRoom.has(m.room_id)) {
          void this.syncRoom(m.room_id)
            .then(() => this.broadcastState())
            .catch(() => {});
        }
      });
    }

    this.scheduleSnapshotPersist();
    this.broadcastState();
    return this.getSnapshot();
  }

  // ---------------------------------------------------------------- agents

  registerAgent(agentName: string): Record<string, unknown> {
    const node = this.getNodeOrThrow(agentName);
    const wasRegistered = node.registered;
    node.registered = true;

    if (!wasRegistered) {
      this.appendLog("agent_registered", {
        from: node.name,
        details: { neighbors: node.neighbors, isSeed: node.isSeed },
      });
    }

    if (this.status === "waiting_for_agents" && this.simConfig?.autoStart) {
      if (Array.from(this.nodes.values()).every((n) => n.registered)) {
        this.openTurn(2);
      }
    }

    this.scheduleSnapshotPersist();
    this.broadcastState();
    return {
      runId: this.runId,
      simulationStatus: this.status,
      currentTurn: this.currentTurn,
      bulletin: {
        note: "Talk ONLY through Core `bulletin` rooms handed to you in your tasks. Never call create_room; use the graph tool open_room instead.",
      },
      agent: this.agentView(node),
    };
  }

  startSimulation(): SimulationSnapshot {
    if (this.status === "idle" || !this.simConfig) {
      throw new ToolError("No simulation is initialized.", "Call init_simulation first.");
    }
    if (this.status === "waiting_for_agents") {
      this.openTurn(2);
      this.broadcastState();
    }
    return this.getSnapshot();
  }

  /** What an agent may know about itself (never other agents' beliefs). */
  private agentView(node: AgentNodeState): Record<string, unknown> {
    return {
      name: node.name,
      status: node.status,
      isSeed: node.isSeed,
      informedAtTurn: node.informedAtTurn,
      informedBy: node.informedBy,
      belief: node.belief,
      beliefState: node.beliefState,
      persona: {
        voice: node.traits.voice,
        temperament: skepticismLabel(node.traits.skepticism),
      },
      knowledge: [...node.knowledge],
      neighbors: [...node.neighbors],
      sentMessagesCount: node.sentMessagesCount,
      receivedMessagesCount: node.receivedMessagesCount,
    };
  }

  private tasksFor(agent: string): Record<string, unknown> {
    if (this.phase === "pitch") {
      return {
        pitch: (this.pitchTasks.get(agent) ?? []).map((t) => ({
          ...t,
          room_id: this.channels.get(t.channel_key)?.roomId ?? null,
        })),
      };
    }
    if (this.phase === "evaluate") {
      return { evaluate: Array.from(this.evalTasks.get(agent)?.values() ?? []) };
    }
    return {};
  }

  private turnPayload(node: AgentNodeState): Record<string, unknown> {
    return {
      status: "your_turn",
      turn: this.currentTurn,
      phase: this.phase,
      step: this.step,
      maxTurns: this.simConfig?.maxTurns ?? 20,
      simulationStatus: this.status,
      claim: this.simConfig?.seedInformation,
      agent: this.agentView(node),
      tasks: this.tasksFor(node.name),
      instructions:
        this.phase === "pitch"
          ? "For each pitch task: call open_room (it is idempotent) to get the room_id, read the room for the neighbor's earlier doubts, post ONE persuasion message with bulletin post_message, then call end_turn."
          : "For each evaluate task: read the room on bulletin, call submit_evaluation (private), post ONE public reply in that room matching the verdict guidance, then call end_turn.",
    };
  }

  getAgentState(agentName: string): Record<string, unknown> {
    const node = this.getNodeOrThrow(agentName);
    return {
      runId: this.runId,
      simulationStatus: this.status,
      currentTurn: this.currentTurn,
      phase: this.phase,
      step: this.step,
      maxTurns: this.simConfig?.maxTurns ?? 20,
      isYourTurn:
        this.status === "running" && this.activeAgents.has(node.name) && !this.endedTurnAgents.has(node.name),
      agent: this.agentView(node),
      tasks: this.tasksFor(node.name),
      myPrivateHistory: node.evaluations.slice(-5).map((e) => ({
        turn: e.turn,
        from: e.from,
        beliefBefore: e.beliefBefore,
        beliefAfter: e.beliefAfter,
        thought: e.thought,
      })),
    };
  }

  async waitForTurn(args: {
    agent_name: string;
    last_seen_step?: number;
    timeout_ms?: number;
  }): Promise<Record<string, unknown>> {
    const node = this.getNodeOrThrow(args.agent_name);
    const lastSeenStep = Math.max(0, Math.floor(args.last_seen_step ?? 0));
    const timeoutMs = Math.max(1000, Math.min(120000, Math.floor(args.timeout_ms ?? 30000)));

    if (this.status === "completed") return this.completedPayload(node.name);

    if (
      this.status === "running" &&
      this.step > lastSeenStep &&
      this.activeAgents.has(node.name) &&
      !this.endedTurnAgents.has(node.name)
    ) {
      return this.turnPayload(node);
    }

    return new Promise<Record<string, unknown>>((resolve) => {
      let settled = false;
      let waiterSet = this.waiters.get(node.name);
      if (!waiterSet) {
        waiterSet = new Set();
        this.waiters.set(node.name, waiterSet);
      }
      const waiter: TurnWaiter = {
        agentName: node.name,
        resolve: (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          waiterSet?.delete(waiter);
          if (waiterSet && waiterSet.size === 0) this.waiters.delete(node.name);
          resolve(result);
        },
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        waiterSet?.delete(waiter);
        if (waiterSet && waiterSet.size === 0) this.waiters.delete(node.name);
        resolve({
          status: "timeout",
          agent_name: node.name,
          currentTurn: this.currentTurn,
          phase: this.phase,
          step: this.step,
          simulationStatus: this.status,
        });
      }, timeoutMs);
      waiterSet.add(waiter);
    });
  }

  private completedPayload(agentName: string, reason?: string): Record<string, unknown> {
    const n = this.nodes.get(agentName);
    return {
      status: "completed",
      agent_name: agentName,
      currentTurn: this.currentTurn,
      simulationStatus: this.status,
      ...(reason ? { reason } : {}),
      agent: n ? this.agentView(n) : null,
      summary: {
        informedCount: this.getInformedNames().length,
        totalAgents: this.nodes.size,
        totalMessages: this.messageSeq,
        roomsOpened: Array.from(this.channels.values()).filter((c) => c.roomId).length,
      },
    };
  }

  // ---------------------------------------------------------------- turn / phase engine

  private pitcherFor(ch: Channel): { pitcher: string; target: string } | null {
    if (ch.state === "abandoned") return null;
    const a = this.nodes.get(ch.from)!;
    const b = this.nodes.get(ch.to)!;
    const max = this.simConfig!.persuasion.maxPitchesPerEdge;
    let pair: { pitcher: string; target: string } | null = null;
    if (a.status === "informed" && b.status !== "informed") {
      pair = { pitcher: a.name, target: b.name };
    } else if (!ch.directed && b.status === "informed" && a.status !== "informed") {
      pair = { pitcher: b.name, target: a.name };
    }
    if (!pair) return null;
    if ((ch.pitchCount[pair.pitcher] ?? 0) >= max) return null;
    return pair;
  }

  private computePitchTasks(): Map<string, PitchTask[]> {
    const tasks = new Map<string, PitchTask[]>();
    const max = this.simConfig!.persuasion.maxPitchesPerEdge;
    for (const ch of this.channels.values()) {
      const p = this.pitcherFor(ch);
      if (!p) continue;
      const list = tasks.get(p.pitcher) ?? [];
      list.push({
        channel_key: ch.key,
        neighbor: p.target,
        room_id: ch.roomId,
        pitches_so_far: ch.pitchCount[p.pitcher] ?? 0,
        max_pitches: max,
      });
      tasks.set(p.pitcher, list);
    }
    return tasks;
  }

  private openTurn(turnNum: number): void {
    this.currentTurn = turnNum;
    this.pitchTasks = this.computePitchTasks();
    this.evalTasks = new Map();
    this.evaluatedKeys = new Set();

    const pitchers = new Set(this.pitchTasks.keys());
    this.turns.push({
      turn: turnNum,
      kind: "round",
      startedAt: nowIso(),
      endedAt: null,
      activeAgents: Array.from(pitchers),
      pitchers: Array.from(pitchers),
      evaluators: [],
      newlyInformed: [],
      informedSnapshot: this.getInformedNames(),
      beliefSnapshot: this.beliefSnapshot(),
      messages: [],
      blockedAttempts: [],
      evaluations: [],
    });
    this.appendLog("turn_start", { turn: turnNum, details: { pitchers: Array.from(pitchers) } });

    if (pitchers.size === 0) {
      const rec = this.currentTurnRecord()!;
      rec.endedAt = nowIso();
      this.completeSimulation("no_live_edges");
      return;
    }

    for (const [agent, tasks] of this.pitchTasks) {
      for (const t of tasks) {
        this.pitchRoles.set(`${turnNum}:${t.channel_key}`, { pitcher: agent, target: t.neighbor });
      }
    }
    this.openPhase("pitch", pitchers);
  }

  private openPhase(phase: Phase, active: Set<string>): void {
    this.status = "running";
    this.phase = phase;
    this.step += 1;
    this.activeAgents = new Set(active);
    this.endedTurnAgents = new Set();

    const rec = this.currentTurnRecord();
    if (rec) rec.activeAgents = Array.from(new Set([...rec.activeAgents, ...active]));
    this.appendLog("phase_start", {
      turn: this.currentTurn,
      details: { phase, step: this.step, activeAgents: Array.from(active) },
    });
    this.broadcastState();

    for (const name of this.activeAgents) {
      const node = this.nodes.get(name);
      if (!node) continue;
      this.resolveAgentWaiters(name, this.turnPayload(node));
    }
  }

  /** Ends the calling agent's part of the current phase (pitch or evaluate). */
  async endTurn(args: { agent_name: string; note?: string }): Promise<Record<string, unknown>> {
    const node = this.getNodeOrThrow(args.agent_name);
    const endedTurn = this.currentTurn;
    const endedPhase = this.phase;
    const endedStep = this.step;
    if (this.status !== "running") {
      return { agent_name: node.name, endedTurn, advanced: false, simulationStatus: this.status };
    }
    if (!this.activeAgents.has(node.name) || this.endedTurnAgents.has(node.name)) {
      return {
        agent_name: node.name,
        endedTurn,
        advanced: false,
        simulationStatus: this.status,
        note: "You were not active in this phase (or already ended it). Call wait_for_turn.",
      };
    }

    if (endedPhase === "evaluate") {
      // Any pitch the agent never evaluated has zero effect (recorded as skipped).
      for (const t of this.evalTasks.get(node.name)?.values() ?? []) {
        if (!this.evaluatedKeys.has(`${node.name}|${t.from}`)) this.recordSkippedEvaluation(node, t);
      }
    }

    this.endedTurnAgents.add(node.name);
    const note = args.note?.trim();
    if (note) this.appendLog("turn_note", { turn: endedTurn, from: node.name, message: note });

    const allEnded = Array.from(this.activeAgents).every((a) => this.endedTurnAgents.has(a));
    let advanced = false;
    if (allEnded && !this.transitioning) {
      this.transitioning = true;
      try {
        await this.advanceFromPhase();
        advanced = true;
      } finally {
        this.transitioning = false;
      }
    } else {
      this.broadcastState();
    }
    return {
      agent_name: node.name,
      endedTurn,
      endedPhase,
      endedStep,
      advanced,
      currentTurn: this.currentTurn,
      phase: this.phase,
      step: this.step,
      simulationStatus: this.status,
    };
  }

  /** Coordinator escape hatch: force the current phase barrier. */
  async advanceTurn(): Promise<SimulationSnapshot> {
    if (this.status === "running" && !this.transitioning) {
      this.transitioning = true;
      try {
        await this.advanceFromPhase();
      } finally {
        this.transitioning = false;
      }
    }
    return this.getSnapshot();
  }

  private async advanceFromPhase(): Promise<void> {
    await this.syncAllRooms();
    if (this.phase === "pitch") {
      const evaluators = this.buildEvalTasks();
      const rec = this.currentTurnRecord();
      if (evaluators.size === 0) {
        this.finalizeTurn();
        if (this.status === "running") this.completeSimulation("stalled_no_pitches");
        return;
      }
      if (rec) rec.evaluators = Array.from(evaluators);
      this.openPhase("evaluate", evaluators);
      return;
    }
    this.finalizeTurn();
    if (this.status !== "running") return;
    if (this.currentTurn >= (this.simConfig?.maxTurns ?? 20)) {
      this.completeSimulation(`reached_max_turns_${this.simConfig?.maxTurns}`);
      return;
    }
    this.openTurn(this.currentTurn + 1);
  }

  private buildEvalTasks(): Set<string> {
    const evaluators = new Set<string>();
    this.evalTasks = new Map();
    const prefix = `${this.currentTurn}:`;
    for (const [key, pitch] of this.pitchRecords) {
      if (!key.startsWith(prefix)) continue;
      const chKey = key.slice(prefix.length);
      const ch = this.channels.get(chKey);
      if (!ch || !ch.roomId) continue;
      const map = this.evalTasks.get(pitch.to) ?? new Map<string, EvalTask>();
      map.set(pitch.from, {
        channel_key: chKey,
        from: pitch.from,
        room_id: ch.roomId,
        pitch_message_id: pitch.messageId,
        pitch_text: pitch.message,
      });
      this.evalTasks.set(pitch.to, map);
      evaluators.add(pitch.to);
    }
    return evaluators;
  }

  private finalizeTurn(): void {
    const rec = this.currentTurnRecord();
    if (rec && !rec.endedAt) {
      rec.endedAt = nowIso();
      rec.informedSnapshot = this.getInformedNames();
      rec.beliefSnapshot = this.beliefSnapshot();
    }

    const max = this.simConfig!.persuasion.maxPitchesPerEdge;
    for (const ch of this.channels.values()) {
      if (!ch.roomId) continue;
      const a = this.nodes.get(ch.from)!;
      const b = this.nodes.get(ch.to)!;
      if (a.status === "informed" && b.status === "informed") {
        ch.state = "converted";
        continue;
      }
      if (ch.state === "persuading") {
        const pitcherName = a.status === "informed" ? a.name : b.status === "informed" ? b.name : null;
        if (pitcherName && (ch.pitchCount[pitcherName] ?? 0) >= max) ch.state = "abandoned";
      }
    }

    this.appendLog("turn_end", {
      turn: this.currentTurn,
      details: {
        newlyInformed: rec?.newlyInformed ?? [],
        informedCount: this.getInformedNames().length,
        totalAgents: this.nodes.size,
      },
    });
    this.phase = null;
    this.activeAgents = new Set();
    this.endedTurnAgents = new Set();
    this.scheduleSnapshotPersist();
    this.broadcastState();
  }

  private completeSimulation(reason: string): void {
    this.status = "completed";
    this.phase = null;
    this.step += 1;
    this.activeAgents = new Set();
    this.endedTurnAgents = new Set();
    this.appendLog("simulation_complete", {
      turn: this.currentTurn,
      details: {
        reason,
        informedCount: this.getInformedNames().length,
        totalAgents: this.nodes.size,
        totalMessages: this.messageSeq,
        roomsOpened: Array.from(this.channels.values()).filter((c) => c.roomId).length,
      },
    });
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    for (const ch of this.channels.values()) {
      if (ch.roomId) {
        void this.bus.archiveRoom?.(ch.roomId);
      }
    }
    this.scheduleSnapshotPersist();
    this.broadcastState();
    this.resolveAllWaiters((agentName) => this.completedPayload(agentName, reason));
  }

  // ---------------------------------------------------------------- bulletin rooms

  /** Called by the SPEAKER right before talking to a neighbor. Creates the edge's bulletin room on first use. */
  async openRoom(args: { agent_name: string; neighbor: string }): Promise<Record<string, unknown>> {
    const node = this.getNodeOrThrow(args.agent_name);
    const neighbor = this.getNodeOrThrow(args.neighbor);
    if (this.status !== "running" || this.phase !== "pitch") {
      throw new ToolError(
        `Rooms can only be opened during the pitch phase (current phase: ${this.phase ?? "none"}).`,
        "Call wait_for_turn and look for tasks.pitch."
      );
    }
    if (!this.activeAgents.has(node.name) || this.endedTurnAgents.has(node.name)) {
      throw new ToolError(`It is not "${node.name}"'s pitch phase.`, "Wait in wait_for_turn.");
    }
    const myTasks = this.pitchTasks.get(node.name) ?? [];
    const task = myTasks.find((t) => t.neighbor === neighbor.name);
    if (!task) {
      this.block(
        this.currentTurn,
        node.name,
        neighbor.name,
        "(open_room attempt)",
        `No pitch task from ${node.name} to ${neighbor.name} (not an edge, wrong direction, already convinced, or abandoned)`,
        { allowedNeighbors: node.neighbors }
      );
      this.broadcastState();
      throw new ToolError(
        `Topology violation: "${node.name}" has no pitch task toward "${neighbor.name}".`,
        myTasks.length > 0
          ? `Your pitch targets this turn: ${myTasks.map((t) => t.neighbor).join(", ")}.`
          : "You have no pitch tasks this turn; call end_turn."
      );
    }

    const ch = this.channels.get(task.channel_key)!;
    if (!ch.roomId) {
      let pending = this.roomLocks.get(ch.key);
      if (!pending) {
        pending = this.createRoomFor(ch).finally(() => this.roomLocks.delete(ch.key));
        this.roomLocks.set(ch.key, pending);
      }
      await pending;
    }
    return {
      room_id: ch.roomId,
      members: [ch.from, ch.to],
      topic: this.simConfig?.seedInformation,
      your_listener: neighbor.name,
      pitches_so_far: ch.pitchCount[node.name] ?? 0,
      max_pitches: this.simConfig?.persuasion.maxPitchesPerEdge,
      next: "Read the room (bulletin get_messages) for the neighbor's earlier replies, post ONE message with bulletin post_message, then end_turn.",
    };
  }

  private async createRoomFor(ch: Channel): Promise<void> {
    const runShort = (this.runId ?? "run").slice(-6);
    const roomId = `gis-${runShort}-${ch.from}--${ch.to}`;
    await this.bus.createRoom({
      room_id: roomId,
      name: `${ch.from} ${ch.directed ? "→" : "↔"} ${ch.to}`,
      topic: this.simConfig?.seedInformation ?? "",
      member_names: [ch.from, ch.to],
      module: "graph",
      ...(this.runId ? { parent_group: this.runId } : {}),
    });
    ch.roomId = roomId;
    ch.state = "persuading";
    ch.openedAtTurn = this.currentTurn;
    this.channelByRoom.set(roomId, ch);
    this.appendLog("room_opened", { from: ch.from, to: ch.to, details: { roomId, channel: ch.key } });
    this.scheduleSnapshotPersist();
    this.broadcastState();
  }

  giveUpOn(args: { agent_name: string; neighbor: string; reason?: string }): Record<string, unknown> {
    const node = this.getNodeOrThrow(args.agent_name);
    const neighbor = this.getNodeOrThrow(args.neighbor);
    if (this.status !== "running" || this.phase !== "pitch") {
      throw new ToolError(
        `give_up_on can only be called during the pitch phase (current phase: ${this.phase ?? "none"}).`,
        "Call wait_for_turn and look for tasks.pitch."
      );
    }
    if (!this.activeAgents.has(node.name) || this.endedTurnAgents.has(node.name)) {
      throw new ToolError(`It is not "${node.name}"'s pitch phase.`, "Wait in wait_for_turn.");
    }
    const myTasks = this.pitchTasks.get(node.name) ?? [];
    const idx = myTasks.findIndex((t) => t.neighbor === neighbor.name);
    if (idx === -1) {
      throw new ToolError(
        `No active pitch task from "${node.name}" toward "${neighbor.name}".`,
        myTasks.length > 0
          ? `Your pitch targets this turn: ${myTasks.map((t) => t.neighbor).join(", ")}.`
          : "You have no pitch tasks this turn; call end_turn."
      );
    }
    const [task] = myTasks.splice(idx, 1);
    const ch = this.channels.get(task.channel_key)!;
    ch.state = "abandoned";
    const reason = args.reason?.trim() || "Speaker chose to stop trying on this edge.";
    this.appendLog("channel_abandoned", {
      turn: this.currentTurn,
      from: node.name,
      to: neighbor.name,
      message: reason,
      details: { channel: ch.key, roomId: ch.roomId },
    });
    this.scheduleSnapshotPersist();
    this.broadcastState();
    return {
      abandoned: true,
      channel: ch.key,
      neighbor: neighbor.name,
      room_id: ch.roomId,
      reason,
    };
  }

  private async syncAllRooms(): Promise<void> {
    await Promise.all(Array.from(this.channelByRoom.keys()).map((r) => this.syncRoom(r)));
  }

  private async syncRoom(roomId: string): Promise<void> {
    const ch = this.channelByRoom.get(roomId);
    const runId = this.runId;
    if (!ch) return;
    const msgs = await this.bus.getMessages(roomId);
    if (this.runId !== runId) return;
    for (const m of msgs) {
      const k = `${roomId}:${m.message_id}`;
      if (this.seenMessages.has(k)) continue;
      this.seenMessages.add(k);
      this.recordMessage(ch, m);
    }
  }

  private block(
    turn: number,
    from: string,
    to: string,
    text: string,
    reason: string,
    details: Record<string, unknown>
  ): void {
    this.blockedSeq += 1;
    const attempt: BlockedAttempt = {
      id: `blk-${this.blockedSeq}`,
      seq: this.blockedSeq,
      turn,
      timestamp: nowIso(),
      from,
      to,
      message: text,
      reason,
    };
    this.turns.find((t) => t.turn === turn)?.blockedAttempts.push(attempt);
    this.appendLog("message_blocked", { turn, from, to, message: text, details: { reason, ...details } });
  }

  private recordMessage(ch: Channel, m: BulletinMessage): void {
    const turn = this.currentTurn;
    const phase: Phase = this.phase ?? "pitch";
    const roomId = ch.roomId!;

    if (m.sender !== ch.from && m.sender !== ch.to) {
      this.block(turn, m.sender, ch.from, m.text, `"${m.sender}" is not a member of ${roomId}`, {
        roomId,
        messageId: m.message_id,
      });
      return;
    }
    const other = m.sender === ch.from ? ch.to : ch.from;
    const roleKey = `${turn}:${ch.key}`;
    const role = this.pitchRoles.get(roleKey);

    let kind: SimMessage["kind"] = "other";
    let violation: string | null = null;
    if (phase === "pitch") {
      if (role && role.pitcher === m.sender && !this.pitchRecords.has(roleKey)) kind = "pitch";
      else if (role && role.pitcher === m.sender) violation = "second post in the same pitch phase";
      else violation = "not the speaker for this edge in this turn's pitch phase";
    } else {
      const pitch = this.pitchRecords.get(roleKey);
      if (pitch && pitch.to === m.sender) kind = "reply";
      else violation = "only the listener may reply during the evaluate phase";
    }

    this.messageSeq += 1;
    const sim: SimMessage = {
      id: `msg-${this.messageSeq}`,
      seq: this.messageSeq,
      turn,
      phase,
      timestamp: m.timestamp,
      from: m.sender,
      to: other,
      roomId,
      messageId: m.message_id,
      message: m.text,
      kind,
      carriesInfo: kind === "pitch",
      causedSpread: false,
    };
    this.turns.find((t) => t.turn === turn)?.messages.push(sim);
    ch.messageCount += 1;
    const sender = this.nodes.get(m.sender);
    const recipient = this.nodes.get(other);
    if (sender) sender.sentMessagesCount += 1;
    if (recipient) recipient.receivedMessagesCount += 1;
    if (kind === "pitch") {
      this.pitchRecords.set(roleKey, sim);
      ch.pitchCount[m.sender] = (ch.pitchCount[m.sender] ?? 0) + 1;
    }
    this.appendLog("message_mirrored", {
      turn,
      from: m.sender,
      to: other,
      message: m.text,
      carriesInfo: sim.carriesInfo,
      details: { roomId, messageId: m.message_id, kind, phase },
    });
    this.scheduleSnapshotPersist();
    if (violation) this.block(turn, m.sender, other, m.text, violation, { roomId, messageId: m.message_id });
  }

  // ---------------------------------------------------------------- private evaluation

  submitEvaluation(args: SubmitEvaluationArgs): Record<string, unknown> {
    const node = this.getNodeOrThrow(args.agent_name);
    const from = this.getNodeOrThrow(args.from_agent);
    if (this.status !== "running" || this.phase !== "evaluate") {
      throw new ToolError(
        `Evaluations are only accepted during the evaluate phase (current phase: ${this.phase ?? "none"}).`,
        "Call wait_for_turn and look for tasks.evaluate."
      );
    }
    if (!this.activeAgents.has(node.name) || this.endedTurnAgents.has(node.name)) {
      throw new ToolError(`It is not "${node.name}"'s evaluate phase.`, "Wait in wait_for_turn.");
    }
    const task = this.evalTasks.get(node.name)?.get(from.name);
    if (!task) {
      throw new ToolError(
        `No pitch from "${from.name}" is waiting for your evaluation.`,
        `Pending pitches from: ${Array.from(this.evalTasks.get(node.name)?.keys() ?? []).join(", ") || "(none)"}.`
      );
    }
    const evalKey = `${node.name}|${from.name}`;
    if (this.evaluatedKeys.has(evalKey)) {
      throw new ToolError(
        `You already evaluated the pitch from "${from.name}" this turn.`,
        "Post your public reply and call end_turn."
      );
    }
    if (!args.rubric) {
      throw new ToolError(
        "rubric is required.",
        "Provide rubric {evidence, addresses_doubts, plausibility, tone} each 1-5."
      );
    }

    const cfg = this.simConfig!.persuasion;
    const seed = this.simConfig!.seed;
    const rubric = normalizeRubric(args.rubric);
    const trust = node.trust[from.name] ?? node.traits.baseTrust;
    const beliefBefore = node.belief;
    const priorFromSender = node.evaluations.filter((e) => e.from === from.name && !e.skipped).length;
    const distinct = this.evalTasks.get(node.name)?.size ?? 1;

    const upd = computeBeliefUpdate({
      seed,
      turn: this.currentTurn,
      agent: node.name,
      from: from.name,
      belief: beliefBefore,
      skepticism: node.traits.skepticism,
      trust,
      priorPitchesFromSender: priorFromSender,
      distinctPitchersThisTurn: distinct,
      rubric,
      didResearch: !!args.did_research,
      alreadyResearched: node.researched,
      cfg,
    });

    node.belief = upd.beliefAfter;
    node.trust[from.name] = upd.trustAfter;
    if (upd.researched) node.researched = true;

    let converted = false;
    let gate: ReturnType<typeof rollConversion> = { probability: 0, roll: null, converted: false };
    if (node.status !== "informed") {
      gate = rollConversion(seed, this.currentTurn, node.name, from.name, node.belief, cfg);
      converted = gate.converted;
    }

    const rec = this.currentTurnRecord();
    if (converted) {
      node.status = "informed";
      node.informedAtTurn = this.currentTurn;
      node.informedBy = from.name;
      node.knowledge.push(task.pitch_text);
      if (rec && !rec.newlyInformed.includes(node.name)) rec.newlyInformed.push(node.name);
      const ch = this.channels.get(task.channel_key);
      if (ch) ch.state = "converted";
      for (const t of this.turns) {
        for (const msg of t.messages) {
          if (msg.messageId === task.pitch_message_id && msg.roomId === task.room_id) msg.causedSpread = true;
        }
      }
    }
    node.beliefState = stateForBelief(node.belief, node.status === "informed", true);
    node.beliefHistory.push({ turn: this.currentTurn, belief: node.belief, state: node.beliefState });

    this.evalSeq += 1;
    const evaluation: Evaluation = {
      id: `eval-${this.evalSeq}`,
      turn: this.currentTurn,
      agent: node.name,
      from: from.name,
      roomId: task.room_id,
      messageIds: [task.pitch_message_id],
      rubric,
      quality: upd.quality,
      pushy: upd.pushy,
      gain: upd.gain,
      noise: upd.noise,
      socialProof: upd.socialProof,
      researchDelta: upd.researchDelta,
      didResearch: upd.researched,
      delta: upd.delta,
      beliefBefore,
      beliefAfter: node.belief,
      stateAfter: node.beliefState,
      gateProbability: gate.roll === null ? null : gate.probability,
      gateRoll: gate.roll,
      converted,
      thought: (args.private_thought ?? "").slice(0, 1200),
      timestamp: nowIso(),
    };
    node.evaluations.push(evaluation);
    rec?.evaluations.push(evaluation);
    if (rec) {
      rec.beliefSnapshot[node.name] = node.belief;
      rec.informedSnapshot = this.getInformedNames();
    }
    this.evaluatedKeys.add(evalKey);

    this.appendLog("evaluation", {
      turn: this.currentTurn,
      from: from.name,
      to: node.name,
      causedSpread: converted,
      details: {
        id: evaluation.id,
        roomId: task.room_id,
        messageIds: evaluation.messageIds,
        beliefBefore,
        beliefAfter: node.belief,
        delta: upd.delta,
        state: node.beliefState,
        converted,
        rubric,
        quality: upd.quality,
        pushy: upd.pushy,
        gain: upd.gain,
        noise: upd.noise,
        socialProof: upd.socialProof,
        researchDelta: upd.researchDelta,
        trustAfter: upd.trustAfter,
        gateProbability: gate.roll === null ? null : gate.probability,
        gateRoll: gate.roll,
        didResearch: evaluation.didResearch,
        privateThought: evaluation.thought,
      },
    });
    this.scheduleSnapshotPersist();
    this.broadcastState();

    return {
      turn: this.currentTurn,
      from: from.name,
      room_id: task.room_id,
      belief_before: beliefBefore,
      belief_after: node.belief,
      delta: upd.delta,
      state: node.beliefState,
      convinced: converted,
      reply_guidance: this.replyGuidance(node.beliefState, upd.pushy, upd.quality),
      next: "Post ONE public reply in this room (bulletin post_message) that matches the guidance. Do NOT reveal your belief number or rubric. Then end_turn.",
    };
  }

  private replyGuidance(state: string, pushy: boolean, q: number): string {
    const base: Record<string, string> = {
      convinced:
        "You are now convinced. Say so in your own voice and mention what finally tipped you. You can now pass this on to your other neighbors.",
      leaning:
        "You're close but not fully sold. Say it sounds mostly right and name ONE specific remaining hesitation or thing you still want to check.",
      curious:
        "You're intrigued but unsure. Ask for specific evidence/sources or say you'll look into it yourself.",
      skeptical: "You're not convinced. Politely but firmly voice the specific doubts that remain.",
    };
    let g = base[state] ?? base.skeptical;
    if (pushy && q < 0) g += " The pitch felt pushy or hand-wavy; it's fine to say that.";
    return g;
  }

  private recordSkippedEvaluation(node: AgentNodeState, t: EvalTask): void {
    this.evalSeq += 1;
    const ev: Evaluation = {
      id: `eval-${this.evalSeq}`,
      turn: this.currentTurn,
      agent: node.name,
      from: t.from,
      roomId: t.room_id,
      messageIds: [t.pitch_message_id],
      rubric: null,
      quality: 0,
      pushy: false,
      gain: 0,
      noise: 0,
      socialProof: 0,
      researchDelta: 0,
      didResearch: false,
      delta: 0,
      beliefBefore: node.belief,
      beliefAfter: node.belief,
      stateAfter: node.beliefState,
      gateProbability: null,
      gateRoll: null,
      converted: false,
      thought: "(no evaluation submitted; pitch had no effect)",
      timestamp: nowIso(),
      skipped: true,
    };
    node.evaluations.push(ev);
    this.currentTurnRecord()?.evaluations.push(ev);
    this.evaluatedKeys.add(`${node.name}|${t.from}`);
    this.appendLog("evaluation", {
      turn: this.currentTurn,
      from: t.from,
      to: node.name,
      details: {
        id: ev.id,
        roomId: t.room_id,
        messageIds: [t.pitch_message_id],
        beliefBefore: node.belief,
        beliefAfter: node.belief,
        stateAfter: node.beliefState,
        skipped: true,
      },
    });
    this.scheduleSnapshotPersist();
  }

  // ---------------------------------------------------------------- logs

  getLogs(args: { turn?: number; agent?: string; limit?: number }): Record<string, unknown> {
    let filtered = this.logs;
    if (args.turn !== undefined) filtered = filtered.filter((l) => l.turn === args.turn);
    if (args.agent) {
      const target = args.agent.trim();
      filtered = filtered.filter((l) => l.from === target || l.to === target);
    }
    // Private evaluation details never leave through the worker-facing log tool.
    const safe = filtered.map((l) => (l.type === "evaluation" ? { ...l, details: { redacted: true } } : l));
    const limit = Math.max(1, Math.min(500, Math.floor(args.limit ?? 200)));
    const slice = safe.slice(-limit);
    return {
      runId: this.runId,
      totalMatching: filtered.length,
      returned: slice.length,
      logFilePath: this.logFilePath,
      logs: slice,
    };
  }
}
