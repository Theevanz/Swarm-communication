import fs from "node:fs";
import type { PersonaBank, PersonaCard } from "./types.js";

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function cloneWithHook(card: PersonaCard, hook: string): PersonaCard {
  return {
    ...card,
    identity_and_immediate_stake: {
      ...card.identity_and_immediate_stake,
      runtime_five_minutes_ago: hook,
    },
    worldview_and_ocean: {
      ocean: { ...card.worldview_and_ocean.ocean },
      core_beliefs: [...card.worldview_and_ocean.core_beliefs],
    },
    strategy_or_defense_playbook: {
      ...card.strategy_or_defense_playbook,
      epistemic_defenses: card.strategy_or_defense_playbook.epistemic_defenses
        ? [...card.strategy_or_defense_playbook.epistemic_defenses]
        : undefined,
      escalation_triggers: card.strategy_or_defense_playbook.escalation_triggers
        ? [...card.strategy_or_defense_playbook.escalation_triggers]
        : undefined,
    },
    linguistic_fingerprint: {
      ...card.linguistic_fingerprint,
      word_count_range: [...card.linguistic_fingerprint.word_count_range] as [number, number],
      signature_lexicon: [...card.linguistic_fingerprint.signature_lexicon],
      banned_phrases: [...card.linguistic_fingerprint.banned_phrases],
    },
    private_thought_and_plan_template: {
      ...card.private_thought_and_plan_template,
      reflection_prompts: [...card.private_thought_and_plan_template.reflection_prompts],
    },
  };
}

export function loadPersonaBank(filePath: string): PersonaBank {
  const raw = fs.readFileSync(filePath, "utf-8");
  const bank = JSON.parse(raw) as PersonaBank;
  if (!Array.isArray(bank.karens) || bank.karens.length === 0) {
    throw new Error("persona_bank.json must define at least 1 karen archetype.");
  }
  if (!Array.isArray(bank.citizens) || bank.citizens.length === 0) {
    throw new Error("persona_bank.json must define citizen archetypes.");
  }
  return bank;
}

export interface SampledSessionPersonas {
  karens: PersonaCard[];
  citizens: PersonaCard[];
}

export function sampleSessionPersonas(
  bank: PersonaBank,
  opts: {
    citizenCount: number;
    karenCount?: number;
    karenArchetypeId?: string;
  }
): SampledSessionPersonas {
  const karenCount = Math.max(1, Math.min(bank.karens.length, opts.karenCount ?? 1));
  const hooks = shuffle(
    bank.situational_hooks.length > 0
      ? bank.situational_hooks
      : ["checking Telegram between chores"]
  );
  let hookIdx = 0;
  const nextHook = () => {
    const h = hooks[hookIdx % hooks.length];
    hookIdx += 1;
    return h;
  };

  // Sample Karens
  const chosenKarens: PersonaCard[] = [];
  if (opts.karenArchetypeId && opts.karenArchetypeId !== "random") {
    const explicit = bank.karens.find((k) => k.id === opts.karenArchetypeId);
    if (explicit) {
      chosenKarens.push(cloneWithHook(explicit, nextHook()));
    }
  }
  for (const candidate of shuffle(bank.karens)) {
    if (chosenKarens.length >= karenCount) break;
    if (!chosenKarens.some((k) => k.id === candidate.id)) {
      chosenKarens.push(cloneWithHook(candidate, nextHook()));
    }
  }

  // Sample Citizens with strict anti-collision on tactic_id AND linguistic style_id
  const targetCitizens = Math.max(2, Math.min(bank.citizens.length, opts.citizenCount));
  const usedTactics = new Set<string>();
  const usedStyles = new Set<string>();
  const chosenCitizens: PersonaCard[] = [];

  for (const candidate of shuffle(bank.citizens)) {
    if (chosenCitizens.length >= targetCitizens) break;
    const tacticId = candidate.strategy_or_defense_playbook.tactic_id;
    const styleId = candidate.linguistic_fingerprint.style_id;
    if (usedTactics.has(tacticId) || usedStyles.has(styleId)) {
      continue;
    }
    usedTactics.add(tacticId);
    usedStyles.add(styleId);
    chosenCitizens.push(cloneWithHook(candidate, nextHook()));
  }

  if (chosenCitizens.length < targetCitizens) {
    throw new Error(
      `Could only sample ${chosenCitizens.length} non-colliding citizens out of requested ${targetCitizens}.`
    );
  }

  return {
    karens: chosenKarens,
    citizens: chosenCitizens,
  };
}
