import { extractJsonObject, type LlmJsonRequest, type LlmProvider } from "./provider.js";

export class OllamaProvider implements LlmProvider {
  readonly name = "ollama";
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async generateJson<T>(req: LlmJsonRequest): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: req.model,
        format: "json",
        stream: false,
        options: {
          temperature: req.temperature,
        },
        messages: [
          { role: "system", content: req.systemPrompt },
          { role: "user", content: req.userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`Ollama API error (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as {
      message?: { content?: string };
    };
    return extractJsonObject<T>(data.message?.content ?? "");
  }
}
