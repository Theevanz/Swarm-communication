import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type TopologyType = "small_world" | "erdos_renyi" | "custom";
export type AgentInfoStatus = "neutral" | "informed";
export type SimulationStatus = "idle" | "waiting_for_agents" | "running" | "completed";

export interface InitSimulationArgs {
  topology: TopologyType;
  agent_count?: number;
  agent_names?: string[];
  directed?: boolean;
  seed?: string;
  // Small-World (Watts-Strogatz)
  k?: number;
  beta?: number;
  // Erdos-Renyi
  p?: number;
  m?: number;
  // Custom graph
  adjacency?: Record<string, string[]>;
  edges?: Array<{ from: string; to: string }>;
  // Diffusion parameters
  seed_agents?: string[];
  seed_information: string;
  max_turns?: number;
  auto_start?: boolean;
  persuasion?: Partial<PersuasionConfig>;
}

export interface Edge {
  from: string;
  to: string;
}

export interface GraphMetrics {
  nodeCount: number;
  edgeCount: number;
  directed: boolean;
  avgDegree: number;
  density: number;
  clusteringCoefficient: number;
  connectedComponents: number;
  avgShortestPathLength: number | null;
  diameter: number | null;
  reachablePairRatio: number;
}

export interface PersuasionConfig {
  /** Belief (0-100) an agent must reach before the conversion gate can fire. */
  threshold: number;
  /** Std-dev of seeded Gaussian noise added to every belief update. */
  noiseSigma: number;
  /** Max failed/ongoing pitches per directed speaker->listener pair before the edge is abandoned. */
  maxPitchesPerEdge: number;
  /** Pushy + low-quality pitches hurt more and erode trust. */
  backfire: boolean;
  /** Width of the sigmoid conversion gate around the threshold. */
  gateWidth: number;
  /** Belief bonus per extra distinct convinced neighbour pitching in the same turn. */
  socialProofBonus: number;
  /** Belief points at q = 1 for a fully trusting, non-skeptical listener. */
  baseGain: number;
}

export type BeliefState = "unaware" | "skeptical" | "curious" | "leaning" | "convinced";
export type Phase = "pitch" | "evaluate";
export type ChannelState = "silent" | "persuading" | "converted" | "abandoned";

export interface AgentTraits {
  /** 0..1, higher = harder to persuade. */
  skepticism: number;
  /** Starting belief in the claim before anyone pitches it. */
  priorBelief: number;
  /** Default trust applied to a neighbour with no history. */
  baseTrust: number;
  /** One-line voice hint for roleplay. */
  voice: string;
}

export interface Rubric {
  evidence: number;
  addresses_doubts: number;
  plausibility: number;
  tone: number;
}

export interface Evaluation {
  id: string;
  turn: number;
  agent: string;
  from: string;
  roomId: string;
  messageIds: string[];
  rubric: Rubric | null;
  quality: number;
  pushy: boolean;
  gain: number;
  noise: number;
  socialProof: number;
  researchDelta: number;
  didResearch: boolean;
  delta: number;
  beliefBefore: number;
  beliefAfter: number;
  stateAfter: BeliefState;
  gateProbability: number | null;
  gateRoll: number | null;
  converted: boolean;
  thought: string;
  timestamp: string;
  skipped?: boolean;
}

export interface BeliefPoint {
  turn: number;
  belief: number;
  state: BeliefState;
}

export interface SimMessage {
  id: string;
  seq: number;
  turn: number;
  phase: Phase;
  timestamp: string;
  from: string;
  to: string;
  roomId: string;
  messageId: string;
  message: string;
  kind: "pitch" | "reply" | "other";
  carriesInfo: boolean;
  causedSpread: boolean;
}

export interface BlockedAttempt {
  id: string;
  seq: number;
  turn: number;
  timestamp: string;
  from: string;
  to: string;
  message: string;
  reason: string;
}

export interface Channel {
  key: string;
  from: string;
  to: string;
  directed: boolean;
  roomId: string | null;
  state: ChannelState;
  openedAtTurn: number | null;
  /** pitches recorded per speaker name */
  pitchCount: Record<string, number>;
  messageCount: number;
}

export interface AgentNodeState {
  name: string;
  index: number;
  registered: boolean;
  status: AgentInfoStatus;
  isSeed: boolean;
  informedAtTurn: number | null;
  informedBy: string | null;
  knowledge: string[];
  neighbors: string[];
  incomingNeighbors: string[];
  belief: number;
  beliefState: BeliefState;
  traits: AgentTraits;
  trust: Record<string, number>;
  researched: boolean;
  beliefHistory: BeliefPoint[];
  evaluations: Evaluation[];
  sentMessagesCount: number;
  receivedMessagesCount: number;
}

export interface TurnRecord {
  turn: number;
  kind: "seed" | "round";
  startedAt: string;
  endedAt: string | null;
  activeAgents: string[];
  pitchers: string[];
  evaluators: string[];
  newlyInformed: string[];
  informedSnapshot: string[];
  beliefSnapshot: Record<string, number>;
  messages: SimMessage[];
  blockedAttempts: BlockedAttempt[];
  evaluations: Evaluation[];
}

export type LogEventType =
  | "simulation_init"
  | "seed"
  | "agent_registered"
  | "turn_start"
  | "phase_start"
  | "room_opened"
  | "channel_abandoned"
  | "message_mirrored"
  | "message_blocked"
  | "evaluation"
  | "turn_note"
  | "turn_end"
  | "simulation_complete";

export interface LogEvent {
  seq: number;
  timestamp: string;
  runId: string;
  turn: number;
  type: LogEventType;
  from?: string;
  to?: string;
  message?: string;
  carriesInfo?: boolean;
  causedSpread?: boolean;
  details?: Record<string, unknown>;
}

export interface SimulationConfigSummary {
  topology: TopologyType;
  directed: boolean;
  seed: string;
  params: Record<string, unknown>;
  seedAgents: string[];
  seedInformation: string;
  maxTurns: number;
  autoStart: boolean;
  persuasion: PersuasionConfig;
  bulletinUrl: string;
}

export interface SimulationSnapshot {
  runId: string | null;
  status: SimulationStatus;
  createdAt: string | null;
  config: SimulationConfigSummary | null;
  metrics: GraphMetrics | null;
  nodes: AgentNodeState[];
  edges: Edge[];
  channels: Channel[];
  currentTurn: number;
  phase: Phase | null;
  step: number;
  activeAgents: string[];
  endedTurnAgents: string[];
  turns: TurnRecord[];
  logs: LogEvent[];
  stats: {
    totalAgents: number;
    registeredAgents: number;
    informedCount: number;
    neutralCount: number;
    totalMessages: number;
    totalBlocked: number;
    roomsOpened: number;
    totalEdges: number;
  };
}

export interface TurnWaiter {
  agentName: string;
  resolve: (result: Record<string, unknown>) => void;
}

/**
 * Recoverable tool error carrying an LLM-actionable recovery hint.
 */
export class ToolError extends Error {
  readonly hint: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, hint: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ToolError";
    this.hint = hint;
    this.details = details;
  }
}

export function okResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function errResult(
  message: string,
  hint: string,
  details?: Record<string, unknown>
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: message,
            hint,
            ...(details ? { details } : {}),
          },
          null,
          2
        ),
      },
    ],
  };
}
