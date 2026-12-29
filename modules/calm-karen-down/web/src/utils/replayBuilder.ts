import type {
  AgentStatus,
  AgentThoughtEntry,
  KarenMetricsState,
  SessionSnapshot,
  UiChatMessage,
} from "../types/simulation";

export interface ReplayLogRecord {
  seq: number;
  timestamp: string;
  room_id: string;
  group_id: string | null;
  module: string;
  source: string;
  category: string;
  event: string;
  agent: string | null;
  summary: string;
  data: Record<string, unknown>;
}

export interface ReplayBulletinMessage {
  room_id: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp: string;
  reply_to_message_id: string | null;
}

export interface ReplayBundlePayload {
  run_key: string;
  module: string;
  has_snapshot: boolean;
  snapshot: SessionSnapshot | null;
  events: ReplayLogRecord[];
  messages: ReplayBulletinMessage[];
  pre_patch_only?: boolean;
}

export interface KarenReplayFrame {
  index: number;
  label: string;
  timestamp: string;
  kind: "start" | "status" | "thought" | "message" | "metrics" | "end";
  snapshot: SessionSnapshot;
  visibleMessageIds: string[];
}

function cloneSnapshot(s: SessionSnapshot): SessionSnapshot {
  return JSON.parse(JSON.stringify(s)) as SessionSnapshot;
}

function resetSnapshotToStart(base: SessionSnapshot): SessionSnapshot {
  const s = cloneSnapshot(base);
  s.messages = [];
  s.typing_agents = [];
  s.status = "running";
  s.agents = s.agents.map((a) => ({
    ...a,
    status: "IDLE",
    thought_preview:
      a.role === "karen"
        ? "Waiting to open the group chat..."
        : "Quietly glancing at notifications...",
    thoughts: [],
  }));
  if (s.karen_metrics) {
    s.karen_metrics = {
      ...s.karen_metrics,
      turn: 0,
      turns_survived: 0,
      total_public_messages: 0,
      conviction_delta: 0,
      anger_delta: 0,
      consecutive_max_anger_turns: 0,
      end_reason: null,
      simulation_status: "running",
    };
  }
  if (Array.isArray(s.karens_metrics)) {
    s.karens_metrics = s.karens_metrics.map((km) => ({
      ...km,
      turn: 0,
      turns_survived: 0,
      total_public_messages: 0,
      conviction_delta: 0,
      anger_delta: 0,
      consecutive_max_anger_turns: 0,
      end_reason: null,
      simulation_status: "running",
    }));
  }
  return s;
}

function toUiMessage(
  raw: ReplayBulletinMessage,
  snapshot: SessionSnapshot
): UiChatMessage {
  const senderAgent = snapshot.agents.find(
    (a) => a.name.toLowerCase() === raw.sender.toLowerCase()
  );
  const replyTarget = raw.reply_to_message_id
    ? snapshot.messages.find((m) => m.message_id === raw.reply_to_message_id)
    : undefined;
  return {
    room_id: raw.room_id,
    message_id: raw.message_id,
    sender: raw.sender,
    text: raw.text,
    timestamp: raw.timestamp,
    reply_to_message_id: raw.reply_to_message_id ?? null,
    sender_role: senderAgent ? senderAgent.role : "human",
    avatar_color: senderAgent ? senderAgent.avatar_color : "#3B82F6",
    reply_preview: replyTarget
      ? { sender: replyTarget.sender, text: replyTarget.text }
      : null,
  };
}

function applyMetricsToSnapshot(
  snap: SessionSnapshot,
  payload: Partial<KarenMetricsState>
): void {
  if (payload.simulation_status) {
    snap.status = payload.simulation_status;
  }
  const match = (km: KarenMetricsState) =>
    (payload.karen_id && km.karen_id === payload.karen_id) ||
    (payload.karen_name &&
      km.karen_name.toLowerCase() === payload.karen_name.toLowerCase());

  if (Array.isArray(snap.karens_metrics) && snap.karens_metrics.length > 0) {
    snap.karens_metrics = snap.karens_metrics.map((km) =>
      match(km)
        ? { ...km, ...payload }
        : {
            ...km,
            turn: payload.turn ?? km.turn,
            turns_survived: payload.turns_survived ?? km.turns_survived,
            total_public_messages:
              payload.total_public_messages ?? km.total_public_messages,
            simulation_status: payload.simulation_status ?? km.simulation_status,
          }
    );
  }
  if (snap.karen_metrics) {
    if (match(snap.karen_metrics) || !payload.karen_name) {
      snap.karen_metrics = { ...snap.karen_metrics, ...payload };
    } else {
      snap.karen_metrics = {
        ...snap.karen_metrics,
        turn: payload.turn ?? snap.karen_metrics.turn,
        turns_survived: payload.turns_survived ?? snap.karen_metrics.turns_survived,
        total_public_messages:
          payload.total_public_messages ?? snap.karen_metrics.total_public_messages,
        simulation_status:
          payload.simulation_status ?? snap.karen_metrics.simulation_status,
      };
    }
  }
}

