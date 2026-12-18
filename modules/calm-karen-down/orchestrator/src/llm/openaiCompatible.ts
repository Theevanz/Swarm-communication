import { extractJsonObject, type LlmJsonRequest, type LlmProvider } from "./provider.js";

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name = "openai_compatible";
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(apiKey: string, baseUrl: string) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async generateJson<T>(req: LlmJsonRequest): Promise<T> {
    if (!this.apiKey) {
      throw new Error("OPENAI_API_KEY is missing for openai_compatible provider.");
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: req.model,
        temperature: req.temperature,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: req.systemPrompt },
          { role: "user", content: req.userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`OpenAI-compatible API error (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? "";
    return extractJsonObject<T>(content);
  }
}
