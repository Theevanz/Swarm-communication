import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { SimulationManager } from "./simulator.js";
import { errResult, okResult, ToolError } from "./types.js";

function wrapToolHandler<Args>(
  _toolName: string,
  fn: (args: Args) => Promise<unknown> | unknown
): (args: Args) => Promise<CallToolResult> {
  return async (args: Args) => {
    try {
      const result = await fn(args);
      return okResult(result);
    } catch (err) {
      if (err instanceof ToolError) {
        return errResult(err.message, err.hint, err.details);
      }
      const message = err instanceof Error ? err.message : String(err);
      return errResult(
        message,
        "Unexpected graph-information-spread error; inspect state via get_simulation_overview or get_agent_state."
      );
    }
  };
}

const agentNameSchema = z
  .string()
  .min(2)
  .max(32)
  .describe("Unique agent name (2-32 chars: letters, numbers, underscores, hyphens).");

export const initSimulationSchema = z.object({
  topology: z
    .enum(["small_world", "erdos_renyi", "custom"])
    .describe("Graph model: small_world (Watts-Strogatz), erdos_renyi, or custom."),
  agent_count: z
    .number()
    .int()
    .min(2)
    .max(100)
    .optional()
    .describe("Number of agents (2-100) when agent_names is omitted."),
  agent_names: z
    .array(agentNameSchema)
    .min(2)
    .max(100)
    .optional()
    .describe("Optional explicit ordered list of agent names."),
  directed: z
    .boolean()
    .optional()
    .describe("Directed edges (default false for small_world/erdos_renyi, true for custom)."),
  seed: z.string().optional().describe("Optional deterministic PRNG seed."),
  k: z
    .number()
    .int()
    .min(2)
    .max(98)
    .optional()
    .describe("Small-world: even ring neighbor count per node (default min(4, maxEvenK))."),
  beta: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Small-world: rewiring probability beta in [0, 1] (default 0.2)."),
  p: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Erdos-Renyi G(n,p): edge probability p in [0, 1] (default 0.3)."),
  m: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Erdos-Renyi G(n,m): exact number of edges to sample instead of p."),
  adjacency: z
    .record(z.string(), z.array(z.string()))
    .optional()
    .describe("Custom topology adjacency map, e.g. { \"agent_1\": [\"agent_4\", \"agent_5\"] }."),
  edges: z
    .array(z.object({ from: z.string(), to: z.string() }))
    .optional()
    .describe("Custom topology explicit edge list [{ from, to }]."),
  seed_agents: z
    .array(agentNameSchema)
    .min(1)
    .optional()
    .describe("Agent(s) holding the initial information on Turn 1 (default: first agent)."),
  seed_information: z
    .string()
    .min(1)
    .max(1000)
    .describe("Initial information payload seeded on Turn 1 for agents to communicate."),
  max_turns: z
    .number()
    .int()
    .min(2)
    .max(50)
    .optional()
    .describe("Maximum turns before completion (default 20)."),
  auto_start: z
    .boolean()
    .optional()
    .describe("Auto-open Turn 2 once all agents register (default true)."),
  persuasion: z
    .object({
      threshold: z.number().min(40).max(100).optional().describe("Belief needed before conversion can fire (default 65)."),
      noiseSigma: z.number().min(0).max(30).optional().describe("Seeded noise on each belief update (default 4)."),
      maxPitchesPerEdge: z.number().int().min(1).max(20).optional().describe("Pitches per speaker->listener before giving up (default 4)."),
      backfire: z.boolean().optional().describe("Pushy low-quality pitches backfire (default true)."),
      gateWidth: z.number().min(0.5).max(20).optional().describe("Sigmoid width of the conversion gate (default 3)."),
      socialProofBonus: z.number().min(0).max(30).optional().describe("Bonus when several neighbors pitch in one turn (default 8)."),
      baseGain: z.number().min(5).max(100).optional().describe("Belief points at perfect pitch quality (default 75)."),
    })
    .optional()
    .describe("Persuasion model tuning. Conversion is probabilistic, seeded by `seed`."),
});

