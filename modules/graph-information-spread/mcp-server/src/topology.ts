import { randomUUID } from "node:crypto";
import { type Edge, type GraphMetrics, type InitSimulationArgs, ToolError } from "./types.js";

const AGENT_NAME_REGEX = /^[a-zA-Z0-9_-]{2,32}$/;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Deterministic 32-bit string hash (xmur3) + PRNG (mulberry32).
 */
function createRng(seedStr: string): () => number {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = (() => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  })();

  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function validateAgentName(name: string): string {
  const trimmed = name.trim();
  if (!AGENT_NAME_REGEX.test(trimmed)) {
    throw new ToolError(
      `Invalid agent name "${name}".`,
      "Use 2-32 characters containing only letters, numbers, underscores, or hyphens (e.g., agent_1, bot_3)."
    );
  }
  return trimmed;
}

export function resolveNodeNames(args: InitSimulationArgs): string[] {
  if (args.agent_names && args.agent_names.length > 0) {
    const validated = args.agent_names.map(validateAgentName);
    const seen = new Set<string>();
    for (const name of validated) {
      if (seen.has(name)) {
        throw new ToolError(
          `Duplicate agent name "${name}" in agent_names.`,
          "Ensure all entries in agent_names are unique."
        );
      }
      seen.add(name);
    }
    return validated;
  }

  if (args.agent_count !== undefined) {
    const count = Math.floor(args.agent_count);
    if (!Number.isFinite(count) || count < 2 || count > 100) {
      throw new ToolError(
        `Invalid agent_count "${args.agent_count}".`,
        "Provide agent_count between 2 and 100."
      );
    }
    return Array.from({ length: count }, (_, i) => `agent_${i + 1}`);
  }

  if (args.topology === "custom") {
    const inferred: string[] = [];
    const seen = new Set<string>();
    const add = (raw: string) => {
      const name = validateAgentName(raw);
      if (!seen.has(name)) {
        seen.add(name);
        inferred.push(name);
      }
    };

    if (args.adjacency) {
      for (const [src, targets] of Object.entries(args.adjacency)) {
        add(src);
        for (const t of targets) add(t);
      }
    }
    if (args.edges) {
      for (const edge of args.edges) {
        add(edge.from);
        add(edge.to);
      }
    }
    if (inferred.length >= 2) {
      return inferred;
    }
    throw new ToolError(
      "Custom topology requires at least 2 agents via agent_count, agent_names, adjacency, or edges.",
      "Specify agent_count/agent_names or provide at least 2 nodes in adjacency/edges."
    );
  }

  return Array.from({ length: 8 }, (_, i) => `agent_${i + 1}`);
}

export interface BuiltTopology {
  nodes: string[];
  edges: Edge[];
  outgoing: Map<string, string[]>;
  incoming: Map<string, string[]>;
  directed: boolean;
  seed: string;
  params: Record<string, unknown>;
  metrics: GraphMetrics;
}

function finalizeEdges(
  nodes: string[],
  rawEdges: Edge[],
  directed: boolean
): {
  edges: Edge[];
  outgoing: Map<string, string[]>;
  incoming: Map<string, string[]>;
} {
  const nodeIndex = new Map<string, number>();
  nodes.forEach((n, idx) => nodeIndex.set(n, idx));

  const outSets = new Map<string, Set<string>>();
  const inSets = new Map<string, Set<string>>();
  for (const n of nodes) {
    outSets.set(n, new Set());
    inSets.set(n, new Set());
  }

  const edgeKeys = new Set<string>();
  const edges: Edge[] = [];

  for (const e of rawEdges) {
    if (!nodeIndex.has(e.from)) {
      throw new ToolError(
        `Unknown source agent "${e.from}" in edge list.`,
        `Valid agents are: ${nodes.join(", ")}`
      );
    }
    if (!nodeIndex.has(e.to)) {
      throw new ToolError(
        `Unknown target agent "${e.to}" in edge list.`,
        `Valid agents are: ${nodes.join(", ")}`
      );
    }
    if (e.from === e.to) continue; // ignore self-loops

    if (directed) {
      const key = `${e.from}->${e.to}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ from: e.from, to: e.to });
      outSets.get(e.from)!.add(e.to);
      inSets.get(e.to)!.add(e.from);
    } else {
      const aIdx = nodeIndex.get(e.from)!;
      const bIdx = nodeIndex.get(e.to)!;
      const [u, v] = aIdx < bIdx ? [e.from, e.to] : [e.to, e.from];
      const key = `${u}--${v}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ from: u, to: v });
      outSets.get(u)!.add(v);
      outSets.get(v)!.add(u);
      inSets.get(u)!.add(v);
      inSets.get(v)!.add(u);
    }
  }

  const sortByNodeOrder = (set: Set<string>) =>
    Array.from(set).sort((a, b) => nodeIndex.get(a)! - nodeIndex.get(b)!);

  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const n of nodes) {
    outgoing.set(n, sortByNodeOrder(outSets.get(n)!));
    incoming.set(n, sortByNodeOrder(inSets.get(n)!));
  }

  return { edges, outgoing, incoming };
}

