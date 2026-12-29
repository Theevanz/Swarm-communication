import fs from "node:fs";
import path from "node:path";
import type { SimulationOrchestrator } from "./stateMachine.js";
import type { TranscriptWatcher, WatchedTranscriptTarget } from "./transcriptWatcher.js";
import type {
  AgentStatus,
  AgentThoughtEntry,
  ExternalSessionInput,
  ExternalStatusUpdate,
  KarenMetricsState,
} from "./types.js";

export interface TelemetryInboxWatcherOptions {
  inboxDir: string;
  orchestrator: SimulationOrchestrator;
  transcriptWatcher: TranscriptWatcher;
  validateSession: (raw: unknown) => ExternalSessionInput | null;
  validateStatuses: (raw: unknown) => ExternalStatusUpdate[] | null;
  validateWatchTranscripts: (
    raw: unknown
  ) => { room_id?: string; agents: WatchedTranscriptTarget[] } | null;
  onWatchTranscripts?: (
    roomId: string | null,
    agents: WatchedTranscriptTarget[]
  ) => void;
  pollIntervalMs?: number;
}

function getFileSig(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function readJsonIfComplete(filePath: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return { ok: false };
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

/**
 * Project-local file inbox for zero-permission /swarm telemetry:
 * - Reads session.json, watch-transcripts.json, and events.jsonl
 * - Writes debounced atomic state.json snapshots for zero-HTTP inspection
 */
export class TelemetryInboxWatcher {
  private readonly inboxDir: string;
  private readonly orchestrator: SimulationOrchestrator;
  private readonly transcriptWatcher: TranscriptWatcher;
  private readonly onWatchTranscripts?: (
    roomId: string | null,
    agents: WatchedTranscriptTarget[]
  ) => void;
  private readonly validateSession: TelemetryInboxWatcherOptions["validateSession"];
  private readonly validateStatuses: TelemetryInboxWatcherOptions["validateStatuses"];
  private readonly validateWatchTranscripts: TelemetryInboxWatcherOptions["validateWatchTranscripts"];
  private readonly pollIntervalMs: number;

  private readonly sessionPath: string;
  private readonly watchPath: string;
  private readonly eventsPath: string;
  private readonly statePath: string;
  private readonly stateTmpPath: string;

  private pollTimer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private stopped = false;

  private sessionSig: string | null = null;
  private watchSig: string | null = null;
  private eventsOffset = 0;
  private eventsBuffer = "";

  constructor(opts: TelemetryInboxWatcherOptions) {
    this.inboxDir = opts.inboxDir;
    this.orchestrator = opts.orchestrator;
    this.transcriptWatcher = opts.transcriptWatcher;
    this.onWatchTranscripts = opts.onWatchTranscripts;
    this.validateSession = opts.validateSession;
    this.validateStatuses = opts.validateStatuses;
    this.validateWatchTranscripts = opts.validateWatchTranscripts;
    this.pollIntervalMs = opts.pollIntervalMs ?? 150;

    this.sessionPath = path.join(this.inboxDir, "session.json");
    this.watchPath = path.join(this.inboxDir, "watch-transcripts.json");
    this.eventsPath = path.join(this.inboxDir, "events.jsonl");
    this.statePath = path.join(this.inboxDir, "state.json");
    this.stateTmpPath = path.join(this.inboxDir, "state.json.tmp");
  }

  start(): void {
    this.stop();
    this.stopped = false;
    fs.mkdirSync(this.inboxDir, { recursive: true });

    // Snapshot existing files so stale artifacts from earlier runs do not replay on boot.
    this.sessionSig = getFileSig(this.sessionPath);
    this.watchSig = getFileSig(this.watchPath);
    try {
      this.eventsOffset = fs.statSync(this.eventsPath).size;
    } catch {
      this.eventsOffset = 0;
    }
    this.eventsBuffer = "";

    this.flushStateNow();
    this.pollTimer = setInterval(() => {
      void this.poll();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  scheduleStateFlush(): void {
    if (this.stopped || this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushStateNow();
    }, 100);
    this.flushTimer.unref?.();
  }

  flushStateNow(): void {
    if (this.stopped) return;
    try {
      fs.mkdirSync(this.inboxDir, { recursive: true });
      const json = JSON.stringify(this.orchestrator.getSnapshot(), null, 2);
      fs.writeFileSync(this.stateTmpPath, json, "utf8");
      fs.renameSync(this.stateTmpPath, this.statePath);
    } catch {
      // Ignore transient filesystem errors during shutdown
    }
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.inFlight) return;
    this.inFlight = true;
    try {
      await this.checkSessionFile();
      this.checkWatchFile();
      await this.checkEventsFile();
    } finally {
      this.inFlight = false;
    }
  }

  private async checkSessionFile(): Promise<void> {
    const sig = getFileSig(this.sessionPath);
    if (!sig || sig === this.sessionSig) return;

    const parsedJson = readJsonIfComplete(this.sessionPath);
    if (!parsedJson.ok) return;

    const validated = this.validateSession(parsedJson.value);
    this.sessionSig = sig;
    if (!validated) return;

    this.transcriptWatcher.stop();
    await this.orchestrator.registerExternalSession({
      ...validated,
      create_mcp_room: validated.create_mcp_room ?? !validated.room_id,
    });
    this.flushStateNow();
  }

  private checkWatchFile(): void {
    const sig = getFileSig(this.watchPath);
    if (!sig || sig === this.watchSig) return;

    const parsedJson = readJsonIfComplete(this.watchPath);
    if (!parsedJson.ok) return;

    const validated = this.validateWatchTranscripts(parsedJson.value);
    this.watchSig = sig;
    if (!validated) return;

    const targetRoomId = validated.room_id ?? this.orchestrator.getSnapshot().room_id;
    this.transcriptWatcher.watch(targetRoomId, validated.agents);
    this.onWatchTranscripts?.(targetRoomId, validated.agents);
  }

  private async checkEventsFile(): Promise<void> {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.eventsPath);
    } catch {
      return;
    }

    if (stat.size < this.eventsOffset) {
      this.eventsOffset = 0;
      this.eventsBuffer = "";
    }
    if (stat.size === this.eventsOffset) return;

    const bytesToRead = stat.size - this.eventsOffset;
    const buf = Buffer.alloc(bytesToRead);
    let fd: number | undefined;
    try {
      fd = fs.openSync(this.eventsPath, "r");
      const bytesRead = fs.readSync(fd, buf, 0, bytesToRead, this.eventsOffset);
      this.eventsOffset += bytesRead;
    } catch {
      return;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
    }

    const chunk = this.eventsBuffer + buf.toString("utf8");
    const lines = chunk.split("\n");
    this.eventsBuffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      let event: { type?: string; payload?: unknown };
      try {
        event = JSON.parse(trimmed) as { type?: string; payload?: unknown };
      } catch {
        continue;
      }
      await this.dispatchEvent(event.type, event.payload);
    }
  }

  private async dispatchEvent(type: string | undefined, payload: unknown): Promise<void> {
    if (!type || !payload || typeof payload !== "object") return;
    const rec = payload as Record<string, unknown>;

    switch (type) {
      case "status": {
        if (typeof rec.agent_name === "string" && typeof rec.status === "string") {
          this.orchestrator.pushExternalStatus(
            rec.agent_name,
            rec.status as AgentStatus,
            typeof rec.thought_preview === "string" ? rec.thought_preview : ""
          );
        }
        break;
      }
      case "statuses": {
        const updates = this.validateStatuses(payload);
        if (updates) {
          this.orchestrator.pushExternalStatuses(updates);
        }
        break;
      }
      case "thought": {
        if (typeof rec.agent_name === "string") {
          this.orchestrator.pushExternalThought(
            rec as Partial<AgentThoughtEntry> & { agent_name: string } & Record<string, unknown>
          );
        }
        break;
      }
      case "karen_metrics": {
        this.orchestrator.pushExternalKarenMetrics(rec as Partial<KarenMetricsState>);
        this.flushStateNow();
        break;
      }
      case "watch_transcripts": {
        const validated = this.validateWatchTranscripts(payload);
        if (validated) {
          const targetRoomId = validated.room_id ?? this.orchestrator.getSnapshot().room_id;
          this.transcriptWatcher.watch(targetRoomId, validated.agents);
          this.onWatchTranscripts?.(targetRoomId, validated.agents);
        }
        break;
      }
      case "session": {
        const validated = this.validateSession(payload);
        if (validated) {
          this.transcriptWatcher.stop();
          await this.orchestrator.registerExternalSession({
            ...validated,
            create_mcp_room: validated.create_mcp_room ?? !validated.room_id,
          });
          this.flushStateNow();
        }
        break;
      }
    }
  }
}
