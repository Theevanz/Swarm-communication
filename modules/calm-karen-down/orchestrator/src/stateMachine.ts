import { randomUUID } from "node:crypto";
import type { OrchestratorConfig } from "./config.js";
import {
  clampKarenScoreDeltas,
  detectEscalationTriggers,
  sanitizeAiTherapyPhrases,
} from "./guards.js";
import type { LlmProvider } from "./llm/provider.js";
import type { GroupChatInfo, GroupChatMcpClient } from "./mcpClient.js";
import { sampleSessionPersonas } from "./personaSampler.js";
import { buildCitizenImpulsePrompts, buildCitizenRefinePrompts } from "./prompts/citizenPrompts.js";
import { buildKarenKickoffPrompts, buildKarenTurnPrompts } from "./prompts/karenPrompts.js";
import type { TelemetryBus } from "./telemetryBus.js";
import type {
  AgentActivityEvent,
  AgentRole,
  AgentStatus,
  AgentThoughtEntry,
  ExternalAgentSpec,
  ExternalSessionInput,
  ExternalStatusUpdate,
  KarenMetricsState,
  KarenTurnSnapshot,
  PersonaBank,
  PersonaCard,
  PublicMcpMessage,
  SessionSnapshot,
  SimulationEndReason,
  SimulationStatus,
  SpeakDecision,
  UiAgentSummary,
  UiChatMessage,
} from "./types.js";

export interface InitSessionOptions {
  preset_id?: string;
  claim?: string;
  group_name?: string;
  citizen_count?: number;
  karen_archetype_id?: string;
  max_messages?: number;
  max_conviction_drop_per_turn?: number;
  typing_delay_ms?: number;
}

interface ImpulseOutput {
  thought_preview: string;
  full_thought_process: string;
  planned_message_draft: string | null;
  decision: SpeakDecision;
  urgency: number;
  reply_to_message_id: string | null;
  pass_reason: string | null;
  reflection_note: string;
}

interface KarenKickoffOutput {
  thought_preview: string;
  full_thought_process: string;
  public_message: string;
}

interface KarenTurnOutput {
  thought_preview: string;
  full_thought_process: string;
  planned_message_draft: string;
  public_message: string;
  conviction_delta: number;
  anger_delta: number;
  state_reason: string;
  conceded: boolean;
  reflection_note: string;
}

interface AgentRuntime {
  card: PersonaCard;
  status: AgentStatus;
  thoughtPreview: string;
  thoughts: AgentThoughtEntry[];
  reflections: string[];
  spokeInLastWave: boolean;
}

export class SimulationOrchestrator {
  private readonly config: OrchestratorConfig;
  private readonly bank: PersonaBank;
  private readonly mcpClient: GroupChatMcpClient;
  private readonly llm: LlmProvider;
  private telemetryBus: TelemetryBus | null = null;

  private sessionId = "";
  private currentRoomId: string | null = null;
  private runToken = 0;
  private status: SimulationStatus = "idle";
  private endReason: SimulationEndReason = null;
  private scenario = {
    preset_id: "flat_earth",
    group_name: "Neighborhood Group Chat",
    claim: "The Earth is flat and everyone believing NASA cartoons is brainwashed.",
    opening_hint: "",
  };
  private simConfig = {
    citizen_count: 5,
    karen_archetype_id: "random",
    max_messages: 50,
    max_conviction_drop_per_turn: 15,
    typing_delay_ms: 650,
  };

  private agents: AgentRuntime[] = [];
  private karenRuntime: AgentRuntime | null = null;
  private messages: UiChatMessage[] = [];
  private karenMetrics!: KarenMetricsState;
  private karensMetrics: KarenMetricsState[] = [];
  private lastKarenSeenMessageId: string | undefined;
  private kickoffPosted = false;
  private loopPromise: Promise<void> | null = null;
  private thoughtSeq = 0;
  private pendingInternalRoomCreates = 0;
  private statusTimers = new Map<string, NodeJS.Timeout>();

  constructor(opts: {
    config: OrchestratorConfig;
    bank: PersonaBank;
    mcpClient: GroupChatMcpClient;
    llm: LlmProvider;
  }) {
    this.config = opts.config;
    this.bank = opts.bank;
    this.mcpClient = opts.mcpClient;
    this.llm = opts.llm;
  }

  attachTelemetryBus(bus: TelemetryBus): void {
    this.telemetryBus = bus;
  }

  dispose(): void {
    this.clearAllStatusTimers();
  }

  private clearAgentStatusTimer(agentId: string): void {
    const existing = this.statusTimers.get(agentId);
    if (existing) {
      clearTimeout(existing);
      this.statusTimers.delete(agentId);
    }
  }

  private clearAllStatusTimers(): void {
    for (const timer of this.statusTimers.values()) {
      clearTimeout(timer);
    }
    this.statusTimers.clear();
  }

  private isTransientPreview(text: string): boolean {
    if (!text) return false;
    return (
      text === "Reading new message..." ||
      /^Reading \d+ new messages\.\.\.$/.test(text) ||
      text === "Thinking about a response..." ||
      text === "Composing message..."
    );
  }

  private getRestoredIdlePreview(agent: AgentRuntime): string {
    if (this.isTransientPreview(agent.thoughtPreview)) {
      const last = agent.thoughts[agent.thoughts.length - 1];
      if (last?.thought_preview) return last.thought_preview;
      return "Listening to group chat...";
    }
    return agent.thoughtPreview || "Listening to group chat...";
  }

  /**
   * Mirrors public messages pushed to bulletin-mcp (including from /swarm workers).
   */
  handleIncomingPublicMcpMessage(msg: PublicMcpMessage): void {
    if (msg.room_id && this.currentRoomId && msg.room_id !== this.currentRoomId) {
      return;
    }
    if (!this.currentRoomId && msg.room_id) {
      this.currentRoomId = msg.room_id;
    }
    if (this.messages.some((m) => m.message_id === msg.message_id)) {
      return;
    }
    if (this.status === "idle") {
      this.status = "running";
      this.karenMetrics.simulation_status = "running";
      for (const km of this.karensMetrics) {
        km.simulation_status = "running";
      }
    }

    const senderAgent = this.agents.find(
      (a) => a.card.name.toLowerCase() === msg.sender.toLowerCase()
    );
    const replyTarget = msg.reply_to_message_id
      ? this.messages.find((m) => m.message_id === msg.reply_to_message_id)
      : undefined;

    const uiMsg: UiChatMessage = {
      ...msg,
      sender_role: senderAgent ? senderAgent.card.role : "human",
      avatar_color: senderAgent ? senderAgent.card.avatar_color : "#3B82F6",
      reply_preview: replyTarget
        ? {
            sender: replyTarget.sender,
            text: replyTarget.text,
          }
        : null,
    };

    this.messages.push(uiMsg);
    this.karenMetrics.total_public_messages = this.messages.length;
    for (const km of this.karensMetrics) {
      km.total_public_messages = this.messages.length;
    }
    this.telemetryBus?.broadcast({ type: "chat_message", payload: uiMsg });
    if (senderAgent && senderAgent.status !== "IDLE") {
      this.setAgentStatus(senderAgent, "IDLE", this.getRestoredIdlePreview(senderAgent));
    }
    this.broadcastKarenMetrics();
  }