function generateSmallWorld(
  nodes: string[],
  options: { k?: number; beta?: number; directed: boolean; rng: () => number }
): { edges: Edge[]; params: Record<string, unknown> } {
  const n = nodes.length;
  if (n < 2) {
    throw new ToolError("Small-World topology requires at least 2 agents.", "Increase agent_count to >= 2.");
  }

  if (n === 2) {
    const edges = options.directed
      ? [
          { from: nodes[0], to: nodes[1] },
          { from: nodes[1], to: nodes[0] },
        ]
      : [{ from: nodes[0], to: nodes[1] }];
    return {
      edges,
      params: { k: 1, beta: 0 },
    };
  }

  const maxEvenK = n % 2 === 0 ? n - 2 : n - 1;
  const requestedK = options.k !== undefined ? Math.floor(options.k) : Math.min(4, maxEvenK);
  let k = Math.max(2, Math.min(maxEvenK, requestedK));
  if (k % 2 !== 0) {
    k = k > 2 ? k - 1 : 2;
  }
  const halfK = k / 2;
  const beta = Math.max(0, Math.min(1, options.beta ?? 0.2));

  if (!options.directed) {
    const adj = Array.from({ length: n }, () => new Set<number>());
    const addUndirected = (u: number, v: number) => {
      adj[u].add(v);
      adj[v].add(u);
    };
    const removeUndirected = (u: number, v: number) => {
      adj[u].delete(v);
      adj[v].delete(u);
    };

    for (let i = 0; i < n; i++) {
      for (let j = 1; j <= halfK; j++) {
        addUndirected(i, (i + j) % n);
      }
    }

    for (let j = 1; j <= halfK; j++) {
      for (let i = 0; i < n; i++) {
        const target = (i + j) % n;
        if (!adj[i].has(target)) continue;
        if (options.rng() >= beta) continue;

        const candidates: number[] = [];
        for (let w = 0; w < n; w++) {
          if (w !== i && w !== target && !adj[i].has(w)) {
            candidates.push(w);
          }
        }
        if (candidates.length === 0) continue;
        const replacement = candidates[Math.floor(options.rng() * candidates.length)];
        removeUndirected(i, target);
        addUndirected(i, replacement);
      }
    }

    const edges: Edge[] = [];
    for (let i = 0; i < n; i++) {
      for (const j of adj[i]) {
        if (i < j) {
          edges.push({ from: nodes[i], to: nodes[j] });
        }
      }
    }
    return { edges, params: { k, beta } };
  }

  // Directed Watts-Strogatz variant
  const out = Array.from({ length: n }, () => new Set<number>());
  for (let i = 0; i < n; i++) {
    for (let j = 1; j <= halfK; j++) {
      out[i].add((i + j) % n);
      out[i].add((i - j + n) % n);
    }
  }

  for (let i = 0; i < n; i++) {
    const initialTargets = Array.from(out[i]);
    for (const target of initialTargets) {
      if (options.rng() >= beta) continue;
      const candidates: number[] = [];
      for (let w = 0; w < n; w++) {
        if (w !== i && w !== target && !out[i].has(w)) {
          candidates.push(w);
        }
      }
      if (candidates.length === 0) continue;
      const replacement = candidates[Math.floor(options.rng() * candidates.length)];
      out[i].delete(target);
      out[i].add(replacement);
    }
  }

  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) {
    for (const j of out[i]) {
      edges.push({ from: nodes[i], to: nodes[j] });
    }
  }
  return { edges, params: { k, beta } };
}

function generateErdosRenyi(
  nodes: string[],
  options: { p?: number; m?: number; directed: boolean; rng: () => number }
): { edges: Edge[]; params: Record<string, unknown> } {
  const n = nodes.length;
  const allPairs: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const jStart = options.directed ? 0 : i + 1;
    for (let j = jStart; j < n; j++) {
      if (i !== j) {
        allPairs.push([i, j]);
      }
    }
  }

  if (options.m !== undefined) {
    const m = Math.max(0, Math.min(allPairs.length, Math.floor(options.m)));
    // Fisher-Yates shuffle
    for (let idx = allPairs.length - 1; idx > 0; idx--) {
      const swapIdx = Math.floor(options.rng() * (idx + 1));
      [allPairs[idx], allPairs[swapIdx]] = [allPairs[swapIdx], allPairs[idx]];
    }
    const edges = allPairs.slice(0, m).map(([u, v]) => ({
      from: nodes[u],
      to: nodes[v],
    }));
    return { edges, params: { model: "G(n,m)", m } };
  }

  const p = Math.max(0, Math.min(1, options.p ?? 0.3));
  const edges: Edge[] = [];
  for (const [u, v] of allPairs) {
    if (options.rng() < p) {
      edges.push({ from: nodes[u], to: nodes[v] });
    }
  }
  return { edges, params: { model: "G(n,p)", p } };
}

