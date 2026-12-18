import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Bot } from "mineflayer";

export interface BotEntry {
  bot: Bot;
  name: string;
  host: string;
  port: number;
  spawnedAt: string;
  busyAction: string | null;
}

/**
 * Recoverable tool error carrying an LLM-actionable recovery hint.
 */
export class ToolError extends Error {
  readonly hint: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, hint: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ToolError";
    this.hint = hint;
    this.details = details;
  }
}

export function okResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function errResult(
  message: string,
  hint: string,
  details?: Record<string, unknown>
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            error: message,
            hint,
            ...(details ? { details } : {}),
          },
          null,
          2
        ),
      },
    ],
  };
}
