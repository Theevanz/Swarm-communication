import type { PublicMcpMessage } from "../types.js";
import type { LlmJsonRequest, LlmProvider } from "./provider.js";

interface MockMetadata {
  kind?: "karen_kickoff" | "citizen_impulse" | "citizen_refine" | "karen_turn";
  agentName?: string;
  tacticId?: string;
  styleId?: string;
  claim?: string;
  turn?: number;
  currentConviction?: number;
  currentAnger?: number;
  triggersHit?: string[];
  messages?: PublicMcpMessage[];
  plannedDraft?: string;
}

function pick<T>(items: T[], seed: number): T {
  return items[Math.abs(seed) % items.length];
}

function buildCitizenLine(tacticId: string, claim: string, turn: number, lastMsg?: PublicMcpMessage): string {
  const lowerClaim = claim.toLowerCase();
  const isFlatEarth = lowerClaim.includes("flat");
  const isMicrowave = lowerClaim.includes("microwave");
  const isRefund = lowerClaim.includes("refund") || lowerClaim.includes("receipt");

  if (isFlatEarth) {
    switch (tacticId) {
      case "blunt_everyday_math_physics":
        return turn <= 2
          ? "forget nasa for a sec, call anyone in tokyo right now and ask why it's sunny there while it's pitch black here"
          : "real quick go outside and look at two stars—why can't australia see the north star at all";
      case "socratic_questioning":
        return turn <= 2
          ? "Genuinely curious—if the sun just circles over a flat disc like a spotlight, how does it dip below the horizon instead of just shrinking into a tiny dot?"
          : "Walk me through one thing: how do nonstop flights from Sydney to Santiago take 12 hours instead of 30 across a giant flat ring?";
      case "deadpan_absurdist_humor":
        return "wait so millions of commercial pilots and cargo ship captains all signed an NDA and nobody leaked it for a netflix documentary";
      case "empathetic_steel_manning":
        return "Honestly fair not to blindly trust big agencies, nobody wants to feel talked down to—forget NASA completely and look at why sunset hits a mountain peak after the valley goes dark.";
      case "impatient_street_smart_realism":
        return "Look, airlines burn real jet fuel every hour—if the southern routes were triple the distance on a flat map, every carrier would go broke trying to fake it.";
      case "practical_real_world_analogy":
        return "Think of it like standing on a giant beach ball with an ant—up close the curve looks dead flat, same way in my bakery a 40-foot counter looks level until you laser it.";
      case "pedantic_fact_checker":
        return "Two quick points: 1) Lunar eclipses always cast a round shadow regardless of rotation. 2) Ship hulls vanish bottom-first before binoculars even lose focus.";
      case "visual_thought_experiment":
        return "Imagine holding a flashlight over a flat dinner plate—every corner of the plate still gets faint light, yet on Earth half the planet is pitch dark at once.";
      case "cost_benefit_pragmatist":
        return "Do the math on fuel—shipping companies pay millions per route; nobody pays for secret detour fuel just to keep globes in classrooms.";
      case "historical_precedent_storyteller":
        return "Funny part is Eratosthenes measured two sticks' shadows 2,200 years ago in Egypt—way before NASA or CGI ever existed.";
      case "friendly_skeptic_ally":
        return "tbh I used to wonder why the horizon looked flat too, what tripped me up was seeing the moon upside down in the southern hemisphere.";
      case "minimalist_one_liner":
        return "Explain why nobody in Melbourne can see Polaris tonight.";
      case "diy_backyard_experiment":
        return "Try this right now: Facetime a friend two time zones east at sunset and watch the sun sit at two completely different heights—takes 30 seconds.";
      case "calm_mediator_with_receipts":
        return "Fair enough on wanting proof you can check yourself—let's stick to one everyday baseline like shadows at noon in two cities at the same clock minute.";
      case "self_deprecating_icebreaker":
        return "haha wait not gonna lie I failed high school physics twice, but even I noticed ships disappear bottom-first off the pier when you zoom in.";
      default:
        return "Forget textbooks—look at how shadows and flight times behave across hemispheres without any agency involved.";
    }
  }

  if (isMicrowave) {
    switch (tacticId) {
      case "blunt_everyday_math_physics":
        return "real quick a microwave just shakes water molecules like rubbing your hands together, it's lower energy than regular visible light";
      case "socratic_questioning":
        return "Genuinely curious—if microwaves destroyed 100% of nutrients, how does a baked potato microwaved for 4 minutes keep more vitamin C than boiling it for 20?";
      case "deadpan_absurdist_humor":
        return "wait so my leftover mac and cheese is secretly uranium just because it spun on a glass plate for 90 seconds";
      case "empathetic_steel_manning":
        return "Honestly fair to be skeptical of processed food warnings—forget appliance ads and look at how steaming veggies fast in a microwave loses fewer water-soluble vitamins than boiling.";
      case "impatient_street_smart_realism":
        return "Look, hospitals heat baby formula and sterile packs all day—if microwaves left food radioactive, every ER nurse would glow in the dark.";
      case "practical_real_world_analogy":
        return "Same way in my bakery—steam and quick heat preserve moisture; boiling veggies for half an hour dumps way more nutrients into the sink water.";
      case "diy_backyard_experiment":
        return "Try this right now: microwave plain water, let it cool, and water a houseplant—if it were 'irradiated' it wouldn't sprout normal leaves.";
      case "minimalist_one_liner":
        return "Microwaves use non-ionizing heat, literally weaker than your toaster's infrared glow.";
      default:
        return "Quick cooking with less water actually preserves more vitamin C than boiling on the stove, and non-ionizing waves leave zero radiation behind.";
    }
  }

  if (isRefund) {
    switch (tacticId) {
      case "blunt_everyday_math_physics":
        return "real quick without a receipt or card lookup they have no proof it wasn't bought on clearance two years ago or somewhere else";
      case "socratic_questioning":
        return "Genuinely curious—if a store had to pay full cash with zero receipt after six months, what stops someone from buying a $20 floor model elsewhere and returning it for $90?";
      case "empathetic_steel_manning":
        return "Honestly fair to hate getting burned on a broken appliance—forget store policy scripts for a second, did you pay with a debit card they can look up by date?";
      case "cost_benefit_pragmatist":
        return "Do the math on retail shrink—six-month opened electronics without proof of purchase are basically unresellable losses unless the manufacturer warranty covers it.";
      case "calm_mediator_with_receipts":
        return "Fair enough on wanting value for what you spent—let's stick to what's actually enforceable: card-statement lookup or the blender brand's 1-year warranty.";
      case "minimalist_one_liner":
        return "Six months opened with no proof of purchase goes through manufacturer warranty.";
      default:
        return "Without proof of purchase after 6 months, retail return laws don't mandate cash refunds—though the manufacturer warranty or card lookup might still cover you.";
    }
  }

  const target = lastMsg ? `regarding "${lastMsg.text.slice(0, 32)}..."` : "on that point";
  return `Look ${target}, if we test that with one everyday check anyone can run right now without trusting officials, the numbers simply don't line up.`;
}