  hasPublicMessageText(senderName: string, text: string): boolean {
    const cleanSender = senderName.trim().toLowerCase();
    const cleanText = text.trim();
    return this.messages.some(
      (m) => m.sender.toLowerCase() === cleanSender && m.text.trim() === cleanText
    );
  }

  handleExternalAgentActivity(ev: AgentActivityEvent): void {
    if (this.status === "completed") return;
    if (ev.room_id && this.currentRoomId && ev.room_id !== this.currentRoomId) {
      return;
    }
    const lower = ev.agent_name.trim().toLowerCase();
    const agent = this.agents.find(
      (a) => a.card.name.toLowerCase() === lower || a.card.id.toLowerCase() === lower
    );
    if (!agent) return;

    if (ev.activity === "reading") {
      if (agent.status === "TYPING") return;
      const preview =
        ev.message_count && ev.message_count > 1
          ? `Reading ${ev.message_count} new messages...`
          : "Reading new message...";
      this.setAgentStatus(agent, "READING", preview);
      const timer = setTimeout(() => {
        this.statusTimers.delete(agent.card.id);
        if (agent.status === "READING" && this.status !== "completed") {
          this.setAgentStatus(agent, "THINKING", "Thinking about a response...");
        }
      }, 900);
      timer.unref?.();
      this.statusTimers.set(agent.card.id, timer);
      return;
    }

    if (ev.activity === "listening") {
      if (agent.status !== "IDLE") {
        this.setAgentStatus(agent, "IDLE", this.getRestoredIdlePreview(agent));
      }
    }
  }

  /**
   * Boots the portal in clean observer mode waiting for an external /swarm run.
   */
  async initEmptySwarmSession(): Promise<SessionSnapshot> {
    this.clearAllStatusTimers();
    this.runToken += 1;
    this.status = "idle";
    this.endReason = null;
    this.kickoffPosted = false;
    this.lastKarenSeenMessageId = undefined;
    this.messages = [];
    this.thoughtSeq = 0;
    this.agents = [];
    this.karenRuntime = null;
    this.sessionId = "sim_waiting";
    this.currentRoomId = null;
    this.scenario = {
      preset_id: "swarm",
      group_name: "Waiting for /swarm...",
      claim: "Run /swarm start calm karen down ... to begin.",
      opening_hint: "",
    };
    this.simConfig = {
      citizen_count: 0,
      karen_archetype_id: "swarm",
      max_messages: 50,
      max_conviction_drop_per_turn: 15,
      typing_delay_ms: 650,
    };
    this.karenMetrics = this.createDefaultKarenMetrics("karen", "Karen", "idle");
    this.karensMetrics = [];
    await this.mcpClient.ensureConnected().catch(() => {});
    const snap = this.getSnapshot();
    this.telemetryBus?.broadcast({ type: "session_snapshot", payload: snap });
    return snap;
  }

  /**
   * Registers an external /swarm session with exact sampled Karens and Citizens.
   */
  async registerExternalSession(input: ExternalSessionInput): Promise<SessionSnapshot> {
    this.clearAllStatusTimers();
    this.runToken += 1;
    this.status = "running";
    this.endReason = null;
    this.kickoffPosted = false;
    this.lastKarenSeenMessageId = undefined;
    this.messages = [];
    this.thoughtSeq = 0;
    this.sessionId = `swarm_${randomUUID().slice(0, 8)}`;

    this.scenario = {
      preset_id: "swarm",
      group_name: input.group_name?.trim() || "Local Community Board",
      claim: input.claim?.trim() || "Live /swarm debate",
      opening_hint: "",
    };

    const maxMessages = Math.max(6, Math.min(200, input.max_messages ?? 50));
    this.simConfig = {
      citizen_count: input.citizens.length,
      karen_archetype_id: input.karens[0]?.id ?? "swarm",
      max_messages: maxMessages,
      max_conviction_drop_per_turn: 15,
      typing_delay_ms: 650,
    };

    const karenRuntimes = input.karens.map((spec, idx) =>
      this.createAgentRuntimeFromSpec(spec, "karen", idx)
    );
    const citizenRuntimes = input.citizens.map((spec, idx) =>
      this.createAgentRuntimeFromSpec(spec, "citizen", idx)
    );

    this.karenRuntime = karenRuntimes[0] ?? null;
    this.agents = [...karenRuntimes, ...citizenRuntimes];

    this.karensMetrics = karenRuntimes.map((kr, idx) => {
      const spec = input.karens[idx];
      const conviction =
        spec?.initial_conviction ?? kr.card.strategy_or_defense_playbook.initial_conviction ?? 100;
      const anger = spec?.initial_anger ?? kr.card.strategy_or_defense_playbook.initial_anger ?? 6;
      return {
        ...this.createDefaultKarenMetrics(kr.card.id, kr.card.name, "running"),
        conviction_score: conviction,
        anger_level: anger,
      };
    });

    this.karenMetrics =
      this.karensMetrics[0] !== undefined
        ? { ...this.karensMetrics[0] }
        : this.createDefaultKarenMetrics("karen", "Karen", "running");

    if (input.room_id?.trim()) {
      this.currentRoomId = input.room_id.trim();
      void this.mcpClient.tagRoomModule(this.currentRoomId, "karen");
    } else if (input.create_mcp_room !== false && input.reset_mcp_room !== false) {
      const memberNames = this.agents.map((a) => a.card.name);
      this.pendingInternalRoomCreates += 1;
      try {
        const info = await this.mcpClient.createRoom(this.scenario.group_name, memberNames);
        this.currentRoomId = info.room_id;
      } catch (err) {
        this.pendingInternalRoomCreates = Math.max(0, this.pendingInternalRoomCreates - 1);
        throw err;
      }
    }
    await this.mcpClient.ensureConnected().catch(() => {});

    const snap = this.getSnapshot();
    this.telemetryBus?.broadcast({ type: "session_snapshot", payload: snap });
    return snap;
  }

