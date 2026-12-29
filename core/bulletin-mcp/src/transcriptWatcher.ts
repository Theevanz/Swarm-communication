import fs from "node:fs";
import path from "node:path";
import type { RoomLogManager } from "./roomLogger.js";
import type { ModuleType } from "./types.js";

export interface WatchedAgentTranscript {
  agent_name: string;
  transcript_path: string;
}

export interface WatchRoomTranscriptsInput {
  room_id: string;
  group_id?: string | null;
  module?: ModuleType;
  agents: WatchedAgentTranscript[];
}

interface PendingToolCall {
  server: string;
  tool: string;
  call_step_index: number | string | null;
}

interface AgentWatchState {
  agentName: string;
  requestedPath: string;
  activeFilePath: string;
  offset: number;
  lineBuffer: string;
  pendingCalls: PendingToolCall[];
}

interface RoomWatchEntry {
  roomId: string;
  groupId: string | null;
  module: ModuleType;
  agents: Map<string, AgentWatchState>;
  lastActivityAt: number;
}

export interface UniversalTranscriptWatcherOptions {
  inboxDir?: string | null;
  pollIntervalMs?: number;
  inactiveTtlMs?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 200;
const DEFAULT_INACTIVE_TTL_MS = 30 * 60 * 1000;

function normalizeFsPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("file://")) {
    return decodeURIComponent(trimmed.replace(/^file:\/\//, ""));
  }
  return trimmed;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function unwrapJsonValue(value: unknown, maxDepth = 3): unknown {
  let current = value;
  for (let i = 0; i < maxDepth; i += 1) {
    if (typeof current !== "string") break;
    const cleaned = stripJsonCodeFences(current);
    if (!cleaned) break;
    try {
      current = JSON.parse(cleaned);
    } catch {
      return cleaned;
    }
  }
  return current;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  const unwrapped = unwrapJsonValue(value);
  if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
    return unwrapped as Record<string, unknown>;
  }
  return null;
}

function slugAgent(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "agent";
}

function normalizeServerLabel(rawServer: string): string {
  const lower = rawServer.toLowerCase();
  if (lower.includes("bulletin")) return "bulletin";
  if (lower.includes("minecraft")) return "minecraft";
  if (lower.includes("graph")) return "graph";
  return rawServer;
}

function truncateSummary(text: string, maxLen = 140): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function getFileSig(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function parseGenericResult(rawContent: string): unknown {
  const stripped = rawContent
    .replace(/^(Created At:.*\n|Completed At:.*\n)+/, "")
    .trim();
  if (!stripped) return rawContent;
  try {
    return JSON.parse(stripped);
  } catch {
    return stripped;
  }
}

/**
 * Watches Antigravity worker transcript_full.jsonl (fallback transcript.jsonl)
 * across ALL modules and multiple concurrent rooms, writing raw LLM thinking,
 * tool calls, private thoughts, and tool results into unified room logs.
 */
export class UniversalTranscriptWatcher {
  private readonly roomLogger: RoomLogManager;
  private readonly inboxDir: string | null;
  private readonly watchFilePath: string | null;
  private readonly pollIntervalMs: number;
  private readonly inactiveTtlMs: number;
  private readonly rooms = new Map<string, RoomWatchEntry>();
  private timer: NodeJS.Timeout | null = null;
  private inboxSig: string | null = null;

  constructor(roomLogger: RoomLogManager, options: UniversalTranscriptWatcherOptions = {}) {
    this.roomLogger = roomLogger;
    this.inboxDir = options.inboxDir ?? roomLogger.getInboxDir();
    this.watchFilePath = this.inboxDir ? path.join(this.inboxDir, "watch-transcripts.json") : null;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.inactiveTtlMs = options.inactiveTtlMs ?? DEFAULT_INACTIVE_TTL_MS;
  }

  start(): void {
    if (this.timer) return;
    if (this.watchFilePath) {
      // Snapshot existing file signature on boot so stale runs do not replay.
      this.inboxSig = getFileSig(this.watchFilePath);
    }
    this.timer = setInterval(() => this.poll(), this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.rooms.clear();
  }

  watchRoom(input: WatchRoomTranscriptsInput): number {
    const roomId = input.room_id.trim();
    if (!roomId || input.agents.length === 0) return 0;

    const module: ModuleType = input.module ?? "system";
    const groupId = input.group_id?.trim() || null;

    this.roomLogger.ensureSession({
      roomId,
      groupId,
      module,
      memberNames: input.agents.map((a) => a.agent_name),
    });

    let entry = this.rooms.get(roomId);
    if (!entry) {
      entry = {
        roomId,
        groupId,
        module,
        agents: new Map(),
        lastActivityAt: Date.now(),
      };
      this.rooms.set(roomId, entry);
    } else {
      entry.lastActivityAt = Date.now();
      if (groupId) entry.groupId = groupId;
      if (module !== "system" && entry.module === "system") entry.module = module;
    }

    for (const target of input.agents) {
      const requestedPath = normalizeFsPath(target.transcript_path);
      const agentKey = target.agent_name.trim().toLowerCase();
      const existing = entry.agents.get(agentKey);
      if (existing && existing.requestedPath === requestedPath) {
        continue;
      }
      entry.agents.set(agentKey, {
        agentName: target.agent_name.trim(),
        requestedPath,
        activeFilePath: requestedPath,
        offset: 0,
        lineBuffer: "",
        pendingCalls: [],
      });
    }

    this.pollRoom(entry);
    return entry.agents.size;
  }

  stopRoom(roomId: string): void {
    this.rooms.delete(roomId.trim());
  }

  getWatchedRoomCount(): number {
    return this.rooms.size;
  }

  poll(): void {
    this.checkInboxFile();
    const now = Date.now();
    for (const [roomId, entry] of Array.from(this.rooms.entries())) {
      const hadUpdates = this.pollRoom(entry);
      if (hadUpdates) {
        entry.lastActivityAt = now;
      } else if (now - entry.lastActivityAt > this.inactiveTtlMs) {
        this.rooms.delete(roomId);
      }
    }
  }

  private checkInboxFile(): void {
    if (!this.watchFilePath) return;
    const sig = getFileSig(this.watchFilePath);
    if (!sig || sig === this.inboxSig) return;

    let raw = "";
    try {
      raw = fs.readFileSync(this.watchFilePath, "utf8").trim();
    } catch {
      return;
    }
    if (!raw) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    this.inboxSig = sig;
    if (!parsed || typeof parsed !== "object") return;
    const rec = parsed as Record<string, unknown>;

    if (Array.isArray(rec.rooms)) {
      for (const roomEntry of rec.rooms) {
        this.ingestWatchSpec(roomEntry);
      }
    } else {
      this.ingestWatchSpec(rec);
    }
  }

  private ingestWatchSpec(rawSpec: unknown): void {
    if (!rawSpec || typeof rawSpec !== "object") return;
    const spec = rawSpec as Record<string, unknown>;
    if (typeof spec.room_id !== "string" || !spec.room_id.trim()) return;
    if (!Array.isArray(spec.agents)) return;

    const agents: WatchedAgentTranscript[] = [];
    for (const item of spec.agents) {
      if (!item || typeof item !== "object") continue;
      const a = item as Record<string, unknown>;
      if (
        typeof a.agent_name === "string" &&
        a.agent_name.trim() &&
        typeof a.transcript_path === "string" &&
        a.transcript_path.trim()
      ) {
        agents.push({
          agent_name: a.agent_name.trim(),
          transcript_path: a.transcript_path.trim(),
        });
      }
    }

    if (agents.length === 0) return;

    const modRaw = typeof spec.module === "string" ? spec.module.trim().toLowerCase() : undefined;
    const module: ModuleType | undefined =
      modRaw === "karen" || modRaw === "graph" || modRaw === "minecraft" || modRaw === "system"
        ? modRaw
        : undefined;

    this.watchRoom({
      room_id: spec.room_id.trim(),
      group_id: typeof spec.group_id === "string" ? spec.group_id.trim() : null,
      module,
      agents,
    });
  }

  private resolveReadablePath(requestedPath: string): string {
    if (path.basename(requestedPath) === "transcript.jsonl") {
      const fullPath = path.join(path.dirname(requestedPath), "transcript_full.jsonl");
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
    }
    return requestedPath;
  }

  private pollRoom(entry: RoomWatchEntry): boolean {
    let anyUpdate = false;
    for (const state of entry.agents.values()) {
      const targetFile = this.resolveReadablePath(state.requestedPath);
      if (targetFile !== state.activeFilePath) {
        state.activeFilePath = targetFile;
        state.offset = 0;
        state.lineBuffer = "";
        state.pendingCalls = [];
      }

      if (!fs.existsSync(state.activeFilePath)) continue;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(state.activeFilePath);
      } catch {
        continue;
      }

      if (stat.size < state.offset) {
        state.offset = 0;
        state.lineBuffer = "";
        state.pendingCalls = [];
      }
      if (stat.size === state.offset) continue;

      const bytesToRead = stat.size - state.offset;
      const buf = Buffer.alloc(bytesToRead);
      let fd: number | undefined;
      try {
        fd = fs.openSync(state.activeFilePath, "r");
        const bytesRead = fs.readSync(fd, buf, 0, bytesToRead, state.offset);
        state.offset += bytesRead;
      } catch {
        continue;
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            // Ignore close failure
          }
        }
      }

      anyUpdate = true;
      const chunk = state.lineBuffer + buf.toString("utf8");
      const lines = chunk.split("\n");
      state.lineBuffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>;
          this.processLine(entry, state, parsed);
        } catch {
          // Ignore malformed JSON line
        }
      }
    }
    return anyUpdate;
  }

  private processLine(
    entry: RoomWatchEntry,
    state: AgentWatchState,
    line: Record<string, unknown>
  ): void {
    const lineType = typeof line.type === "string" ? line.type : "";
    const timestamp =
      typeof line.created_at === "string" ? line.created_at : new Date().toISOString();
    const stepIndex =
      typeof line.step_index === "number" || typeof line.step_index === "string"
        ? line.step_index
        : null;

    if (lineType === "SYSTEM_MESSAGE") {
      const content = typeof line.content === "string" ? line.content : "";
      this.roomLogger.log({
        room_id: entry.roomId,
        group_id: entry.groupId,
        module: entry.module,
        source: "transcript",
        category: "status",
        event: "bot_assignment",
        agent: state.agentName,
        timestamp,
        dedupeKey: stepIndex !== null ? `tx_sys:${slugAgent(state.agentName)}:${stepIndex}` : undefined,
        summary: truncateSummary(content || "System assignment received"),
        data: { step_index: stepIndex, content },
      });
      return;
    }

    if (lineType === "GENERIC") {
      const rawContent = typeof line.content === "string" ? line.content : "";
      const pending = state.pendingCalls.shift();
      const server = pending?.server ?? "unknown";
      const tool = pending?.tool ?? "unknown";
      const result = parseGenericResult(rawContent);

      this.roomLogger.log({
        room_id: entry.roomId,
        group_id: entry.groupId,
        module: entry.module,
        source: "transcript",
        category: "action_result",
        event: "tool_result",
        agent: state.agentName,
        timestamp,
        dedupeKey: stepIndex !== null ? `tx_res:${slugAgent(state.agentName)}:${stepIndex}` : undefined,
        summary: `${server}.${tool} result`,
        data: {
          step_index: stepIndex,
          call_step_index: pending?.call_step_index ?? null,
          server,
          tool,
          result,
        },
      });
      return;
    }

    if (lineType !== "PLANNER_RESPONSE") {
      return;
    }

    const model = typeof line.model === "string" ? line.model : null;

    if (typeof line.thinking === "string" && line.thinking.trim().length > 0) {
      const thinking = line.thinking.trim();
      this.roomLogger.log({
        room_id: entry.roomId,
        group_id: entry.groupId,
        module: entry.module,
        source: "transcript",
        category: "thinking",
        event: "llm_thinking",
        agent: state.agentName,
        timestamp,
        dedupeKey: stepIndex !== null ? `tx_think:${slugAgent(state.agentName)}:${stepIndex}` : undefined,
        summary: truncateSummary(thinking),
        data: {
          step_index: stepIndex,
          model,
          thinking,
          input_tokens: typeof line.input_tokens === "number" ? line.input_tokens : null,
          cache_read_tokens: typeof line.cache_read_tokens === "number" ? line.cache_read_tokens : null,
          output_tokens: typeof line.output_tokens === "number" ? line.output_tokens : null,
        },
      });
    }

    if (Array.isArray(line.tool_calls)) {
      line.tool_calls.forEach((rawCall, tcIdx) => {
        if (!rawCall || typeof rawCall !== "object") return;
        const call = rawCall as Record<string, unknown>;
        const callName = typeof call.name === "string" ? call.name : "unknown";
        const args = (call.args && typeof call.args === "object"
          ? call.args
          : {}) as Record<string, unknown>;

        if (callName === "call_mcp_tool") {
          const rawServer = String(unwrapJsonValue(args.ServerName) ?? "mcp");
          const server = normalizeServerLabel(rawServer);
          const tool = String(unwrapJsonValue(args.ToolName) ?? "unknown");
          const mcpArgs = unwrapJsonValue(args.Arguments);

          state.pendingCalls.push({ server, tool, call_step_index: stepIndex });
          this.roomLogger.log({
            room_id: entry.roomId,
            group_id: entry.groupId,
            module: entry.module,
            source: "transcript",
            category: "action",
            event: "tool_call",
            agent: state.agentName,
            timestamp,
            dedupeKey:
              stepIndex !== null ? `tx_tc:${slugAgent(state.agentName)}:${stepIndex}:${tcIdx}` : undefined,
            summary: `${server}.${tool}(${truncateSummary(JSON.stringify(mcpArgs ?? {}), 90)})`,
            data: {
              step_index: stepIndex,
              call_name: "call_mcp_tool",
              server,
              raw_server: rawServer,
              tool,
              arguments: mcpArgs ?? {},
            },
          });
          return;
        }

        if (callName === "send_message") {
          const recipient = unwrapJsonValue(args.Recipient);
          const parsedMsg = asRecord(args.Message);
          state.pendingCalls.push({
            server: "host",
            tool: "send_message",
            call_step_index: stepIndex,
          });

          if (
            parsedMsg &&
            (typeof parsedMsg.thought_preview === "string" ||
              typeof parsedMsg.full_thought_process === "string" ||
              typeof parsedMsg.decision === "string")
          ) {
            const thoughtDedupeStep = stepIndex !== null ? String(stepIndex) : String(Date.now());
            const thoughtSummary =
              typeof parsedMsg.thought_preview === "string"
                ? parsedMsg.thought_preview
                : typeof parsedMsg.decision === "string"
                  ? parsedMsg.decision
                  : "Private thought";
            this.roomLogger.log({
              room_id: entry.roomId,
              group_id: entry.groupId,
              module: entry.module,
              source: "transcript",
              category: "thinking",
              event: "private_thought",
              agent: state.agentName,
              timestamp,
              dedupeKey: `thought:tx_${slugAgent(state.agentName)}_step_${thoughtDedupeStep}`,
              summary: truncateSummary(thoughtSummary),
              data: {
                step_index: stepIndex,
                recipient,
                ...parsedMsg,
              },
            });
            return;
          }

          const message = unwrapJsonValue(args.Message);
          this.roomLogger.log({
            room_id: entry.roomId,
            group_id: entry.groupId,
            module: entry.module,
            source: "transcript",
            category: "communication",
            event: "coordinator_message",
            agent: state.agentName,
            timestamp,
            dedupeKey:
              stepIndex !== null ? `tx_tc:${slugAgent(state.agentName)}:${stepIndex}:${tcIdx}` : undefined,
            summary: truncateSummary(
              typeof message === "string" ? message : JSON.stringify(message ?? {})
            ),
            data: {
              step_index: stepIndex,
              recipient,
              message,
            },
          });
          return;
        }

        const unwrappedArgs: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args)) {
          unwrappedArgs[k] = unwrapJsonValue(v);
        }
        state.pendingCalls.push({ server: "host", tool: callName, call_step_index: stepIndex });
        this.roomLogger.log({
          room_id: entry.roomId,
          group_id: entry.groupId,
          module: entry.module,
          source: "transcript",
          category: "action",
          event: "tool_call",
          agent: state.agentName,
          timestamp,
          dedupeKey:
            stepIndex !== null ? `tx_tc:${slugAgent(state.agentName)}:${stepIndex}:${tcIdx}` : undefined,
          summary: `${callName}(${truncateSummary(JSON.stringify(unwrappedArgs), 90)})`,
          data: {
            step_index: stepIndex,
            tool: callName,
            arguments: unwrappedArgs,
          },
        });
      });
    }

    const visibleText =
      typeof line.response === "string" && line.response.trim()
        ? line.response.trim()
        : typeof line.text === "string" && line.text.trim()
          ? line.text.trim()
          : typeof line.content === "string" && line.content.trim()
            ? line.content.trim()
            : "";

    if (visibleText) {
      this.roomLogger.log({
        room_id: entry.roomId,
        group_id: entry.groupId,
        module: entry.module,
        source: "transcript",
        category: "communication",
        event: "assistant_output",
        agent: state.agentName,
        timestamp,
        dedupeKey: stepIndex !== null ? `tx_out:${slugAgent(state.agentName)}:${stepIndex}` : undefined,
        summary: truncateSummary(visibleText),
        data: { step_index: stepIndex, model, text: visibleText },
      });
    }
  }
}
