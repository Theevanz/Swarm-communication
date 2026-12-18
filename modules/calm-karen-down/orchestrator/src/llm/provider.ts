import type { OrchestratorConfig } from "../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { GeminiProvider } from "./gemini.js";
import { MockLlmProvider } from "./mock.js";
import { OllamaProvider } from "./ollama.js";
import { OpenAiCompatibleProvider } from "./openaiCompatible.js";

export interface LlmJsonRequest {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  metadata?: Record<string, unknown>;
}

export interface LlmProvider {
  readonly name: string;
  generateJson<T>(req: LlmJsonRequest): Promise<T>;
}

export function extractJsonObject<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;

  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error(`Model did not return a JSON object: ${trimmed.slice(0, 200)}`);
  }

  const slice = candidate.slice(firstBrace, lastBrace + 1);
  return JSON.parse(slice) as T;
}

export function createLlmProvider(config: OrchestratorConfig): LlmProvider {
  switch (config.provider) {
    case "openai_compatible":
      return new OpenAiCompatibleProvider(config.openaiApiKey, config.openaiBaseUrl);
    case "gemini":
      return new GeminiProvider(config.geminiApiKey);
    case "anthropic":
      return new AnthropicProvider(config.anthropicApiKey);
    case "ollama":
      return new OllamaProvider(config.ollamaBaseUrl);
    case "mock":
    default:
      return new MockLlmProvider();
  }
}
