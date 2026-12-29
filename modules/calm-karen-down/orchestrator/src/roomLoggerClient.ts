export interface KarenRoomLogPayload {
  room_id: string;
  group_id?: string | null;
  module?: "karen";
  source: "karen";
  category: "thinking" | "status" | "metrics" | "simulation" | "communication";
  event: string;
  agent?: string | null;
  summary: string;
  data?: Record<string, unknown>;
  timestamp?: string;
  dedupeKey?: string;
}

/**
 * Non-blocking HTTP client that forwards Calm Karen Down private thoughts,
 * statuses, metrics, and transcript registrations to Core bulletin-mcp's
 * write-only internal room logging API.
 */
export class RoomLoggerClient {
  private readonly baseUrl: string;
  private pendingSnapshots = new Map<string, unknown>();
  private snapshotInFlight = new Set<string>();

  constructor(bulletinUrl: string) {
    this.baseUrl = bulletinUrl.replace(/\/+$/, "");
  }

  logEvent(payload: KarenRoomLogPayload): void {
    void fetch(`${this.baseUrl}/internal/logs/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        module: "karen",
        timestamp: payload.timestamp ?? new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(1500),
    }).catch(() => {
      // Never block or crash orchestrator telemetry if logging endpoint is unavailable
    });
  }

  pushSnapshot(roomId: string, snapshot: unknown): void {
    const cleanRoomId = roomId.trim();
    if (!cleanRoomId || !snapshot || typeof snapshot !== "object") return;
    this.pendingSnapshots.set(cleanRoomId, snapshot);
    if (this.snapshotInFlight.has(cleanRoomId)) return;
    void this.flushSnapshot(cleanRoomId);
  }

  private async flushSnapshot(roomId: string): Promise<void> {
    this.snapshotInFlight.add(roomId);
    try {
      while (this.pendingSnapshots.has(roomId)) {
        const snapshot = this.pendingSnapshots.get(roomId);
        this.pendingSnapshots.delete(roomId);
        await fetch(`${this.baseUrl}/internal/logs/snapshot`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_id: roomId,
            module: "karen",
            snapshot,
            updated_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(2000),
        }).catch(() => {
          // Ignore transient snapshot persistence failure
        });
      }
    } finally {
      this.snapshotInFlight.delete(roomId);
    }
  }

  registerWatchTranscripts(
    roomId: string,
    agents: Array<{ agent_name: string; transcript_path: string }>
  ): void {
    if (!roomId || agents.length === 0) return;
    void fetch(`${this.baseUrl}/internal/logs/watch-transcripts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: roomId,
        module: "karen",
        agents,
      }),
      signal: AbortSignal.timeout(1500),
    }).catch(() => {
      // Ignore transient logging registration failure
    });
  }
}