  /**
   * Syncs portal state when an external /swarm coordinator calls create_room (or POST /admin/rooms) directly.
   */
  handleExternalRoomCreated(info: GroupChatInfo): void {
    if (this.pendingInternalRoomCreates > 0) {
      this.pendingInternalRoomCreates -= 1;
      return;
    }
    if (info.module && info.module !== "karen" && info.module !== "system") {
      return;
    }

    this.clearAllStatusTimers();
    this.runToken += 1;
    this.status = "running";
    this.endReason = null;
    this.kickoffPosted = false;
    this.lastKarenSeenMessageId = undefined;
    this.messages = [];
    this.thoughtSeq = 0;
    this.sessionId = `swarm_${randomUUID().slice(0, 8)}`;
    this.currentRoomId = info.room_id;
    this.scenario = {
      ...this.scenario,
      preset_id: "swarm",
      group_name: info.group_name || "Local Community Board",
    };

    const karenRuntimes: AgentRuntime[] = [];
    const citizenRuntimes: AgentRuntime[] = [];

    for (const memberName of info.member_names) {
      const matchedKaren = this.bank.karens.find(
        (k) => k.name.toLowerCase() === memberName.toLowerCase()
      );
      if (matchedKaren) {
        karenRuntimes.push(
          this.createAgentRuntimeFromSpec({ id: matchedKaren.id, name: matchedKaren.name }, "karen", karenRuntimes.length)
        );
        continue;
      }
      const matchedCitizen = this.bank.citizens.find(
        (c) => c.name.toLowerCase() === memberName.toLowerCase()
      );
      if (matchedCitizen) {
        citizenRuntimes.push(
          this.createAgentRuntimeFromSpec(
            { id: matchedCitizen.id, name: matchedCitizen.name },
            "citizen",
            citizenRuntimes.length
          )
        );
        continue;
      }
      citizenRuntimes.push(
        this.createAgentRuntimeFromSpec({ name: memberName }, "citizen", citizenRuntimes.length)
      );
    }

    this.karenRuntime = karenRuntimes[0] ?? null;
    this.agents = [...karenRuntimes, ...citizenRuntimes];
    this.simConfig.citizen_count = citizenRuntimes.length;

    this.karensMetrics = karenRuntimes.map((kr) => ({
      ...this.createDefaultKarenMetrics(kr.card.id, kr.card.name, "running"),
      conviction_score: kr.card.strategy_or_defense_playbook.initial_conviction ?? 100,
      anger_level: kr.card.strategy_or_defense_playbook.initial_anger ?? 6,
    }));
    this.karenMetrics =
      this.karensMetrics[0] !== undefined
        ? { ...this.karensMetrics[0] }
        : this.createDefaultKarenMetrics("karen", "Karen", "running");

    const snap = this.getSnapshot();
    this.telemetryBus?.broadcast({ type: "session_snapshot", payload: snap });
  }

  handleExternalRoomReset(info: GroupChatInfo): void {
    this.handleExternalRoomCreated(info);
  }

  async initSession(opts: InitSessionOptions = {}): Promise<SessionSnapshot> {
    this.clearAllStatusTimers();
    this.runToken += 1;
    this.status = "idle";
    this.endReason = null;
    this.kickoffPosted = false;
    this.lastKarenSeenMessageId = undefined;
    this.messages = [];
    this.thoughtSeq = 0;

    const preset =
      this.bank.scenario_presets.find((p) => p.id === opts.preset_id) ??
      this.bank.scenario_presets[0];

    const customClaim = opts.claim?.trim();
    this.scenario = {
      preset_id: customClaim && !opts.preset_id ? "custom" : preset.id,
      group_name: opts.group_name?.trim() || preset.group_name,
      claim: customClaim || preset.claim,
      opening_hint: customClaim ? "" : preset.opening_prompt_hint,
    };

    this.simConfig = {
      citizen_count: Math.max(2, Math.min(10, opts.citizen_count ?? 5)),
      karen_archetype_id: opts.karen_archetype_id?.trim() || "random",
      max_messages: Math.max(6, Math.min(200, opts.max_messages ?? 50)),
      max_conviction_drop_per_turn: Math.max(
        5,
        Math.min(25, opts.max_conviction_drop_per_turn ?? 15)
      ),
      typing_delay_ms: opts.typing_delay_ms ?? 650,
    };

    const sampled = sampleSessionPersonas(this.bank, {
      citizenCount: this.simConfig.citizen_count,
      karenCount: 1,
      karenArchetypeId: this.simConfig.karen_archetype_id,
    });

    const karenCard = sampled.karens[0];
    this.karenRuntime = {
      card: karenCard,
      status: "IDLE",
      thoughtPreview: "Waiting to open the group chat...",
      thoughts: [],
      reflections: [],
      spokeInLastWave: false,
    };

    const citizenRuntimes: AgentRuntime[] = sampled.citizens.map((card) => ({
      card,
      status: "IDLE",
      thoughtPreview: "Quietly glancing at notifications...",
      thoughts: [],
      reflections: [],
      spokeInLastWave: false,
    }));

    this.agents = [this.karenRuntime, ...citizenRuntimes];
    this.sessionId = `sim_${randomUUID().slice(0, 8)}`;

    this.karenMetrics = {
      karen_id: karenCard.id,
      karen_name: karenCard.name,
      turn: 0,
      turns_survived: 0,
      total_public_messages: 0,
      conviction_score: karenCard.strategy_or_defense_playbook.initial_conviction ?? 100,
      conviction_delta: 0,
      anger_level: karenCard.strategy_or_defense_playbook.initial_anger ?? 6,
      anger_delta: 0,
      consecutive_max_anger_turns: 0,
      state_reason: "Initial stance before debate.",
      simulation_status: "idle",
      end_reason: null,
    };

    this.karensMetrics = [{ ...this.karenMetrics }];

    const memberNames = this.agents.map((a) => a.card.name);
    this.pendingInternalRoomCreates += 1;
    try {
      const info = await this.mcpClient.createRoom(this.scenario.group_name, memberNames);
      this.currentRoomId = info.room_id;
    } catch (err) {
      this.pendingInternalRoomCreates = Math.max(0, this.pendingInternalRoomCreates - 1);
      throw err;
    }
    await this.mcpClient.ensureConnected();

    const snap = this.getSnapshot();
    this.telemetryBus?.broadcast({ type: "session_snapshot", payload: snap });
    return snap;
  }

  getSnapshot(): SessionSnapshot {
    const typingAgents = this.agents
      .filter((a) => a.status === "TYPING")
      .map((a) => a.card.name);

    const summaries: UiAgentSummary[] = this.agents.map((a) => ({
      agent_id: a.card.id,
      name: a.card.name,
      role: a.card.role,
      archetype_label: a.card.archetype_label,
      tactic_name:
        a.card.strategy_or_defense_playbook.tactic_name ??
        a.card.archetype_label,
      avatar_color: a.card.avatar_color,
      drawer_title: a.card.private_thought_and_plan_template.drawer_title,
      status: a.status,
      thought_preview: a.thoughtPreview,
      thoughts: [...a.thoughts],
    }));

    return {
      session_id: this.sessionId,
      room_id: this.currentRoomId,
      status: this.status,
      scenario: {
        preset_id: this.scenario.preset_id,
        group_name: this.scenario.group_name,
        claim: this.scenario.claim,
      },
      config: {
        citizen_count: this.simConfig.citizen_count,
        karen_archetype_id: this.simConfig.karen_archetype_id,
        max_messages: this.simConfig.max_messages,
        max_conviction_drop_per_turn: this.simConfig.max_conviction_drop_per_turn,
        provider: this.llm.name,
        impulse_model: this.config.impulseModel,
        chat_model: this.config.chatModel,
      },
      agents: summaries,
      messages: [...this.messages],
      typing_agents: typingAgents,
      karen_metrics: { ...this.karenMetrics },
      karens_metrics: this.karensMetrics.map((m) => ({ ...m })),
    };
  }

