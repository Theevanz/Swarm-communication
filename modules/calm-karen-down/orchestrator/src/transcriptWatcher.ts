import fs from "node:fs";
import path from "node:path";
import type { SimulationOrchestrator } from "./stateMachine.js";

export interface WatchedTranscriptTarget {
  agent_name: string;
  transcript_path: string;
}

interface TargetWatchState {
  agentName: string;
  requestedPath: string;
  activeFilePath: string;
  offset: number;
  lineBuffer: string;
}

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

/**
 * Watches subagent transcript.jsonl / transcript_full.jsonl files in real time
 * so private thoughts, Karen metrics, and TYPING/IDLE transitions stream into
 * the Mind Stack within ~200ms without routing through Coordinator LLM turns.
 */
export class TranscriptWatcher {
  private readonly orchestrator: SimulationOrchestrator;
  private readonly pollIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private roomId: string | null = null;
  private states: TargetWatchState[] = [];

  constructor(orchestrator: SimulationOrchestrator, pollIntervalMs = 200) {
    this.orchestrator = orchestrator;
    this.pollIntervalMs = pollIntervalMs;
  }

  watch(roomId: string | null, targets: WatchedTranscriptTarget[]): void {
    this.stop();
    this.roomId = roomId;
    this.states = targets.map((t) => {
      const requestedPath = normalizeFsPath(t.transcript_path);
      return {
        agentName: t.agent_name,
        requestedPath,
        activeFilePath: requestedPath,
        offset: 0,
        lineBuffer: "",
      };
    });

    this.poll();
    this.timer = setInterval(() => this.poll(), this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.states = [];
    this.roomId = null;
  }

  private resolveReadablePath(requestedPath: string): string {
    const dir = path.dirname(requestedPath);
    const fullPath = path.join(dir, "transcript_full.jsonl");
    if (path.basename(requestedPath) !== "transcript_full.jsonl" && fs.existsSync(fullPath)) {
      return fullPath;
    }
    return requestedPath;
  }

  private poll(): void {
    if (this.states.length === 0) return;
    if (this.orchestrator.getSnapshot().status === "completed") {
      this.stop();
      return;
    }

    for (const state of this.states) {
      const targetFile = this.resolveReadablePath(state.requestedPath);
      if (targetFile !== state.activeFilePath) {
        state.activeFilePath = targetFile;
        state.offset = 0;
        state.lineBuffer = "";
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

      const chunk = state.lineBuffer + buf.toString("utf8");
      const lines = chunk.split("\n");
      state.lineBuffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>;
          this.processLine(state.agentName, parsed);
        } catch {
          // Ignore malformed JSON line
        }
      }
    }
  }

  private processLine(agentName: string, line: Record<string, unknown>): void {
    const lineType = line.type;
    const timestamp =
      typeof line.created_at === "string" ? line.created_at : new Date().toISOString();

    if (lineType === "GENERIC") {
      if (
        typeof line.content === "string" &&
        line.content.includes('"status": "received"')
      ) {
        this.orchestrator.handleExternalAgentActivity({
          room_id: this.roomId ?? "",
          agent_name: agentName,
          activity: "reading",
          timestamp,
        });
      }
      return;
    }

    if (lineType !== "PLANNER_RESPONSE" || !Array.isArray(line.tool_calls)) {
      return;
    }

    let hasPostMessage = false;
    let postText: string | null = null;
    let hasWaitForMessages = false;
    let thoughtPayload: Record<string, unknown> | null = null;

    for (const tc of line.tool_calls) {
      if (!tc || typeof tc !== "object") continue;
      const call = tc as Record<string, unknown>;
      const callName = typeof call.name === "string" ? call.name : "";
      const args = (call.args && typeof call.args === "object"
        ? call.args
        : {}) as Record<string, unknown>;

      if (callName === "call_mcp_tool") {
        const toolNameRaw = unwrapJsonValue(args.ToolName);
        const toolName = typeof toolNameRaw === "string" ? toolNameRaw : "";
        if (toolName === "post_message") {
          hasPostMessage = true;
          const mcpArgs = asRecord(args.Arguments);
          if (mcpArgs && typeof mcpArgs.text === "string") {
            postText = mcpArgs.text;
          }
        } else if (toolName === "wait_for_messages") {
          hasWaitForMessages = true;
        }
      } else if (callName === "send_message") {
        const candidate = asRecord(args.Message);
        if (
          candidate &&
          (typeof candidate.thought_preview === "string" ||
            typeof candidate.full_thought_process === "string" ||
            typeof candidate.decision === "string")
        ) {
          thoughtPayload = candidate;
        }
      }
    }

    if (thoughtPayload) {
      const stepIdx =
        typeof line.step_index === "number" || typeof line.step_index === "string"
          ? String(line.step_index)
          : String(Date.now());
      const entryId = `tx_${slugAgent(agentName)}_step_${stepIdx}`;
      const decision = typeof thoughtPayload.decision === "string" ? thoughtPayload.decision : "PASS";
      const preview =
        typeof thoughtPayload.thought_preview === "string"
          ? thoughtPayload.thought_preview
          : "Typing reply...";

      if (
        (hasPostMessage || decision === "SPEAK") &&
        !(postText && this.orchestrator.hasPublicMessageText(agentName, postText))
      ) {
        this.orchestrator.pushExternalStatus(agentName, "TYPING", preview);
      }

      this.orchestrator.pushExternalThought({
        ...thoughtPayload,
        agent_name: agentName,
        entry_id: entryId,
        timestamp,
      });

      if (
        typeof thoughtPayload.conviction_score === "number" ||
        typeof thoughtPayload.anger_level === "number"
      ) {
        const conceded = thoughtPayload.conceded === true;
        const rageQuit = thoughtPayload.rage_quit === true;
        this.orchestrator.pushExternalKarenMetrics({
          karen_name: agentName,
          ...(typeof thoughtPayload.conviction_score === "number"
            ? { conviction_score: thoughtPayload.conviction_score }
            : {}),
          ...(typeof thoughtPayload.anger_level === "number"
            ? { anger_level: thoughtPayload.anger_level }
            : {}),
          ...(typeof thoughtPayload.turns_survived === "number"
            ? { turns_survived: thoughtPayload.turns_survived }
            : {}),
          ...(typeof thoughtPayload.state_reason === "string"
            ? { state_reason: thoughtPayload.state_reason }
            : {}),
          simulation_status: conceded || rageQuit ? "completed" : "running",
          ...(conceded
            ? { end_reason: "convinced" as const }
            : rageQuit
              ? { end_reason: "rage_quit" as const }
              : {}),
        });
      }
    } else if (
      hasPostMessage &&
      !(postText && this.orchestrator.hasPublicMessageText(agentName, postText))
    ) {
      this.orchestrator.pushExternalStatus(agentName, "TYPING", "Composing message...");
    } else if (hasWaitForMessages && !hasPostMessage) {
      this.orchestrator.handleExternalAgentActivity({
        room_id: this.roomId ?? "",
        agent_name: agentName,
        activity: "listening",
        timestamp,
      });
    }
  }
}