function generateCustom(args: InitSimulationArgs): {
  edges: Edge[];
  params: Record<string, unknown>;
} {
  const edges: Edge[] = [];
  if (args.adjacency) {
    for (const [fromRaw, targets] of Object.entries(args.adjacency)) {
      const from = validateAgentName(fromRaw);
      for (const toRaw of targets) {
        edges.push({ from, to: validateAgentName(toRaw) });
      }
    }
  }
  if (args.edges) {
    for (const e of args.edges) {
      edges.push({ from: validateAgentName(e.from), to: validateAgentName(e.to) });
    }
  }
  return {
    edges,
    params: { definedEdges: edges.length },
  };
}

export function computeGraphMetrics(
  nodes: string[],
  edges: Edge[],
  directed: boolean
): GraphMetrics {
  const n = nodes.length;
  const outMap = new Map<string, Set<string>>();
  const undirectedMap = new Map<string, Set<string>>();
  for (const node of nodes) {
    outMap.set(node, new Set());
    undirectedMap.set(node, new Set());
  }

  for (const e of edges) {
    outMap.get(e.from)?.add(e.to);
    undirectedMap.get(e.from)?.add(e.to);
    undirectedMap.get(e.to)?.add(e.from);
    if (!directed) {
      outMap.get(e.to)?.add(e.from);
    }
  }

  const maxPossibleEdges = directed ? n * (n - 1) : (n * (n - 1)) / 2;
  const density = maxPossibleEdges > 0 ? round3(edges.length / maxPossibleEdges) : 0;
  const avgDegree = n > 0 ? round3(directed ? edges.length / n : (2 * edges.length) / n) : 0;

  // Average local clustering coefficient (undirected projection)
  let clusteringSum = 0;
  for (const u of nodes) {
    const neighbors = Array.from(undirectedMap.get(u)!);
    const deg = neighbors.length;
    if (deg < 2) continue;
    let links = 0;
    for (let i = 0; i < deg; i++) {
      for (let j = i + 1; j < deg; j++) {
        if (undirectedMap.get(neighbors[i])!.has(neighbors[j])) {
          links++;
        }
      }
    }
    clusteringSum += (2 * links) / (deg * (deg - 1));
  }
  const clusteringCoefficient = n > 0 ? round3(clusteringSum / n) : 0;

  // Weakly connected components
  const visitedComp = new Set<string>();
  let connectedComponents = 0;
  for (const start of nodes) {
    if (visitedComp.has(start)) continue;
    connectedComponents++;
    const queue = [start];
    visitedComp.add(start);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const nb of undirectedMap.get(curr)!) {
        if (!visitedComp.has(nb)) {
          visitedComp.add(nb);
          queue.push(nb);
        }
      }
    }
  }

  // All-pairs shortest path via BFS
  let distSum = 0;
  let reachablePairs = 0;
  let diameter: number | null = null;
  const totalOrderedPairs = n * (n - 1);

  for (const start of nodes) {
    const dist = new Map<string, number>();
    dist.set(start, 0);
    const queue = [start];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const currDist = dist.get(curr)!;
      for (const nb of outMap.get(curr)!) {
        if (!dist.has(nb)) {
          const nextDist = currDist + 1;
          dist.set(nb, nextDist);
          distSum += nextDist;
          reachablePairs++;
          if (diameter === null || nextDist > diameter) {
            diameter = nextDist;
          }
          queue.push(nb);
        }
      }
    }
  }

  const avgShortestPathLength = reachablePairs > 0 ? round3(distSum / reachablePairs) : null;
  const reachablePairRatio =
    totalOrderedPairs > 0 ? round3(reachablePairs / totalOrderedPairs) : 0;

  return {
    nodeCount: n,
    edgeCount: edges.length,
    directed,
    avgDegree,
    density,
    clusteringCoefficient,
    connectedComponents,
    avgShortestPathLength,
    diameter,
    reachablePairRatio,
  };
}

export function buildTopology(args: InitSimulationArgs): BuiltTopology {
  const nodes = resolveNodeNames(args);
  if (nodes.length < 2) {
    throw new ToolError("Simulation requires at least 2 agents.", "Set agent_count >= 2.");
  }

  const directed = args.directed ?? (args.topology === "custom");
  const seed = args.seed?.trim() || randomUUID().slice(0, 8);
  const rng = createRng(seed);

  let generated: { edges: Edge[]; params: Record<string, unknown> };
  if (args.topology === "small_world") {
    generated = generateSmallWorld(nodes, {
      k: args.k,
      beta: args.beta,
      directed,
      rng,
    });
  } else if (args.topology === "erdos_renyi") {
    generated = generateErdosRenyi(nodes, {
      p: args.p,
      m: args.m,
      directed,
      rng,
    });
  } else {
    generated = generateCustom(args);
  }

  const { edges, outgoing, incoming } = finalizeEdges(nodes, generated.edges, directed);
  const metrics = computeGraphMetrics(nodes, edges, directed);

  return {
    nodes,
    edges,
    outgoing,
    incoming,
    directed,
    seed,
    params: generated.params,
    metrics,
  };
}
