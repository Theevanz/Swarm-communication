import { WebSocket, WebSocketServer } from "ws";
import type { Server as HttpServer } from "node:http";
import type { SessionSnapshot, TelemetryEvent } from "./types.js";

/**
 * Out-of-band UI-only WebSocket telemetry bus.
 * Completely isolated from bulletin-mcp so agents can never read thoughts or metrics.
 */
export class TelemetryBus {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<WebSocket>();
  private readonly listeners = new Set<(event: TelemetryEvent) => void>();
  private getSnapshotFn: () => SessionSnapshot;

  constructor(httpServer: HttpServer, getSnapshot: () => SessionSnapshot) {
    this.getSnapshotFn = getSnapshot;
    this.wss = new WebSocketServer({ server: httpServer, path: "/ws" });

    this.wss.on("connection", (ws) => {
      this.clients.add(ws);
      this.sendTo(ws, {
        type: "session_snapshot",
        payload: this.getSnapshotFn(),
      });

      ws.on("close", () => {
        this.clients.delete(ws);
      });
      ws.on("error", () => {
        this.clients.delete(ws);
      });
    });
  }

  onBroadcast(listener: (event: TelemetryEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  broadcast(event: TelemetryEvent): void {
    const raw = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore listener errors
      }
    }
  }

  private sendTo(ws: WebSocket, event: TelemetryEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }

  close(): void {
    for (const client of this.clients) {
      client.close();
    }
    this.wss.close();
  }
}

export function formatExportMarkdown(snapshot: SessionSnapshot): string {
  const lines: string[] = [];
  lines.push(`# Calm Karen Down — Simulation Transcript & Mind Logs`);
  lines.push("");
  lines.push(`- **Session ID:** \`${snapshot.session_id}\``);
  if (snapshot.room_id) {
    lines.push(`- **Room ID:** \`${snapshot.room_id}\``);
  }
  lines.push(`- **Group Chat:** ${snapshot.scenario.group_name}`);
  lines.push(`- **Claim:** ${snapshot.scenario.claim}`);
  lines.push(`- **Status:** ${snapshot.status}${snapshot.karen_metrics.end_reason ? ` (${snapshot.karen_metrics.end_reason})` : ""}`);
  lines.push(`- **Turns Survived:** ${snapshot.karen_metrics.turns_survived}`);
  lines.push(`- **Total Public Messages:** ${snapshot.karen_metrics.total_public_messages}`);
  if (snapshot.karens_metrics && snapshot.karens_metrics.length > 1) {
    for (const km of snapshot.karens_metrics) {
      lines.push(
        `- **${km.karen_name}:** Conviction ${km.conviction_score}%, Anger ${km.anger_level}/10${km.end_reason ? ` (${km.end_reason})` : ""}`
      );
    }
  } else {
    lines.push(`- **Final Karen Conviction:** ${snapshot.karen_metrics.conviction_score}%`);
    lines.push(`- **Final Karen Anger:** ${snapshot.karen_metrics.anger_level}/10`);
  }
  lines.push("");
  lines.push(`## Public Telegram Group Chat`);
  lines.push("");
  for (const msg of snapshot.messages) {
    const reply = msg.reply_to_message_id ? ` *(replying to ${msg.reply_to_message_id})*` : "";
    lines.push(`- **[${msg.message_id}] ${msg.sender}** (${msg.timestamp})${reply}: ${msg.text}`);
  }
  lines.push("");
  lines.push(`## Private Internal Mind Stack`);
  lines.push("");
  for (const agent of snapshot.agents) {
    lines.push(`### ${agent.name} — ${agent.archetype_label} (${agent.drawer_title})`);
    lines.push("");
    if (agent.thoughts.length === 0) {
      lines.push(`_No recorded thoughts._`);
      lines.push("");
      continue;
    }
    for (const th of agent.thoughts) {
      lines.push(
        `- **Turn ${th.turn} | ${th.decision} (urgency ${th.urgency})** (${th.timestamp})`
      );
      lines.push(`  - *Summary:* ${th.thought_preview}`);
      lines.push(`  - *Thought Process:* ${th.full_thought_process}`);
      if (th.planned_message_draft) {
        lines.push(`  - *Draft:* ${th.planned_message_draft}`);
      }
      if (th.pass_reason) {
        lines.push(`  - *Pass Reason:* ${th.pass_reason}`);
      }
      if (th.karen_turn_snapshot) {
        lines.push(
          `  - *Karen State:* Conviction ${th.karen_turn_snapshot.conviction_score}% (${th.karen_turn_snapshot.conviction_delta >= 0 ? "+" : ""}${th.karen_turn_snapshot.conviction_delta}), Anger ${th.karen_turn_snapshot.anger_level}/10 (${th.karen_turn_snapshot.anger_delta >= 0 ? "+" : ""}${th.karen_turn_snapshot.anger_delta}) — ${th.karen_turn_snapshot.state_reason}`
        );
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
