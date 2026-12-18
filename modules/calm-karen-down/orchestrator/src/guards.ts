import type { PersonaCard, PublicMcpMessage } from "./types.js";

/**
 * Strips banned AI therapy-speak phrases if an LLM slips into RLHF politeness bias.
 */
export function sanitizeAiTherapyPhrases(
  text: string,
  extraBanned: string[],
  globalBanned: string[]
): string {
  let cleaned = text.trim();
  const allBanned = [...globalBanned, ...extraBanned];

  for (const phrase of allBanned) {
    if (!phrase) continue;
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`${escaped}[,!.;:\\s]*`, "gi");
    cleaned = cleaned.replace(regex, "");
  }

  cleaned = cleaned.replace(/\s{2,}/g, " ").replace(/^[,.\s]+/, "").trim();
  if (!cleaned) {
    return text.trim();
  }
  return cleaned;
}

/**
 * Scans recent public messages (from non-Karen senders) for Karen's escalation triggers.
 */
export function detectEscalationTriggers(
  karen: PersonaCard,
  recentMessages: PublicMcpMessage[]
): string[] {
  const triggers = karen.strategy_or_defense_playbook.escalation_triggers ?? [];
  const hits = new Set<string>();

  for (const msg of recentMessages) {
    if (msg.sender === karen.name) continue;
    const lower = msg.text.toLowerCase();
    for (const trigger of triggers) {
      if (lower.includes(trigger.toLowerCase())) {
        hits.add(trigger);
      }
    }
  }
  return Array.from(hits);
}

/**
 * Enforces anti-early-folding and escalation trigger rules on Karen's score deltas.
 */
export function clampKarenScoreDeltas(opts: {
  karen: PersonaCard;
  currentConviction: number;
  currentAnger: number;
  proposedConvictionDelta: number;
  proposedAngerDelta: number;
  triggersHit: string[];
  maxDropPerTurn: number;
}): {
  nextConviction: number;
  convictionDelta: number;
  nextAnger: number;
  angerDelta: number;
} {
  const { karen, currentConviction, currentAnger, triggersHit, maxDropPerTurn } = opts;
  let convictionDelta = Math.round(opts.proposedConvictionDelta);
  let angerDelta = Math.round(opts.proposedAngerDelta);

  if (triggersHit.length > 0) {
    const angerBoost = karen.strategy_or_defense_playbook.escalation_rules?.anger_delta_on_trigger ?? 2;
    const convictionBoost =
      karen.strategy_or_defense_playbook.escalation_rules?.conviction_delta_on_trigger ?? 5;
    angerDelta = Math.max(angerDelta, angerBoost);
    convictionDelta = Math.max(convictionDelta, convictionBoost);
  } else {
    // Anti-early-folding rule: Karen cannot drop more than maxDropPerTurn in one turn
    const maxDrop = -Math.abs(
      karen.strategy_or_defense_playbook.max_conviction_drop_per_turn ?? maxDropPerTurn
    );
    if (convictionDelta < maxDrop) {
      convictionDelta = maxDrop;
    }
    if (convictionDelta > 10) {
      convictionDelta = 10;
    }
  }

  const nextConviction = Math.max(0, Math.min(100, currentConviction + convictionDelta));
  const actualConvictionDelta = nextConviction - currentConviction;

  const nextAnger = Math.max(1, Math.min(10, currentAnger + angerDelta));
  const actualAngerDelta = nextAnger - currentAnger;

  return {
    nextConviction,
    convictionDelta: actualConvictionDelta,
    nextAnger,
    angerDelta: actualAngerDelta,
  };
}
