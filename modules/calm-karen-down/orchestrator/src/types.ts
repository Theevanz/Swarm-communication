export type AgentRole = "karen" | "citizen";
export type AgentStatus = "IDLE" | "READING" | "THINKING" | "TYPING";
export type SpeakDecision = "SPEAK" | "PASS";
export type SimulationStatus = "idle" | "running" | "paused" | "completed";
export type SimulationEndReason = "convinced" | "rage_quit" | "max_messages_reached" | null;

export interface OceanScores {
  openness: number;
  conscientiousness: number;
  extraversion: number;
  agreeableness: number;
  neuroticism: number;
}

export interface PersonaCard {
  id: string;
  role: AgentRole;
  name: string;
  archetype_label: string;
  avatar_color: string;
  identity_and_immediate_stake: {
    full_name: string;
    age: number;
    occupation: string;
    background: string;
    default_five_minutes_ago: string;
    runtime_five_minutes_ago?: string;
  };
  worldview_and_ocean: {
    ocean: OceanScores;
    core_beliefs: string[];
  };
  strategy_or_defense_playbook: {
    tactic_id: string;
    tactic_name?: string;
    approach_description?: string;
    when_to_pass?: string;
    epistemic_defenses?: string[];
    escalation_triggers?: string[];
    escalation_rules?: {
      anger_delta_on_trigger: number;
      conviction_delta_on_trigger: number;
    };
    hidden_breakthrough_condition?: string;
    initial_conviction?: number;
    initial_anger?: number;
    max_conviction_drop_per_turn?: number;
  };
  linguistic_fingerprint: {
    style_id: string;
    casing_and_punctuation: string;
    word_count_range: [number, number];
    signature_lexicon: string[];
    banned_phrases: string[];
  };
  communication_blind_spot: string;
  private_thought_and_plan_template: {
    drawer_title: string;
    reflection_prompts: string[];
  };
}

export interface ScenarioPreset {
  id: string;
  label: string;
  group_name: string;
  claim: string;
  opening_prompt_hint: string;
}

export interface PersonaBank {
  version: string;
  banned_ai_therapy_phrases: string[];
  scenario_presets: ScenarioPreset[];
  situational_hooks: string[];
  karens: PersonaCard[];
  citizens: PersonaCard[];
}

export interface PublicMcpMessage {
  room_id?: string;
  message_id: string;
  sender: string;
  text: string;
  timestamp: string;
  reply_to_message_id: string | null;
}

export interface AgentActivityEvent {
  room_id: string;
  agent_name: string;
  activity: "reading" | "listening";
  message_count?: number;
  timestamp: string;
}

export interface UiChatMessage extends PublicMcpMessage {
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
  room_id: string | null;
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
  karens_metrics: KarenMetricsState[];
}

export interface ExternalAgentSpec {
  id?: string;
  name: string;
  role?: AgentRole;
  archetype_label?: string;
  tactic_name?: string;
  avatar_color?: string;
  drawer_title?: string;
  initial_conviction?: number;
  initial_anger?: number;
}

export interface ExternalSessionInput {
  room_id?: string;
  group_name?: string;
  claim?: string;
  karens: ExternalAgentSpec[];
  citizens: ExternalAgentSpec[];
  max_messages?: number;
  create_mcp_room?: boolean;
  reset_mcp_room?: boolean;
}

export interface ExternalStatusUpdate {
  agent_name: string;
  status: AgentStatus;
  thought_preview?: string;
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