export function buildKarenReplayFrames(bundle: ReplayBundlePayload): KarenReplayFrame[] {
  const events = Array.isArray(bundle.events) ? bundle.events : [];
  const finalSnapshot =
    bundle.snapshot && Array.isArray(bundle.snapshot.agents) && bundle.snapshot.agents.length > 0
      ? bundle.snapshot
      : null;

  // Find earliest karen_session_snapshot event to anchor initial roster & metrics
  const firstSnapEv = events.find(
    (e) =>
      e.event === "karen_session_snapshot" &&
      e.data &&
      Array.isArray((e.data as { agents?: unknown }).agents) &&
      ((e.data as { agents: unknown[] }).agents.length > 0)
  );

  const baseAnchor = firstSnapEv
    ? (firstSnapEv.data as unknown as SessionSnapshot)
    : finalSnapshot;

  if (!baseAnchor) {
    return [];
  }

  let current = resetSnapshotToStart(baseAnchor);
  const frames: KarenReplayFrame[] = [];
  const visibleIds: string[] = [];
  const seenMsgIds = new Set<string>();
  const seenThoughtIds = new Set<string>();

  const pushFrame = (
    label: string,
    timestamp: string,
    kind: KarenReplayFrame["kind"]
  ) => {
    frames.push({
      index: frames.length,
      label,
      timestamp,
      kind,
      snapshot: cloneSnapshot(current),
      visibleMessageIds: [...visibleIds],
    });
  };

  pushFrame("Session started", firstSnapEv?.timestamp || events[0]?.timestamp || "", "start");

  const hasKarenEvents = events.some(
    (e) =>
      e.event === "private_thought" ||
      e.event === "agent_status" ||
      e.event === "karen_metrics"
  );

  if (hasKarenEvents) {
    for (const ev of events) {
      if (ev.event === "agent_status") {
        const p = ev.data as {
          agent_id?: string;
          agent_name?: string;
          status?: AgentStatus;
          thought_preview?: string;
        };
        if (!p?.status) continue;
        const idx = current.agents.findIndex(
          (a) =>
            (p.agent_id && a.agent_id === p.agent_id) ||
            (p.agent_name && a.name.toLowerCase() === p.agent_name.toLowerCase())
        );
        if (idx < 0) continue;
        const prev = current.agents[idx];
        const nextPreview = p.thought_preview || prev.thought_preview;
        if (prev.status === p.status && prev.thought_preview === nextPreview) continue;
        current.agents[idx] = {
          ...prev,
          status: p.status,
          thought_preview: nextPreview,
        };
        current.typing_agents = current.agents
          .filter((a) => a.status === "TYPING")
          .map((a) => a.name);
        pushFrame(
          `${current.agents[idx].name} → ${p.status}`,
          ev.timestamp,
          "status"
        );
        continue;
      }

      if (ev.event === "private_thought") {
        const p = ev.data as unknown as Partial<AgentThoughtEntry> & {
          agent_name?: string;
          agent_id?: string;
        };
        const targetName = p.agent_name || ev.agent || "";
        const agentIdx = current.agents.findIndex(
          (a) =>
            (p.agent_id && a.agent_id === p.agent_id) ||
            (targetName && a.name.toLowerCase() === targetName.toLowerCase())
        );
        if (agentIdx < 0) continue;
        const agent = current.agents[agentIdx];
        const entryId = p.entry_id || `replay_th_${ev.seq}`;
        if (seenThoughtIds.has(entryId)) continue;
        seenThoughtIds.add(entryId);

        const thought: AgentThoughtEntry = {
          entry_id: entryId,
          turn: typeof p.turn === "number" ? p.turn : agent.thoughts.length + 1,
          agent_id: agent.agent_id,
          agent_name: agent.name,
          role: agent.role,
          timestamp: p.timestamp || ev.timestamp,
          thought_preview: p.thought_preview || ev.summary || "Thinking...",
          full_thought_process: p.full_thought_process || p.thought_preview || ev.summary || "",
          planned_message_draft: p.planned_message_draft ?? null,
          decision: p.decision === "SPEAK" ? "SPEAK" : "PASS",
          urgency: typeof p.urgency === "number" ? p.urgency : 1,
          reply_to_message_id: p.reply_to_message_id ?? null,
          pass_reason: p.pass_reason ?? null,
          reflection_note: p.reflection_note ?? "",
          karen_turn_snapshot: p.karen_turn_snapshot ?? null,
        };

        current.agents[agentIdx] = {
          ...agent,
          thought_preview: thought.thought_preview,
          thoughts: [...agent.thoughts, thought],
        };
        pushFrame(
          `${agent.name} thought (${thought.decision})`,
          ev.timestamp,
          "thought"
        );
        continue;
      }

      if (ev.source === "bulletin" && ev.event === "POST") {
        const out = (ev.data?.output ?? ev.data?.message ?? null) as ReplayBulletinMessage | null;
        if (!out || !out.message_id || seenMsgIds.has(out.message_id)) continue;
        seenMsgIds.add(out.message_id);
        const uiMsg = toUiMessage(out, current);
        current.messages.push(uiMsg);
        visibleIds.push(out.message_id);
        if (current.karen_metrics) {
          current.karen_metrics.total_public_messages = current.messages.length;
        }
        if (Array.isArray(current.karens_metrics)) {
          current.karens_metrics = current.karens_metrics.map((km) => ({
            ...km,
            total_public_messages: current.messages.length,
          }));
        }
        pushFrame(
          `${uiMsg.sender} posted`,
          out.timestamp || ev.timestamp,
          "message"
        );
        continue;
      }

      if (ev.event === "karen_metrics") {
        const p = ev.data as unknown as Partial<KarenMetricsState>;
        applyMetricsToSnapshot(current, p);
        const conv =
          typeof p.conviction_score === "number" ? `${Math.round(p.conviction_score)}%` : "";
        const ang = typeof p.anger_level === "number" ? `${Math.round(p.anger_level)}/10` : "";
        pushFrame(
          `${p.karen_name || "Karen"} metrics ${conv}${ang ? ` · anger ${ang}` : ""}`.trim(),
          ev.timestamp,
          "metrics"
        );
      }
    }
  } else if (finalSnapshot) {
    // Fallback: synthesize chronological frames from snapshot messages + thoughts
    type SynthItem =
      | { kind: "message"; ts: string; msg: UiChatMessage }
      | { kind: "thought"; ts: string; agentIdx: number; thought: AgentThoughtEntry };
    const items: SynthItem[] = [];
    for (const msg of finalSnapshot.messages || []) {
      items.push({ kind: "message", ts: msg.timestamp || "", msg });
    }
    finalSnapshot.agents.forEach((agent, idx) => {
      for (const th of agent.thoughts || []) {
        items.push({ kind: "thought", ts: th.timestamp || "", agentIdx: idx, thought: th });
      }
    });
    items.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

    for (const item of items) {
      if (item.kind === "message") {
        if (seenMsgIds.has(item.msg.message_id)) continue;
        seenMsgIds.add(item.msg.message_id);
        current.messages.push(item.msg);
        visibleIds.push(item.msg.message_id);
        pushFrame(`${item.msg.sender} posted`, item.ts, "message");
      } else {
        const agent = current.agents[item.agentIdx];
        if (!agent) continue;
        current.agents[item.agentIdx] = {
          ...agent,
          thought_preview: item.thought.thought_preview,
          thoughts: [...agent.thoughts, item.thought],
        };
        if (item.thought.karen_turn_snapshot && agent.role === "karen") {
          applyMetricsToSnapshot(current, {
            karen_id: agent.agent_id,
            karen_name: agent.name,
            conviction_score: item.thought.karen_turn_snapshot.conviction_score,
            conviction_delta: item.thought.karen_turn_snapshot.conviction_delta,
            anger_level: item.thought.karen_turn_snapshot.anger_level,
            anger_delta: item.thought.karen_turn_snapshot.anger_delta,
            state_reason: item.thought.karen_turn_snapshot.state_reason,
          });
        }
        pushFrame(
          `${agent.name} thought (${item.thought.decision})`,
          item.ts,
          "thought"
        );
      }
    }
  }

  // Ensure the final frame reflects the complete snapshot (final metrics, end_reason, all thoughts/messages)
  if (finalSnapshot) {
    current = cloneSnapshot(finalSnapshot);
    for (const m of current.messages || []) {
      if (m.message_id && !seenMsgIds.has(m.message_id)) {
        seenMsgIds.add(m.message_id);
        visibleIds.push(m.message_id);
      }
    }
    pushFrame(
      current.karen_metrics?.end_reason
        ? `Session ended (${current.karen_metrics.end_reason.replace("_", " ")})`
        : "Final state",
      events[events.length - 1]?.timestamp || "",
      "end"
    );
  }

  return frames;
}