  async start(): Promise<SessionSnapshot> {
    if (this.status === "completed") {
      throw new Error("Simulation has already completed. Reset or initialize a new session.");
    }
    if (this.status === "running") {
      return this.getSnapshot();
    }
    this.status = "running";
    this.karenMetrics.simulation_status = "running";
    this.broadcastKarenMetrics();
    this.launchAutoLoop();
    return this.getSnapshot();
  }

  pause(): SessionSnapshot {
    this.clearAllStatusTimers();
    if (this.status === "running") {
      this.runToken += 1;
      this.status = "paused";
      this.karenMetrics.simulation_status = "paused";
      this.broadcastKarenMetrics();
    }
    return this.getSnapshot();
  }

  async resume(): Promise<SessionSnapshot> {
    if (this.status === "paused") {
      return this.start();
    }
    return this.getSnapshot();
  }

  async stepOneTurn(): Promise<SessionSnapshot> {
    if (this.status === "completed") {
      return this.getSnapshot();
    }
    if (this.status === "running") {
      this.pause();
    }
    const token = this.runToken;
    await this.executeSingleTurn(token);
    if (!this.isCompleted() && token === this.runToken) {
      this.status = "paused";
      this.karenMetrics.simulation_status = "paused";
      this.broadcastKarenMetrics();
    }
    return this.getSnapshot();
  }

  async reset(): Promise<SessionSnapshot> {
    return this.initSession({
      preset_id: this.scenario.preset_id === "custom" ? undefined : this.scenario.preset_id,
      claim: this.scenario.preset_id === "custom" ? this.scenario.claim : undefined,
      group_name: this.scenario.group_name,
      citizen_count: this.simConfig.citizen_count,
      karen_archetype_id: this.simConfig.karen_archetype_id,
      max_messages: this.simConfig.max_messages,
      max_conviction_drop_per_turn: this.simConfig.max_conviction_drop_per_turn,
      typing_delay_ms: this.simConfig.typing_delay_ms,
    });
  }

  async sendHumanMessage(text: string, replyToMessageId?: string | null): Promise<UiChatMessage> {
    const clean = text.trim();
    if (!clean) {
      throw new Error("Message text cannot be empty.");
    }
    const posted = await this.mcpClient.sendGroupMessage(
      "You",
      clean,
      replyToMessageId ?? null,
      this.currentRoomId ?? undefined
    );
    this.handleIncomingPublicMcpMessage(posted);
    const found = this.messages.find((m) => m.message_id === posted.message_id)!;
    return found;
  }

  /**
   * External /swarm telemetry push helpers (UI-only).
   */
  pushExternalStatus(agentName: string, status: AgentStatus, thoughtPreview: string): void {
    const lower = agentName.toLowerCase();
    const agent = this.agents.find(
      (a) => a.card.name.toLowerCase() === lower || a.card.id.toLowerCase() === lower
    );
    if (!agent) return;
    if ((status === "THINKING" || status === "TYPING") && this.status === "idle") {
      this.status = "running";
      this.karenMetrics.simulation_status = "running";
      for (const km of this.karensMetrics) {
        km.simulation_status = "running";
      }
      this.broadcastKarenMetrics();
    }
    this.setAgentStatus(agent, status, thoughtPreview);
  }

  pushExternalStatuses(updates: ExternalStatusUpdate[]): void {
    for (const u of updates) {
      this.pushExternalStatus(u.agent_name, u.status, u.thought_preview ?? "");
    }
  }

  pushExternalThought(
    entry: Partial<AgentThoughtEntry> & { agent_name: string } & Record<string, unknown>
  ): void {
    const raw = entry as Record<string, unknown>;
    const lowerName = entry.agent_name.toLowerCase();
    const lowerId = entry.agent_id?.toLowerCase();
    const agent = this.agents.find(
      (a) =>
        a.card.name.toLowerCase() === lowerName ||
        (lowerId ? a.card.id.toLowerCase() === lowerId : false)
    );
    if (!agent) return;

    if (entry.entry_id && agent.thoughts.some((t) => t.entry_id === entry.entry_id)) {
      return;
    }

    const preview = entry.thought_preview ?? "Evaluating public chat...";
    const fullProcess = entry.full_thought_process ?? entry.thought_preview ?? "";
    const decision = entry.decision ?? "PASS";

    const recentThoughts = agent.thoughts.slice(-5);
    if (
      recentThoughts.some(
        (t) =>
          t.decision === decision &&
          t.thought_preview === preview &&
          t.full_thought_process === fullProcess
      )
    ) {
      return;
    }

    this.thoughtSeq += 1;
    const rawTurnsSurvived = typeof raw.turns_survived === "number" ? raw.turns_survived : undefined;
    const resolvedTurn =
      typeof entry.turn === "number"
        ? entry.turn
        : rawTurnsSurvived !== undefined
          ? rawTurnsSurvived
          : agent.thoughts.length + 1;

    const rawUrgency = typeof entry.urgency === "number" ? entry.urgency : 1;
    const normalizedUrgency = Math.max(0, Math.min(5, Math.round(rawUrgency)));

    let karenSnapshot: KarenTurnSnapshot | null = entry.karen_turn_snapshot ?? null;
    if (
      agent.card.role === "karen" &&
      !karenSnapshot &&
      (typeof raw.conviction_score === "number" || typeof raw.anger_level === "number")
    ) {
      const existingKm =
        this.karensMetrics.find(
          (km) =>
            km.karen_id === agent.card.id ||
            km.karen_name.toLowerCase() === agent.card.name.toLowerCase()
        ) ?? this.karenMetrics;
      const prevConv = existingKm?.conviction_score ?? 100;
      const prevAnger = existingKm?.anger_level ?? 6;
      const nextConv =
        typeof raw.conviction_score === "number"
          ? Math.max(0, Math.min(100, raw.conviction_score))
          : prevConv;
      const nextAnger =
        typeof raw.anger_level === "number"
          ? Math.max(1, Math.min(10, raw.anger_level))
          : prevAnger;
      karenSnapshot = {
        conviction_score: nextConv,
        conviction_delta: nextConv - prevConv,
        anger_level: nextAnger,
        anger_delta: nextAnger - prevAnger,
        state_reason: String(raw.state_reason ?? ""),
        triggers_hit: Array.isArray(raw.triggers_hit) ? raw.triggers_hit.map(String) : [],
      };
    }

    const normalized: AgentThoughtEntry = {
      entry_id: entry.entry_id || `ext_th_${String(this.thoughtSeq).padStart(4, "0")}`,
      turn: resolvedTurn,
      agent_id: agent.card.id,
      agent_name: agent.card.name,
      role: agent.card.role,
      timestamp: entry.timestamp || new Date().toISOString(),
      thought_preview: preview,
      full_thought_process: fullProcess,
      planned_message_draft: entry.planned_message_draft ?? null,
      decision,
      urgency: normalizedUrgency,
      reply_to_message_id: entry.reply_to_message_id ?? null,
      pass_reason: entry.pass_reason ?? null,
      reflection_note: entry.reflection_note ?? "",
      karen_turn_snapshot: karenSnapshot,
    };

    agent.thoughts.push(normalized);
    agent.thoughtPreview = normalized.thought_preview;
    this.telemetryBus?.broadcast({ type: "agent_thought", payload: normalized });
  }

