export type AgentRole = "karen" | "citizen";
export type AgentStatus = "IDLE" | "READING" | "THINKING" | "TYPING";
export type SpeakDecision = "SPEAK" | "PASS";
export type SimulationStatus = "idle" | "running" | "paused" | "completed";
export type SimulationEndReason = "convinced" | "rage_quit" | "max_messages_reached" | null;

export interface UiChatMessage {
  room_id?: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp: string;
  reply_to_message_id: string | null;
  sender_role: AgentRole | "human";
  avatar_color: string;
  reply_preview: {
    sender: string;
    text: string;
  } | null;
}

export interface KarenTurnSnapshot {
  conviction_score: number;
  conviction_delta: number;
  anger_level: number;
  anger_delta: number;
  state_reason: string;
  triggers_hit: string[];
}

export interface AgentThoughtEntry {
  entry_id: string;
  turn: number;
  agent_id: string;
  agent_name: string;
  role: AgentRole;
  timestamp: string;
  thought_preview: string;
  full_thought_process: string;
  planned_message_draft: string | null;
  decision: SpeakDecision;
  urgency: number;
  reply_to_message_id: string | null;
  pass_reason: string | null;
  reflection_note: string;
  karen_turn_snapshot: KarenTurnSnapshot | null;
}

export interface UiAgentSummary {
  agent_id: string;
  name: string;
  role: AgentRole;
  archetype_label: string;
  tactic_name: string;
  avatar_color: string;
  drawer_title: string;
  status: AgentStatus;
  thought_preview: string;
  thoughts: AgentThoughtEntry[];
}

export interface KarenMetricsState {
  karen_id: string;
  karen_name: string;
  turn: number;
  turns_survived: number;
  total_public_messages: number;
  conviction_score: number;
  conviction_delta: number;
  anger_level: number;
  anger_delta: number;
  consecutive_max_anger_turns: number;
  state_reason: string;
  simulation_status: SimulationStatus;
  end_reason: SimulationEndReason;
}

export interface SessionSnapshot {
  session_id: string;
  room_id?: string | null;
  status: SimulationStatus;
  scenario: {
    preset_id: string;
    group_name: string;
    claim: string;
  };
  config: {
    citizen_count: number;
    karen_archetype_id: string;
    max_messages: number;
    max_conviction_drop_per_turn: number;
    provider: string;
    impulse_model: string;
    chat_model: string;
  };
  agents: UiAgentSummary[];
  messages: UiChatMessage[];
  typing_agents: string[];
  karen_metrics: KarenMetricsState;
  karens_metrics?: KarenMetricsState[];
}

export interface PresetOption {
  id: string;
  label: string;
  group_name: string;
  claim: string;
}

export interface KarenOption {
  id: string;
  name: string;
  archetype_label: string;
}

export interface ServerConfigInfo {
  provider: string;
  impulse_model: string;
  chat_model: string;
  temperature: number;
  presets: PresetOption[];
  karens: KarenOption[];
}

export type TelemetryEvent =
  | { type: "session_snapshot"; payload: SessionSnapshot }
  | { type: "chat_message"; payload: UiChatMessage }
  | {
      type: "agent_status";
      payload: {
        agent_id: string;
        agent_name: string;
        role: AgentRole;
        status: AgentStatus;
        thought_preview: string;
        updated_at: string;
      };
    }
  | { type: "agent_thought"; payload: AgentThoughtEntry }
  | { type: "karen_metrics"; payload: KarenMetricsState };
