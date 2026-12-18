import type { AgentTraits, BeliefState, PersuasionConfig, Rubric } from "./types.js";

/**
 * Pure, seeded persuasion maths. No I/O, no clocks: same seed + same inputs = same outcome.
 * The LLM supplies a rubric (quality of the pitch). The server turns that into a belief delta
 * using traits, trust, diminishing returns, noise, social proof and a stochastic conversion gate.
 */

export const DEFAULT_PERSUASION: PersuasionConfig = {
  threshold: 65,
  noiseSigma: 4,
  maxPitchesPerEdge: 4,
  backfire: true,
  gateWidth: 3,
  socialProofBonus: 8,
  baseGain: 75,
};

export function resolvePersuasion(partial?: Partial<PersuasionConfig>): PersuasionConfig {
  const merged = { ...DEFAULT_PERSUASION, ...(partial ?? {}) };
  merged.threshold = clamp(merged.threshold, 40, 100);
  merged.noiseSigma = clamp(merged.noiseSigma, 0, 30);
  merged.maxPitchesPerEdge = Math.max(1, Math.min(20, Math.floor(merged.maxPitchesPerEdge)));
  merged.gateWidth = clamp(merged.gateWidth, 0.5, 20);
  merged.socialProofBonus = clamp(merged.socialProofBonus, 0, 30);
  merged.baseGain = clamp(merged.baseGain, 5, 100);
  return merged;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

/** mulberry32 PRNG seeded from an arbitrary string key. */
export function rngFor(key: string): () => number {
  let a = xmur3(key)();
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const VOICES = [
  "straightforward gym-goer who likes clear facts and quick answers",
  "thoughtful nurse who checks whether claims match clinical consensus",
  "chatty college student who loves learning new things and double-checks details",
  "dry-humoured accountant who appreciates solid numbers and clear reasoning",
  "warm retired teacher who asks a gentle question or two before agreeing",
  "curious startup engineer who wants the TL;DR and a sensible explanation",
  "friendly coach who listens when friends share practical evidence",
  "inquisitive journalist who asks one sharp follow-up and respects good sources",
  "easygoing barista who is open-minded when a friend explains something clearly",
  "attentive parent who cares about safety and appreciates reassuring evidence",
  "competitive runner who is curious about anything backed by good data",
  "pragmatic pharmacist who warms up quickly once solid guidelines are mentioned",
];

export function generateTraits(seed: string, agentName: string): AgentTraits {
  const rng = rngFor(`${seed}|traits|${agentName}`);
  return {
    skepticism: round2(0.1 + rng() * 0.45),
    priorBelief: Math.round(15 + rng() * 20),
    baseTrust: round2(0.65 + rng() * 0.3),
    voice: VOICES[Math.floor(rng() * VOICES.length)],
  };
}

export function skepticismLabel(s: number): string {
  if (s < 0.25) return "open-minded";
  if (s < 0.42) return "mildly skeptical";
  return "skeptical";
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeRubric(raw: Partial<Rubric>): Rubric {
  const fix = (n: unknown) => clamp(Math.round(Number(n)) || 3, 1, 5);
  return {
    evidence: fix(raw.evidence),
    addresses_doubts: fix(raw.addresses_doubts),
    plausibility: fix(raw.plausibility),
    tone: fix(raw.tone),
  };
}

/** Rubric (1..5 each) -> quality q in [-1, 1]; tone <= 2 counts as pushy. */
export function rubricQuality(r: Rubric): { q: number; pushy: boolean } {
  const score = 0.35 * r.evidence + 0.3 * r.addresses_doubts + 0.25 * r.plausibility + 0.1 * r.tone;
  return { q: clamp((score - 3) / 2, -1, 1), pushy: r.tone <= 2 };
}

export function stateForBelief(belief: number, convinced: boolean, pitched: boolean): BeliefState {
  if (convinced) return "convinced";
  if (!pitched) return "unaware";
  if (belief < 30) return "skeptical";
  if (belief < 55) return "curious";
  return "leaning";
}

export interface BeliefUpdateInput {
  seed: string;
  turn: number;
  agent: string;
  from: string;
  belief: number;
  skepticism: number;
  trust: number;
  priorPitchesFromSender: number;
  distinctPitchersThisTurn: number;
  rubric: Rubric;
  didResearch: boolean;
  alreadyResearched: boolean;
  cfg: PersuasionConfig;
}

export interface BeliefUpdateResult {
  quality: number;
  pushy: boolean;
  gain: number;
  noise: number;
  socialProof: number;
  researchDelta: number;
  researched: boolean;
  delta: number;
  beliefAfter: number;
  trustAfter: number;
}

export function computeBeliefUpdate(inp: BeliefUpdateInput): BeliefUpdateResult {
  const rng = rngFor(`${inp.seed}|belief|${inp.turn}|${inp.agent}|${inp.from}|${inp.priorPitchesFromSender}`);
  const { q, pushy } = rubricQuality(inp.rubric);
  const diminishing = Math.pow(0.9, inp.priorPitchesFromSender);
  let gain = q * inp.cfg.baseGain * (1 - 0.5 * inp.skepticism) * inp.trust * diminishing;
  let trustAfter = inp.trust;
  if (q < 0 && pushy && inp.cfg.backfire) {
    gain *= 1.5;
    trustAfter = clamp(inp.trust - 0.1, 0.1, 1);
  } else if (q > 0) {
    trustAfter = clamp(inp.trust + 0.05, 0.1, 1);
  } else if (q < 0) {
    trustAfter = clamp(inp.trust - 0.03, 0.1, 1);
  }
  const noise = gaussian(rng) * inp.cfg.noiseSigma;

  const others = Math.max(0, inp.distinctPitchersThisTurn - 1);
  // total social proof per turn is bonus * others, split across the evaluations of that turn
  const socialProof =
    inp.distinctPitchersThisTurn > 0 ? (inp.cfg.socialProofBonus * others) / inp.distinctPitchersThisTurn : 0;

  // One-time "I looked into it myself" swing once the agent is at least curious. Leans toward the truth.
  let researchDelta = 0;
  let researched = false;
  if (inp.didResearch && !inp.alreadyResearched && inp.belief >= 30) {
    researchDelta = 4 + rng() * 14;
    researched = true;
  }

  const delta = gain + noise + socialProof + researchDelta;
  const beliefAfter = clamp(inp.belief + delta, 0, 100);
  return {
    quality: round2(q),
    pushy,
    gain: round2(gain),
    noise: round2(noise),
    socialProof: round2(socialProof),
    researchDelta: round2(researchDelta),
    researched,
    delta: round2(delta),
    beliefAfter: round2(beliefAfter),
    trustAfter: round2(trustAfter),
  };
}

export function conversionProbability(belief: number, cfg: PersuasionConfig): number {
  if (belief < cfg.threshold) return 0;
  return 1 / (1 + Math.exp(-(belief - cfg.threshold) / cfg.gateWidth));
}

export function rollConversion(
  seed: string,
  turn: number,
  agent: string,
  from: string,
  belief: number,
  cfg: PersuasionConfig
): { probability: number; roll: number | null; converted: boolean } {
  const probability = conversionProbability(belief, cfg);
  if (probability === 0) return { probability: 0, roll: null, converted: false };
  const roll = rngFor(`${seed}|gate|${turn}|${agent}|${from}`)();
  return { probability: round2(probability), roll: round2(roll), converted: roll < probability };
}