  pushExternalKarenMetrics(partial: Partial<KarenMetricsState>): void {
    if (partial.simulation_status) {
      this.status = partial.simulation_status;
    }
    if (partial.end_reason !== undefined) {
      this.endReason = partial.end_reason;
    }

    let matchIdx = this.karensMetrics.findIndex((km) => {
      if (partial.karen_id && km.karen_id === partial.karen_id) return true;
      if (partial.karen_name && km.karen_name.toLowerCase() === partial.karen_name.toLowerCase()) {
        return true;
      }
      return false;
    });

    if (matchIdx < 0 && this.karensMetrics.length > 0) {
      matchIdx = 0;
    }

    const applyUpdate = (prev: KarenMetricsState): KarenMetricsState => {
      const nextConv =
        partial.conviction_score !== undefined ? partial.conviction_score : prev.conviction_score;
      const nextAnger =
        partial.anger_level !== undefined ? partial.anger_level : prev.anger_level;
      const convDelta =
        partial.conviction_delta !== undefined
          ? partial.conviction_delta
          : nextConv - prev.conviction_score;
      const angerDelta =
        partial.anger_delta !== undefined ? partial.anger_delta : nextAnger - prev.anger_level;

      const reactionIncremented =
        partial.turns_survived !== undefined && partial.turns_survived > prev.turns_survived;
      let nextConsecutiveMaxAnger = prev.consecutive_max_anger_turns;
      if (partial.consecutive_max_anger_turns !== undefined) {
        nextConsecutiveMaxAnger = partial.consecutive_max_anger_turns;
      } else if (nextAnger < 10) {
        nextConsecutiveMaxAnger = 0;
      } else if (reactionIncremented || partial.anger_level !== undefined) {
        nextConsecutiveMaxAnger = prev.consecutive_max_anger_turns + 1;
      }

      const nextTurn =
        partial.turn !== undefined
          ? partial.turn
          : partial.turns_survived !== undefined
            ? partial.turns_survived
            : prev.turn;

      const nextTotalMessages = Math.max(
        this.messages.length,
        partial.total_public_messages ?? prev.total_public_messages
      );

      return {
        ...prev,
        ...partial,
        conviction_score: nextConv,
        conviction_delta: convDelta,
        anger_level: nextAnger,
        anger_delta: angerDelta,
        consecutive_max_anger_turns: nextConsecutiveMaxAnger,
        turn: nextTurn,
        total_public_messages: nextTotalMessages,
      };
    };

    if (matchIdx >= 0) {
      const updated = applyUpdate(this.karensMetrics[matchIdx]);
      this.karensMetrics[matchIdx] = updated;
      if (matchIdx === 0) {
        this.karenMetrics = { ...updated };
      }
      this.telemetryBus?.broadcast({ type: "karen_metrics", payload: updated });
    } else {
      this.karenMetrics = applyUpdate(this.karenMetrics);
      this.broadcastKarenMetrics();
    }

    for (const km of this.karensMetrics) {
      if (partial.turn !== undefined) km.turn = partial.turn;
      if (partial.turns_survived !== undefined) {
        km.turns_survived = partial.turns_survived;
        if (partial.turn === undefined) km.turn = partial.turns_survived;
      }
      km.total_public_messages = Math.max(
        this.messages.length,
        partial.total_public_messages ?? km.total_public_messages
      );
      if (partial.simulation_status !== undefined) km.simulation_status = partial.simulation_status;
      if (partial.end_reason !== undefined) km.end_reason = partial.end_reason;
    }

    this.karenMetrics.total_public_messages = Math.max(
      this.messages.length,
      this.karenMetrics.total_public_messages
    );
    if (partial.simulation_status !== undefined) {
      this.karenMetrics.simulation_status = partial.simulation_status;
    }
    if (partial.end_reason !== undefined) {
      this.karenMetrics.end_reason = partial.end_reason;
    }

    if (this.status === "completed") {
      this.clearAllStatusTimers();
      for (const agent of this.agents) {
        if (agent.status !== "IDLE") {
          this.setAgentStatus(agent, "IDLE", this.getRestoredIdlePreview(agent));
        }
      }
      if (this.currentRoomId) {
        void this.mcpClient.archiveRoom(this.currentRoomId);
      }
    }

    if (this.karensMetrics.length > 1) {
      this.telemetryBus?.broadcast({ type: "session_snapshot", payload: this.getSnapshot() });
    }
  }

  private launchAutoLoop(): void {
    if (this.loopPromise) return;
    const token = this.runToken;
    this.loopPromise = (async () => {
      try {
        while (this.status === "running" && token === this.runToken) {
          await this.executeSingleTurn(token);
          if (this.status !== "running" || token !== this.runToken) break;
          await this.sleep(350);
        }
      } catch (err) {
        console.error("Orchestrator loop error:", err);
        if (token === this.runToken && this.status === "running") {
          this.status = "paused";
          this.karenMetrics.simulation_status = "paused";
          this.broadcastKarenMetrics();
        }
      } finally {
        this.loopPromise = null;
      }
    })();
  }

