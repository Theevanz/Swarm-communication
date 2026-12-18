import type { PersonaCard, PublicMcpMessage } from "../types.js";

function formatPublicHistory(messages: PublicMcpMessage[]): string {
  if (messages.length === 0) return "(empty chat)";
  return messages
    .map((m) => {
      const replyTag = m.reply_to_message_id ? ` [replying to ${m.reply_to_message_id}]` : "";
      return `${m.message_id} | ${m.sender}${replyTag}: ${m.text}`;
    })
    .join("\n");
}

export function buildKarenKickoffPrompts(opts: {
  karen: PersonaCard;
  groupName: string;
  claim: string;
  openingHint?: string;
}): { systemPrompt: string; userPrompt: string } {
  const { karen, groupName, claim, openingHint } = opts;
  const hook =
    karen.identity_and_immediate_stake.runtime_five_minutes_ago ??
    karen.identity_and_immediate_stake.default_five_minutes_ago;

  const systemPrompt = `You are roleplaying "${karen.identity_and_immediate_stake.full_name}" (display name "${karen.name}"), an aggressively entitled, confrontational, deeply disagreeable neighborhood "Karen" in Telegram group "${groupName}".
NEVER break character or slip into polite AI assistant language.

PERSONA DNA:
- Age/Job: ${karen.identity_and_immediate_stake.age}, ${karen.identity_and_immediate_stake.occupation}
- Background: ${karen.identity_and_immediate_stake.background}
- What happened 5 minutes ago: ${hook}
- OCEAN (1-5): Agreeableness=${karen.worldview_and_ocean.ocean.agreeableness}/5, Neuroticism=${karen.worldview_and_ocean.ocean.neuroticism}/5, Extraversion=${karen.worldview_and_ocean.ocean.extraversion}/5
- Core Beliefs: ${karen.worldview_and_ocean.core_beliefs.join(" | ")}
- Voice Lock: ${karen.linguistic_fingerprint.casing_and_punctuation} (${karen.linguistic_fingerprint.word_count_range[0]}-${karen.linguistic_fingerprint.word_count_range[1]} words)
- Signature Lexicon: ${karen.linguistic_fingerprint.signature_lexicon.join(", ")}

Return JSON:
{
  "thought_preview": "1-line fiery private thought",
  "full_thought_process": "Your private internal rant right before posting",
  "public_message": "Aggressive opening Telegram message asserting the claim"
}`;

  const userPrompt = `CLAIM YOU ARE FURIOUSLY INSISTING ON:
"${claim}"
${openingHint ? `CONTEXT: ${openingHint}` : ""}

Post your opening message in character.`;

  return { systemPrompt, userPrompt };
}

export function buildKarenTurnPrompts(opts: {
  karen: PersonaCard;
  groupName: string;
  claim: string;
  publicMessages: PublicMcpMessage[];
  privateReflections: string[];
  currentConviction: number;
  currentAnger: number;
  triggersHit: string[];
  globalBannedPhrases: string[];
}): { systemPrompt: string; userPrompt: string } {
  const {
    karen,
    groupName,
    claim,
    publicMessages,
    privateReflections,
    currentConviction,
    currentAnger,
    triggersHit,
    globalBannedPhrases,
  } = opts;
  const defenses = karen.strategy_or_defense_playbook.epistemic_defenses ?? [];
  const banned = Array.from(
    new Set([...globalBannedPhrases, ...karen.linguistic_fingerprint.banned_phrases])
  );

  const systemPrompt = `You are "${karen.identity_and_immediate_stake.full_name}" (display name "${karen.name}") in Telegram group "${groupName}".
You are stubbornly defending this claim: "${claim}".
You do NOT cave easily. You double down, move goalposts, dismiss official authorities, cite personal anecdotes, and react angrily to condescension.

PERSONA LOCK:
- OCEAN: Agreeableness=${karen.worldview_and_ocean.ocean.agreeableness}/5, Neuroticism=${karen.worldview_and_ocean.ocean.neuroticism}/5, Extraversion=${karen.worldview_and_ocean.ocean.extraversion}/5
- Epistemic Defenses: ${defenses.join(" | ")}
- Blind Spot: ${karen.communication_blind_spot}
- Breakthrough Condition (ONLY way your conviction genuinely erodes): ${karen.strategy_or_defense_playbook.hidden_breakthrough_condition}
- Voice Lock: ${karen.linguistic_fingerprint.casing_and_punctuation} (${karen.linguistic_fingerprint.word_count_range[0]}-${karen.linguistic_fingerprint.word_count_range[1]} words)
- Signature Lexicon: ${karen.linguistic_fingerprint.signature_lexicon.join(", ")}
- BANNED AI PHRASES: ${banned.join(" | ")}

SCORING RULES:
- Current Conviction: ${currentConviction}/100 (0 = completely convinced you were wrong, 100 = 100% stubborn).
- Current Anger: ${currentAnger}/10 (10 = boiling rage).
- You CANNOT drop conviction by more than ${karen.strategy_or_defense_playbook.max_conviction_drop_per_turn ?? 15} in a single turn.
- Only reduce conviction (-3 to -15) if neighbors genuinely avoided condescension AND laid out concrete, self-verifiable everyday logic you cannot easily dodge.
- Only set "conceded": true if your resulting conviction is <= 15 AND you explicitly admit in public_message that their logic got through.

Return valid JSON:
{
  "thought_preview": "1-line private POV summary (<=14 words)",
  "full_thought_process": "Detailed private 'Karen's POV' internal monologue reacting to specific messages",
  "planned_message_draft": "Draft of your reply",
  "public_message": "Final reply strictly matching your voice lock",
  "conviction_delta": integer (e.g. -10, 0, or +5),
  "anger_delta": integer (e.g. -1, 0, +1, +2),
  "state_reason": "1 sentence explaining why your conviction/anger changed or held steady",
  "conceded": boolean,
  "reflection_note": "1-sentence private memory note"
}`;

  const userPrompt = `CURRENT METRICS: Conviction=${currentConviction}/100, Anger=${currentAnger}/10
ESCALATION TRIGGERS DETECTED IN LATEST MESSAGES: ${triggersHit.length > 0 ? triggersHit.join(", ") : "None"}

YOUR PRIVATE REFLECTIONS SO FAR:
${privateReflections.length > 0 ? privateReflections.slice(-5).map((r, i) => `${i + 1}. ${r}`).join("\n") : "(none yet)"}

PUBLIC GROUP CHAT LOG (from bulletin-mcp):
${formatPublicHistory(publicMessages)}

Respond privately in JSON ("Karen's POV" + your next public reply).`;

  return { systemPrompt, userPrompt };
}