export function createMcpServer(simulator: SimulationManager): McpServer {
  const server = new McpServer({
    name: "graph-information-spread-mcp-server",
    version: "0.1.0",
  });

  server.registerTool(
    "init_simulation",
    {
      description:
        "Initialize a graph-constrained persuasion simulation (small_world, erdos_renyi, or custom), compute graph metrics, and seed Turn 1. Requires Core bulletin-mcp: every edge gets its own bulletin room, created only when its two agents first talk.",
      inputSchema: initSimulationSchema.shape,
    },
    wrapToolHandler("init_simulation", async (args) => {
      const snap = await simulator.initSimulation(args);
      return {
        runId: snap.runId,
        status: snap.status,
        currentTurn: snap.currentTurn,
        config: snap.config,
        metrics: snap.metrics,
        nodes: snap.nodes.map((n) => ({
          name: n.name,
          status: n.status,
          isSeed: n.isSeed,
          neighbors: n.neighbors,
        })),
        edges: snap.edges,
      };
    })
  );

  server.registerTool(
    "get_simulation_overview",
    {
      description:
        "Get current simulation status, graph topology, metrics, per-agent status, and turn-by-turn spread summary.",
      inputSchema: {},
    },
    wrapToolHandler("get_simulation_overview", () => simulator.getOverview())
  );

  server.registerTool(
    "start_simulation",
    {
      description:
        "Manually open Turn 2 (pitch phase) immediately if waiting_for_agents (e.g., when auto_start is false or only a subset of agents registered).",
      inputSchema: {},
    },
    wrapToolHandler("start_simulation", () => {
      const snap = simulator.startSimulation();
      return {
        runId: snap.runId,
        status: snap.status,
        currentTurn: snap.currentTurn,
        activeAgents: snap.activeAgents,
      };
    })
  );

  server.registerTool(
    "advance_turn",
    {
      description:
        "Coordinator escape hatch: force the current phase barrier (pitch -> evaluate -> next turn).",
      inputSchema: {},
    },
    wrapToolHandler("advance_turn", async () => {
      const snap = await simulator.advanceTurn();
      return {
        runId: snap.runId,
        status: snap.status,
        currentTurn: snap.currentTurn,
        activeAgents: snap.activeAgents,
      };
    })
  );

  server.registerTool(
    "get_logs",
    {
      description: "Query central structured simulation logs (public events only; private evaluations are redacted), optionally filtered by turn or agent.",
      inputSchema: {
        turn: z.number().int().min(0).optional().describe("Optional turn number filter."),
        agent: agentNameSchema.optional().describe("Optional agent name filter (from or to)."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Maximum number of most-recent events to return (default 200)."),
      },
    },
    wrapToolHandler("get_logs", (args) => simulator.getLogs(args))
  );

  server.registerTool(
    "register_agent",
    {
      description:
        "Register a worker agent in the active simulation. Returns your persona, neighbors and seed status. Auto-opens Turn 2 when all agents register.",
      inputSchema: {
        agent_name: agentNameSchema,
      },
    },
    wrapToolHandler("register_agent", ({ agent_name }) => simulator.registerAgent(agent_name))
  );

  server.registerTool(
    "get_agent_state",
    {
      description:
        "Inspect YOUR OWN state: knowledge, belief, persona, neighbors, current phase tasks, and whether it is your turn.",
      inputSchema: {
        agent_name: agentNameSchema,
      },
    },
    wrapToolHandler("get_agent_state", ({ agent_name }) => simulator.getAgentState(agent_name))
  );

  server.registerTool(
    "wait_for_turn",
    {
      description:
        "Block until it is your turn in the current PHASE. Each turn has a 'pitch' phase (convinced agents persuade unconvinced neighbors) then an 'evaluate' phase (listeners judge pitches and reply). Returns status='your_turn' with `phase` and `tasks`, or 'completed' / 'reset' / 'timeout'.",
      inputSchema: {
        agent_name: agentNameSchema,
        last_seen_step: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("The `step` value of the last phase you already acted on (default 0). Pass result.step after each phase."),
        timeout_ms: z
          .number()
          .int()
          .min(1000)
          .max(120000)
          .optional()
          .describe("Wait timeout in milliseconds (1000-120000, default 30000)."),
      },
    },
    wrapToolHandler("wait_for_turn", (args) => simulator.waitForTurn(args))
  );

  server.registerTool(
    "open_room",
    {
      description:
        "PITCH PHASE ONLY. Start (or re-enter) the bulletin board for your edge with one neighbor. The room is created the first time you talk to that neighbor; 1 edge = 1 room. Returns the bulletin room_id to use with post_message / get_messages.",
      inputSchema: {
        agent_name: agentNameSchema,
        neighbor: agentNameSchema.describe("The neighbor you were assigned to pitch in tasks.pitch."),
      },
    },
    wrapToolHandler("open_room", (args) => simulator.openRoom(args))
  );

  server.registerTool(
    "submit_evaluation",
    {
      description:
        "EVALUATE PHASE ONLY, PRIVATE. After reading a pitch on bulletin, score it with a rubric (1-5). The server updates your hidden belief (with trust, noise, social proof and a conversion gate) and returns a verdict plus reply guidance. Never put these scores or your thoughts on the bulletin.",
      inputSchema: {
        agent_name: agentNameSchema,
        from_agent: agentNameSchema.describe("The speaker whose pitch you are evaluating."),
        rubric: z
          .object({
            evidence: z.number().int().min(1).max(5).describe("Quality/credibility of evidence offered."),
            addresses_doubts: z.number().int().min(1).max(5).describe("Did it answer the doubts you raised earlier?"),
            plausibility: z.number().int().min(1).max(5).describe("How plausible given your own worldview."),
            tone: z.number().int().min(1).max(5).describe("1 = pushy/condescending, 5 = respectful."),
          })
          .describe("Honest, in-character rubric. 3 is neutral."),
        private_thought: z.string().max(1200).optional().describe("Your private reasoning (shown only in the human portal)."),
        did_research: z
          .boolean()
          .optional()
          .describe("True if you genuinely reasoned from your own knowledge about whether the claim is true (one-time bonus once you are at least curious)."),
      },
    },
    wrapToolHandler("submit_evaluation", (args) => simulator.submitEvaluation(args))
  );

  server.registerTool(
    "give_up_on",
    {
      description:
        "PITCH PHASE ONLY (optional). Abandon persuading a specific neighbor when further attempts seem futile. Marks the edge as abandoned.",
      inputSchema: {
        agent_name: agentNameSchema,
        neighbor: agentNameSchema.describe("The neighbor in tasks.pitch to stop pitching."),
        reason: z.string().max(300).optional().describe("Optional brief reason for giving up."),
      },
    },
    wrapToolHandler("give_up_on", (args) => simulator.giveUpOn(args))
  );

  server.registerTool(
    "end_turn",
    {
      description:
        "Finish your part of the CURRENT PHASE (pitch or evaluate). When all active agents have ended the phase, the simulation advances (pitch -> evaluate -> next turn). Unevaluated pitches count as having no effect.",
      inputSchema: {
        agent_name: agentNameSchema,
        note: z.string().max(300).optional().describe("Optional brief PUBLIC note for the central log."),
      },
    },
    wrapToolHandler("end_turn", (args) => simulator.endTurn(args))
  );

  return server;
}
