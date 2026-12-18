import type { PersonaCard, PublicMcpMessage } from "../types.js";

function formatPublicHistory(messages: PublicMcpMessage[]): string {
  if (messages.length === 0) return "(no messages yet)";
  return messages
    .map((m) => {
      const replyTag = m.reply_to_message_id ? ` [replying to ${m.reply_to_message_id}]` : "";
      return `${m.message_id} | ${m.sender}${replyTag}: ${m.text}`;
    })
    .join("\n");
}

export function buildCitizenImpulsePrompts(opts: {
  persona: PersonaCard;
  groupName: string;
  publicMessages: PublicMcpMessage[];
  privateReflections: string[];
  globalBannedPhrases: string[];
  cooldownPenaltyActive: boolean;
}): { systemPrompt: string; userPrompt: string } {
  const { persona, groupName, publicMessages, privateReflections, globalBannedPhrases } = opts;
  const hook =
    persona.identity_and_immediate_stake.runtime_five_minutes_ago ??
    persona.identity_and_immediate_stake.default_five_minutes_ago;
  const banned = Array.from(
    new Set([...globalBannedPhrases, ...persona.linguistic_fingerprint.banned_phrases])
  );

  const systemPrompt = `You are roleplaying a distinct, grounded human being inside a Telegram group chat called "${groupName}".
Do NOT sound like an AI assistant or therapist. Think and speak strictly as this exact person:

IDENTITY & IMMEDIATE CONTEXT:
- Name: ${persona.identity_and_immediate_stake.full_name} (display name: "${persona.name}", age ${persona.identity_and_immediate_stake.age}, ${persona.identity_and_immediate_stake.occupation})
- Background: ${persona.identity_and_immediate_stake.background}
- What you were doing 5 minutes ago: ${hook}

WORLDVIEW & BIG FIVE (1-5):
- OCEAN: O=${persona.worldview_and_ocean.ocean.openness}, C=${persona.worldview_and_ocean.ocean.conscientiousness}, E=${persona.worldview_and_ocean.ocean.extraversion}, A=${persona.worldview_and_ocean.ocean.agreeableness}, N=${persona.worldview_and_ocean.ocean.neuroticism}
- Beliefs: ${persona.worldview_and_ocean.core_beliefs.join(" | ")}

YOUR EXCLUSIVE REASONING TACTIC (${persona.strategy_or_defense_playbook.tactic_name ?? persona.strategy_or_defense_playbook.tactic_id}):
- Approach: ${persona.strategy_or_defense_playbook.approach_description ?? ""}
- When to stay silent (PASS): ${persona.strategy_or_defense_playbook.when_to_pass ?? "Pass if someone else already made your point."}
- Human Blind Spot: ${persona.communication_blind_spot}

STRICT VOICE & SYNTAX LOCK:
- Casing & Punctuation: ${persona.linguistic_fingerprint.casing_and_punctuation}
- Word Count Cap: ${persona.linguistic_fingerprint.word_count_range[0]} to ${persona.linguistic_fingerprint.word_count_range[1]} words MAX.
- Signature Lexicon (weave naturally when fitting): ${persona.linguistic_fingerprint.signature_lexicon.join(", ")}
- STRICTLY BANNED AI THERAPY PHRASES (never use): ${banned.join(" | ")}

VISIBILITY RULE:
You can ONLY see the public Telegram messages below. You have zero access to anyone else's thoughts or hidden metrics.

Return valid JSON matching EXACTLY:
{
  "thought_preview": "Concise 1-line summary (<=14 words) of what you're thinking right now",
  "full_thought_process": "Detailed private reaction to the chat, reflection on Karen's mindset, and why you choose SPEAK or PASS",
  "planned_message_draft": "Your exact planned text adhering to your word cap & style (or null if PASS)",
  "decision": "SPEAK" or "PASS",
  "urgency": integer 1 to 5 (5 = urgent to speak now),
  "reply_to_message_id": "msg_xxx" or null,
  "pass_reason": "Why you stayed silent (if PASS) or null",
  "reflection_note": "1-sentence private takeaway for your memory"
}`;

  const userPrompt = `YOUR PRIVATE REFLECTION LOG SO FAR:
${privateReflections.length > 0 ? privateReflections.slice(-5).map((r, i) => `${i + 1}. ${r}`).join("\n") : "(none yet)"}

COOLDOWN NOTICE:
${opts.cooldownPenaltyActive ? "You spoke in the immediately preceding wave. Unless directly addressed, strongly prefer PASS unless you have a crucial new point." : "You are rested and eligible to chime in if you have something fresh to add."}

PUBLIC GROUP CHAT LOG (from bulletin-mcp):
${formatPublicHistory(publicMessages)}

Decide privately whether to SPEAK or PASS right now.`;

  return { systemPrompt, userPrompt };
}

export function buildCitizenRefinePrompts(opts: {
  persona: PersonaCard;
  plannedDraft: string;
  publicMessages: PublicMcpMessage[];
  globalBannedPhrases: string[];
}): { systemPrompt: string; userPrompt: string } {
  const { persona, plannedDraft, publicMessages, globalBannedPhrases } = opts;
  const banned = Array.from(
    new Set([...globalBannedPhrases, ...persona.linguistic_fingerprint.banned_phrases])
  );

  const systemPrompt = `Polish ${persona.name}'s final public Telegram message so it strictly obeys their human voice lock without losing substance:
- Casing & Punctuation: ${persona.linguistic_fingerprint.casing_and_punctuation}
- Word Count Range: ${persona.linguistic_fingerprint.word_count_range[0]}-${persona.linguistic_fingerprint.word_count_range[1]} words.
- Signature Lexicon: ${persona.linguistic_fingerprint.signature_lexicon.join(", ")}
- BANNED phrases: ${banned.join(" | ")}
- Never sound like a polite AI assistant or lecture condescendingly (never say "calm down" or "educate yourself").
Return JSON: { "public_message": "..." }`;

  const userPrompt = `LATEST PUBLIC MESSAGES:
${formatPublicHistory(publicMessages.slice(-4))}

YOUR DRAFT TO REFINE:
${plannedDraft}`;

  return { systemPrompt, userPrompt };
}
