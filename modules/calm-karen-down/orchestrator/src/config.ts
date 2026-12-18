import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(__dirname, "../..");

dotenv.config({ path: path.resolve(__dirname, "../.env") });

export type LlmProviderName =
  | "openai_compatible"
  | "gemini"
  | "anthropic"
  | "ollama"
  | "mock";

export interface OrchestratorConfig {
  port: number;
  host: string;
  mcpServerUrl: string;
  provider: LlmProviderName;
  impulseModel: string;
  chatModel: string;
  temperature: number;
  openaiApiKey: string;
  openaiBaseUrl: string;
  geminiApiKey: string;
  anthropicApiKey: string;
  ollamaBaseUrl: string;
  personaBankPath: string;
  webDistDir: string;
  telemetryInboxDir: string;
}

function resolveProvider(raw: string | undefined): LlmProviderName {
  const val = (raw ?? "auto").trim().toLowerCase();
  if (val === "openai_compatible" || val === "openai") return "openai_compatible";
  if (val === "gemini") return "gemini";
  if (val === "anthropic") return "anthropic";
  if (val === "ollama") return "ollama";
  if (val === "mock") return "mock";

  if (process.env.OPENAI_API_KEY?.trim()) return "openai_compatible";
  if (process.env.GEMINI_API_KEY?.trim()) return "gemini";
  if (process.env.ANTHROPIC_API_KEY?.trim()) return "anthropic";
  return "mock";
}

export function loadConfig(): OrchestratorConfig {
  const provider = resolveProvider(process.env.LLM_PROVIDER);
  const defaultImpulse =
    provider === "gemini"
      ? "gemini-2.0-flash"
      : provider === "anthropic"
        ? "claude-3-5-haiku-latest"
        : provider === "ollama"
          ? "llama3.1:8b"
          : provider === "mock"
            ? "mock-impulse-v1"
            : "gpt-4o-mini";

  const defaultChat =
    provider === "gemini"
      ? "gemini-2.5-pro"
      : provider === "anthropic"
        ? "claude-3-7-sonnet-latest"
        : provider === "ollama"
          ? "llama3.1:8b"
          : provider === "mock"
            ? "mock-chat-v1"
            : "gpt-4o";

  const rawTemp = Number(process.env.TEMPERATURE ?? 0.9);
  const temperature = Number.isFinite(rawTemp) ? Math.min(1.2, Math.max(0.1, rawTemp)) : 0.9;

  return {
    port: Number(process.env.PORT ?? 3004),
    host: process.env.HOST ?? "0.0.0.0",
    mcpServerUrl: (
      process.env.BULLETIN_MCP_URL ??
      process.env.MCP_SERVER_URL ??
      "http://127.0.0.1:3000"
    ).replace(/\/+$/, ""),
    provider,
    impulseModel: process.env.IMPULSE_MODEL?.trim() || defaultImpulse,
    chatModel: process.env.CHAT_MODEL?.trim() || defaultChat,
    temperature,
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
    openaiBaseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
      /\/+$/,
      ""
    ),
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() ?? "",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() ?? "",
    ollamaBaseUrl: (process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434").replace(
      /\/+$/,
      ""
    ),
    personaBankPath: path.join(moduleRoot, "personas", "persona_bank.json"),
    webDistDir: path.join(moduleRoot, "web", "dist"),
    telemetryInboxDir:
      process.env.TELEMETRY_INBOX_DIR?.trim() ||
      path.join(moduleRoot, "logs", "telemetry-inbox"),
  };
}