  private async executeSingleTurn(token: number): Promise<void> {
    if (token !== this.runToken || this.status === "completed") return;

    // Step 1: Kickoff by Karen if no opening message yet
    if (!this.kickoffPosted) {
      await this.runKarenKickoff(token);
      if (this.checkAndApplyEndConditions()) return;
      if (token !== this.runToken) return;
    }

    // Step 2: Concurrent citizen thinking & SPEAK/PASS selection
    const citizens = this.agents.filter((a) => a.card.role === "citizen");
    const publicMessages = await this.mcpClient.getGroupMessages(
      undefined,
      this.currentRoomId ?? undefined
    );

    const thinkingResults = await Promise.all(
      citizens.map(async (citizen) => {
        if (token !== this.runToken) return null;
        this.setAgentStatus(citizen, "THINKING", "Reading the group chat...");

        const directlyAddressed = this.wasDirectlyAddressed(citizen.card.name, publicMessages);
        const cooldownPenalty = citizen.spokeInLastWave && !directlyAddressed;

        const { systemPrompt, userPrompt } = buildCitizenImpulsePrompts({
          persona: citizen.card,
          groupName: this.scenario.group_name,
          publicMessages,
          privateReflections: citizen.reflections,
          globalBannedPhrases: this.bank.banned_ai_therapy_phrases,
          cooldownPenaltyActive: cooldownPenalty,
        });

        const impulse = await this.llm.generateJson<ImpulseOutput>({
          model: this.config.impulseModel,
          systemPrompt,
          userPrompt,
          temperature: this.config.temperature,
          metadata: {
            kind: "citizen_impulse",
            agentName: citizen.card.name,
            tacticId: citizen.card.strategy_or_defense_playbook.tactic_id,
            styleId: citizen.card.linguistic_fingerprint.style_id,
            claim: this.scenario.claim,
            turn: this.karenMetrics.turn + 1,
            messages: publicMessages,
          },
        });

        return { citizen, impulse, cooldownPenalty };
      })
    );

    if (token !== this.runToken) return;

    const speakers: Array<{ citizen: AgentRuntime; impulse: ImpulseOutput; effectiveUrgency: number }> = [];
    const currentTurn = this.karenMetrics.turn + 1;

    for (const item of thinkingResults) {
      if (!item) continue;
      const { citizen, impulse, cooldownPenalty } = item;
      if (impulse.reflection_note) {
        citizen.reflections.push(impulse.reflection_note);
      }

      if (impulse.decision === "PASS" || !impulse.planned_message_draft) {
        this.recordThought(citizen, {
          turn: currentTurn,
          thought_preview: impulse.thought_preview,
          full_thought_process: impulse.full_thought_process,
          planned_message_draft: null,
          decision: "PASS",
          urgency: impulse.urgency ?? 1,
          reply_to_message_id: null,
          pass_reason:
            impulse.pass_reason ?? "Decided to stay silent and watch how Karen responds.",
          reflection_note: impulse.reflection_note ?? "",
          karen_turn_snapshot: null,
        });
        citizen.spokeInLastWave = false;
        this.setAgentStatus(citizen, "IDLE", impulse.thought_preview);
      } else {
        const penalty = cooldownPenalty ? 2 : 0;
        const effectiveUrgency = Math.max(1, (impulse.urgency ?? 3) - penalty + Math.random() * 0.4);
        speakers.push({ citizen, impulse, effectiveUrgency });
      }
    }

    // Sort highest urgency first; allow 1 to 3 natural voices per wave
    speakers.sort((a, b) => b.effectiveUrgency - a.effectiveUrgency);
    const maxSpeakersInWave = Math.min(3, Math.max(1, Math.ceil(citizens.length / 2)));
    const selected = speakers.slice(0, maxSpeakersInWave);
    const deferred = speakers.slice(maxSpeakersInWave);

    for (const d of deferred) {
      this.recordThought(d.citizen, {
        turn: currentTurn,
        thought_preview: "Other neighbors jumped in first; holding back for now.",
        full_thought_process: d.impulse.full_thought_process,
        planned_message_draft: d.impulse.planned_message_draft,
        decision: "PASS",
        urgency: d.impulse.urgency,
        reply_to_message_id: d.impulse.reply_to_message_id,
        pass_reason: "Letting other citizens take the floor first so we don't dogpile.",
        reflection_note: d.impulse.reflection_note ?? "",
        karen_turn_snapshot: null,
      });
      d.citizen.spokeInLastWave = false;
      this.setAgentStatus(d.citizen, "IDLE", "Stepped back while others replied.");
    }

    // Deliver selected citizens' public messages strictly via MCP
    for (const s of selected) {
      if (token !== this.runToken || this.isCompleted()) break;
      const { citizen, impulse } = s;

      this.setAgentStatus(citizen, "TYPING", impulse.thought_preview);
      await this.sleep(this.simConfig.typing_delay_ms);
      if (token !== this.runToken) break;

      const latestPublic = await this.mcpClient.getGroupMessages(
        undefined,
        this.currentRoomId ?? undefined
      );
      const { systemPrompt, userPrompt } = buildCitizenRefinePrompts({
        persona: citizen.card,
        plannedDraft: impulse.planned_message_draft!,
        publicMessages: latestPublic,
        globalBannedPhrases: this.bank.banned_ai_therapy_phrases,
      });

      const refined = await this.llm.generateJson<{ public_message: string }>({
        model: this.config.chatModel,
        systemPrompt,
        userPrompt,
        temperature: this.config.temperature,
        metadata: {
          kind: "citizen_refine",
          agentName: citizen.card.name,
          tacticId: citizen.card.strategy_or_defense_playbook.tactic_id,
          claim: this.scenario.claim,
          turn: currentTurn,
          messages: latestPublic,
          plannedDraft: impulse.planned_message_draft,
        },
      });

      const finalMsgText = sanitizeAiTherapyPhrases(
        refined.public_message || impulse.planned_message_draft!,
        citizen.card.linguistic_fingerprint.banned_phrases,
        this.bank.banned_ai_therapy_phrases
      );

      this.recordThought(citizen, {
        turn: currentTurn,
        thought_preview: impulse.thought_preview,
        full_thought_process: impulse.full_thought_process,
        planned_message_draft: impulse.planned_message_draft,
        decision: "SPEAK",
        urgency: impulse.urgency,
        reply_to_message_id: impulse.reply_to_message_id,
        pass_reason: null,
        reflection_note: impulse.reflection_note ?? "",
        karen_turn_snapshot: null,
      });

      const posted = await this.mcpClient.sendGroupMessage(
        citizen.card.name,
        finalMsgText,
        impulse.reply_to_message_id,
        this.currentRoomId ?? undefined
      );
      this.handleIncomingPublicMcpMessage(posted);
      citizen.spokeInLastWave = true;
      this.setAgentStatus(citizen, "IDLE", impulse.thought_preview);

      if (this.checkAndApplyEndConditions()) return;
    }

    if (token !== this.runToken || this.isCompleted()) return;

    // Step 3: Karen reads public chat via MCP, evaluates POV, updates persistence metrics, replies
    await this.runKarenTurn(token, currentTurn);
    this.checkAndApplyEndConditions();
  }

  private isCompleted(): boolean {
    return this.status === "completed";
  }