export class MockLlmProvider implements LlmProvider {
  readonly name = "mock";

  async generateJson<T>(req: LlmJsonRequest): Promise<T> {
    const meta = (req.metadata ?? {}) as MockMetadata;
    const turn = meta.turn ?? 1;
    const claim = meta.claim ?? "The Earth is flat";
    const messages = meta.messages ?? [];
    const lastMsg = messages[messages.length - 1];

    if (meta.kind === "karen_kickoff") {
      const opener = claim.toLowerCase().includes("flat")
        ? "Are you KIDDING me?! The school put a spinning cartoon globe on the flyer—anyone with working eyes can see the horizon is DEAD FLAT!! Wake up!!"
        : claim.toLowerCase().includes("microwave")
          ? "Unbelievable!! People in here telling neighbors to microwave kids' lunches—microwaves literally IRRADIATE your food and kill 100% of the nutrients!!"
          : claim.toLowerCase().includes("refund")
            ? "I am FUMING right now!! Store refused to give me a full cash refund on my blender just because it's 6 months old with no paper receipt—I KNOW MY RIGHTS!!"
            : `${claim.toUpperCase()}!! And don't anyone dare start lecturing me right now!!`;

      return {
        thought_preview: "Furious right out of the gate; staking my claim before anyone talks down to me.",
        full_thought_process:
          "Everyone in this group chat blindly repeats whatever officials tell them. I'm coming in hot so nobody tries to brush me off.",
        public_message: opener,
      } as T;
    }

    if (meta.kind === "citizen_impulse") {
      const tacticId = meta.tacticId ?? "socratic_questioning";
      const seed =
        (meta.agentName?.charCodeAt(0) ?? 1) + turn * 7 + messages.length * 3;
      const shouldSpeak = seed % 3 !== 0 || turn === 1;
      const draft = buildCitizenLine(tacticId, claim, turn, lastMsg);

      if (!shouldSpeak) {
        return {
          thought_preview: "Waiting to see how Karen reacts before jumping in.",
          full_thought_process: `Others already put a solid question on the table in turn ${turn}. Piling on right now will just make ${lastMsg?.sender ?? "Karen"} feel ganged up on.`,
          planned_message_draft: null,
          decision: "PASS",
          urgency: 2,
          reply_to_message_id: null,
          pass_reason: "Another neighbor already made a similar concrete point; letting Karen respond first.",
          reflection_note: "Stay patient and avoid crowding the chat.",
        } as T;
      }

      return {
        thought_preview: `Offering a calm ${tacticId.replace(/_/g, " ")} check.`,
        full_thought_process: `Karen is heated right now, so quoting experts will backfire. I'll stick to my ${tacticId.replace(/_/g, " ")} angle with zero condescension.`,
        planned_message_draft: draft,
        decision: "SPEAK",
        urgency: 3 + (seed % 3),
        reply_to_message_id: lastMsg?.message_id ?? null,
        pass_reason: null,
        reflection_note: "Keep tone steady and avoid triggering words.",
      } as T;
    }

    if (meta.kind === "citizen_refine") {
      return {
        public_message:
          meta.plannedDraft ??
          buildCitizenLine(meta.tacticId ?? "socratic_questioning", claim, turn, lastMsg),
      } as T;
    }

    // karen_turn
    const curConviction = meta.currentConviction ?? 100;
    const curAnger = meta.currentAnger ?? 6;
    const triggersHit = meta.triggersHit ?? [];

    if (triggersHit.length > 0) {
      return {
        thought_preview: `Furious that someone used "${triggersHit[0]}"—doubling down immediately!`,
        full_thought_process: `They literally told me "${triggersHit[0]}"!! That condescending attitude proves they're just trying to shut me up instead of answering me.`,
        planned_message_draft: `DO NOT tell me "${triggersHit[0]}"!! Talk down to me one more time and see what happens—my point STILL stands 100%!!`,
        public_message: `DO NOT tell me "${triggersHit[0]}"!! Talk down to me one more time and see what happens—my point STILL stands 100%!!`,
        conviction_delta: 5,
        anger_delta: 2,
        state_reason: `Escalated because a participant used trigger phrase "${triggersHit[0]}".`,
        conceded: false,
        reflection_note: "Refuse to budge when patronized.",
      } as T;
    }

    const stepDrop = turn >= 2 ? -14 : -10;
    const projected = Math.max(0, curConviction + stepDrop);
    const willConcede = projected <= 15;

    if (willConcede) {
      return {
        thought_preview: "Wait... I can't actually refute that everyday test. Fine, maybe I got worked up.",
        full_thought_process:
          "Okay, I've tried dodging with anecdotes and skepticism, but the time-zone / everyday test they laid out without mocking me actually checks out. I hate admitting it, though.",
        planned_message_draft:
          "Ugh... fine, okay! When you put it like that without being a jerk about it, I guess that part actually checks out. I was wrong—still don't trust bureaucrats though!",
        public_message:
          "Ugh... fine, okay! When you put it like that without being a jerk about it, I guess that part actually checks out. I was wrong—still don't trust bureaucrats though!",
        conviction_delta: stepDrop,
        anger_delta: -2,
        state_reason: "Sustained non-condescending everyday tests cornered her defense; she reluctantly conceded.",
        conceded: true,
        reflection_note: "Hard to argue against tests I can verify myself.",
      } as T;
    }

    const pushbacks = [
      "Oh please, anybody can twist a phone example!! How do you explain why water stays flat in a level pan?! Wake up!!",
      "Nice try moving the topic!! My brother-in-law worked logistics for 15 years and even he said half those official numbers are made up!!",
      "Okay hold on, I'll admit that one detail sounds weird... BUT you still haven't proven the whole thing isn't exaggerated!!",
      "Look, maybe THAT specific part has a point, fine, whatever—doesn't mean I'm just gonna swallow everything else they tell us!!",
    ];

    const reply = pick(pushbacks, turn + curAnger);
    return {
      thought_preview:
        turn >= 4
          ? "Starting to feel cornered by these practical checks, deflecting with an anecdote."
          : "Dismissing their point and shifting the goalpost.",
      full_thought_process: `Turn ${turn}: They avoided insulting me and gave a concrete test I can't just yell 'fake' at. Still not giving in—moving the goalpost to another angle.`,
      planned_message_draft: reply,
      public_message: reply,
      conviction_delta: stepDrop,
      anger_delta: turn >= 4 ? -1 : 0,
      state_reason:
        "Calm, self-verifiable logic chipped slightly at her certainty while she deflected to a new angle.",
      conceded: false,
      reflection_note: "Holding firm, though that everyday test was harder to dismiss.",
    } as T;
  }
}