  private async runKarenKickoff(token: number): Promise<void> {
    if (!this.karenRuntime) return;
    const karen = this.karenRuntime;
    this.setAgentStatus(karen, "THINKING", "Fuming and drafting opening rant...");

    const { systemPrompt, userPrompt } = buildKarenKickoffPrompts({
      karen: karen.card,
      groupName: this.scenario.group_name,
      claim: this.scenario.claim,
      openingHint: this.scenario.opening_hint,
    });

    const out = await this.llm.generateJson<KarenKickoffOutput>({
      model: this.config.chatModel,
      systemPrompt,
      userPrompt,
      temperature: this.config.temperature,
      metadata: {
        kind: "karen_kickoff",
        agentName: karen.card.name,
        claim: this.scenario.claim,
        turn: 0,
      },
    });

    if (token !== this.runToken) return;

    this.setAgentStatus(karen, "TYPING", out.thought_preview);
    await this.sleep(Math.min(500, this.simConfig.typing_delay_ms));
    if (token !== this.runToken) return;

    const text = sanitizeAiTherapyPhrases(
      out.public_message,
      karen.card.linguistic_fingerprint.banned_phrases,
      this.bank.banned_ai_therapy_phrases
    );

    this.recordThought(karen, {
      turn: 0,
      thought_preview: out.thought_preview,
      full_thought_process: out.full_thought_process,
      planned_message_draft: text,
      decision: "SPEAK",
      urgency: 5,
      reply_to_message_id: null,
      pass_reason: null,
      reflection_note: "Set the tone immediately.",
      karen_turn_snapshot: {
        conviction_score: this.karenMetrics.conviction_score,
        conviction_delta: 0,
        anger_level: this.karenMetrics.anger_level,
        anger_delta: 0,
        state_reason: "Initial aggressive opening claim.",
        triggers_hit: [],
      },
    });

    const posted = await this.mcpClient.sendGroupMessage(
      karen.card.name,
      text,
      null,
      this.currentRoomId ?? undefined
    );
    this.handleIncomingPublicMcpMessage(posted);
    this.lastKarenSeenMessageId = posted.message_id;
    this.kickoffPosted = true;
    this.setAgentStatus(karen, "IDLE", out.thought_preview);
  }

  private async runKarenTurn(token: number, turnNumber: number): Promise<void> {
    if (!this.karenRuntime) return;
    const karen = this.karenRuntime;
    this.setAgentStatus(karen, "THINKING", "Reading replies and defending stance...");

    const fullPublic = await this.mcpClient.getGroupMessages(
      undefined,
      this.currentRoomId ?? undefined
    );
    const newSinceLast = await this.mcpClient.getGroupMessages(
      this.lastKarenSeenMessageId,
      this.currentRoomId ?? undefined
    );
    const triggersHit = detectEscalationTriggers(karen.card, newSinceLast);

    const { systemPrompt, userPrompt } = buildKarenTurnPrompts({
      karen: karen.card,
      groupName: this.scenario.group_name,
      claim: this.scenario.claim,
      publicMessages: fullPublic,
      privateReflections: karen.reflections,
      currentConviction: this.karenMetrics.conviction_score,
      currentAnger: this.karenMetrics.anger_level,
      triggersHit,
      globalBannedPhrases: this.bank.banned_ai_therapy_phrases,
    });

    const out = await this.llm.generateJson<KarenTurnOutput>({
      model: this.config.chatModel,
      systemPrompt,
      userPrompt,
      temperature: this.config.temperature,
      metadata: {
        kind: "karen_turn",
        agentName: karen.card.name,
        claim: this.scenario.claim,
        turn: turnNumber,
        currentConviction: this.karenMetrics.conviction_score,
        currentAnger: this.karenMetrics.anger_level,
        triggersHit,
        messages: fullPublic,
      },
    });

    if (token !== this.runToken) return;

    const clamped = clampKarenScoreDeltas({
      karen: karen.card,
      currentConviction: this.karenMetrics.conviction_score,
      currentAnger: this.karenMetrics.anger_level,
      proposedConvictionDelta: out.conviction_delta ?? 0,
      proposedAngerDelta: out.anger_delta ?? 0,
      triggersHit,
      maxDropPerTurn: this.simConfig.max_conviction_drop_per_turn,
    });

    const consecutiveMaxAnger =
      clamped.nextAnger >= 10 ? this.karenMetrics.consecutive_max_anger_turns + 1 : 0;

    const willRageQuit = consecutiveMaxAnger >= 2;
    const willConcede = !willRageQuit && clamped.nextConviction <= 15 && Boolean(out.conceded);

    let replyText = sanitizeAiTherapyPhrases(
      out.public_message,
      karen.card.linguistic_fingerprint.banned_phrases,
      this.bank.banned_ai_therapy_phrases
    );

    if (willRageQuit) {
      replyText =
        "You know what?! I am DONE with this condescending group chat!! Believe whatever garbage you want, I'm muting this circus!!";
    }

    if (out.reflection_note) {
      karen.reflections.push(out.reflection_note);
    }

    this.karenMetrics = {
      ...this.karenMetrics,
      turn: turnNumber,
      turns_survived: willConcede || willRageQuit ? turnNumber - 1 : turnNumber,
      total_public_messages: this.messages.length,
      conviction_score: clamped.nextConviction,
      conviction_delta: clamped.convictionDelta,
      anger_level: clamped.nextAnger,
      anger_delta: clamped.angerDelta,
      consecutive_max_anger_turns: consecutiveMaxAnger,
      state_reason:
        triggersHit.length > 0
          ? `Escalation triggered by "${triggersHit.join(", ")}" (+anger, hardened stance).`
          : out.state_reason || "Held ground against citizen arguments.",
    };

    if (willConcede) {
      this.endReason = "convinced";
    } else if (willRageQuit) {
      this.endReason = "rage_quit";
    }

    const latestNonKaren = [...fullPublic].reverse().find((m) => m.sender !== karen.card.name);

    this.recordThought(karen, {
      turn: turnNumber,
      thought_preview: out.thought_preview,
      full_thought_process: out.full_thought_process,
      planned_message_draft: out.planned_message_draft ?? replyText,
      decision: "SPEAK",
      urgency: 5,
      reply_to_message_id: latestNonKaren?.message_id ?? null,
      pass_reason: null,
      reflection_note: out.reflection_note ?? "",
      karen_turn_snapshot: {
        conviction_score: this.karenMetrics.conviction_score,
        conviction_delta: this.karenMetrics.conviction_delta,
        anger_level: this.karenMetrics.anger_level,
        anger_delta: this.karenMetrics.anger_delta,
        state_reason: this.karenMetrics.state_reason,
        triggers_hit: triggersHit,
      },
    });

    this.setAgentStatus(karen, "TYPING", out.thought_preview);
    await this.sleep(this.simConfig.typing_delay_ms);
    if (token !== this.runToken) return;

    const posted = await this.mcpClient.sendGroupMessage(
      karen.card.name,
      replyText,
      latestNonKaren?.message_id ?? null,
      this.currentRoomId ?? undefined
    );
    this.handleIncomingPublicMcpMessage(posted);
    this.lastKarenSeenMessageId = posted.message_id;
    this.setAgentStatus(karen, "IDLE", out.thought_preview);
    this.broadcastKarenMetrics();
  }

  private checkAndApplyEndConditions(): boolean {
    if (this.endReason === "convinced" || this.endReason === "rage_quit") {
      this.status = "completed";
      this.karenMetrics.simulation_status = "completed";
      this.karenMetrics.end_reason = this.endReason;
      this.broadcastKarenMetrics();
      if (this.currentRoomId) {
        void this.mcpClient.archiveRoom(this.currentRoomId);
      }
      return true;
    }

    if (this.messages.length >= this.simConfig.max_messages) {
      this.endReason = "max_messages_reached";
      this.status = "completed";
      this.karenMetrics.simulation_status = "completed";
      this.karenMetrics.end_reason = "max_messages_reached";
      this.broadcastKarenMetrics();
      if (this.currentRoomId) {
        void this.mcpClient.archiveRoom(this.currentRoomId);
      }
      return true;
    }

    return false;
  }

  private wasDirectlyAddressed(citizenName: string, messages: PublicMcpMessage[]): boolean {
    if (!this.karenRuntime) return false;
    const karenName = this.karenRuntime.card.name;
    const latestKaren = [...messages]
      .reverse()
      .find((m) => m.sender === karenName);
    if (!latestKaren) return false;
    if (latestKaren.text.toLowerCase().includes(citizenName.toLowerCase())) return true;
    if (latestKaren.reply_to_message_id) {
      const target = messages.find((m) => m.message_id === latestKaren.reply_to_message_id);
      if (target?.sender === citizenName) return true;
    }
    return false;
  }

  private setAgentStatus(agent: AgentRuntime, status: AgentStatus, thoughtPreview: string): void {
    this.clearAgentStatusTimer(agent.card.id);
    agent.status = status;
    agent.thoughtPreview = thoughtPreview;
    this.telemetryBus?.broadcast({
      type: "agent_status",
      payload: {
        agent_id: agent.card.id,
        agent_name: agent.card.name,
        role: agent.card.role,
        status,
        thought_preview: thoughtPreview,
        updated_at: new Date().toISOString(),
      },
    });
  }

  private recordThought(
    agent: AgentRuntime,
    entry: Omit<AgentThoughtEntry, "entry_id" | "agent_id" | "agent_name" | "role" | "timestamp">
  ): void {
    this.thoughtSeq += 1;
    const fullEntry: AgentThoughtEntry = {
      entry_id: `th_${String(this.thoughtSeq).padStart(4, "0")}`,
      agent_id: agent.card.id,
      agent_name: agent.card.name,
      role: agent.card.role,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    agent.thoughts.push(fullEntry);
    this.telemetryBus?.broadcast({
      type: "agent_thought",
      payload: fullEntry,
    });
  }

  private broadcastKarenMetrics(): void {
    this.telemetryBus?.broadcast({
      type: "karen_metrics",
      payload: { ...this.karenMetrics },
    });
  }

  private createDefaultKarenMetrics(
    karenId: string,
    karenName: string,
    simulationStatus: SimulationStatus
  ): KarenMetricsState {
    return {
      karen_id: karenId,
      karen_name: karenName,
      turn: 0,
      turns_survived: 0,
      total_public_messages: 0,
      conviction_score: 100,
      conviction_delta: 0,
      anger_level: 6,
      anger_delta: 0,
      consecutive_max_anger_turns: 0,
      state_reason: "Initial stance before debate.",
      simulation_status: simulationStatus,
      end_reason: null,
    };
  }

  private createAgentRuntimeFromSpec(
    spec: ExternalAgentSpec,
    defaultRole: AgentRole,
    idx: number
  ): AgentRuntime {
    const role = spec.role ?? defaultRole;
    const pool = role === "karen" ? this.bank.karens : this.bank.citizens;
    const matched = pool.find(
      (p) =>
        (spec.id && p.id === spec.id) ||
        p.name.toLowerCase() === spec.name.toLowerCase()
    );

    const karenColors = ["#E11D48", "#EF4444", "#DC2626", "#F97316", "#BE123C"];
    const citizenColors = [
      "#3B82F6",
      "#10B981",
      "#8B5CF6",
      "#06B6D4",
      "#F59E0B",
      "#14B8A6",
      "#6366F1",
    ];

    const card: PersonaCard = matched
      ? {
          ...matched,
          name: spec.name || matched.name,
          archetype_label: spec.archetype_label || matched.archetype_label,
          avatar_color: spec.avatar_color || matched.avatar_color,
        }
      : {
          id:
            spec.id ||
            `${role}_${spec.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${idx}`,
          role,
          name: spec.name,
          archetype_label:
            spec.archetype_label ||
            (role === "karen" ? "Stubborn Debater" : "Neighborhood Participant"),
          avatar_color:
            spec.avatar_color ||
            (role === "karen"
              ? karenColors[idx % karenColors.length]
              : citizenColors[idx % citizenColors.length]),
          identity_and_immediate_stake: {
            full_name: spec.name,
            age: 35,
            occupation: "Community member",
            background: "External /swarm participant.",
            default_five_minutes_ago: "Opening the neighborhood chat.",
          },
          worldview_and_ocean: {
            ocean: { openness: 3, conscientiousness: 3, extraversion: 3, agreeableness: 3, neuroticism: 3 },
            core_beliefs: [],
          },
          strategy_or_defense_playbook: {
            tactic_id: spec.id || `${role}_swarm`,
            tactic_name:
              spec.tactic_name ||
              spec.archetype_label ||
              (role === "karen" ? "Karen Defenses" : "Participant"),
            initial_conviction: spec.initial_conviction ?? 100,
            initial_anger: spec.initial_anger ?? 6,
          },
          linguistic_fingerprint: {
            style_id: "swarm_participant",
            casing_and_punctuation: "Natural chat",
            word_count_range: [10, 40],
            signature_lexicon: [],
            banned_phrases: [],
          },
          communication_blind_spot: "",
          private_thought_and_plan_template: {
            drawer_title:
              spec.drawer_title ||
              (role === "karen" ? "Karen's POV" : "How to calm Karen down"),
            reflection_prompts: [],
          },
        };

    if (matched) {
      if (spec.tactic_name) {
        card.strategy_or_defense_playbook = {
          ...matched.strategy_or_defense_playbook,
          tactic_name: spec.tactic_name,
        };
      }
      if (spec.drawer_title) {
        card.private_thought_and_plan_template = {
          ...matched.private_thought_and_plan_template,
          drawer_title: spec.drawer_title,
        };
      }
    }

    return {
      card,
      status: "IDLE",
      thoughtPreview:
        role === "karen"
          ? "Waiting to open the group chat..."
          : "Quietly glancing at notifications...",
      thoughts: [],
      reflections: [],
      spokeInLastWave: false,
    };
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
