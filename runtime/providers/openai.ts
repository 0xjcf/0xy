import type { AgentProvider, AgentRequest, AgentResponse } from './types.js';

/** Cloud provider: any OpenAI-compatible /v1/chat/completions endpoint. */
export class OpenAiProvider implements AgentProvider {
  readonly name = 'openai';
  readonly label = 'OpenAI (cloud)';
  readonly kind = 'cloud' as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', apiKey = process.env.OPENAI_API_KEY ?? '') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/models`, {
      headers: { authorization: `Bearer ${this.apiKey}` },
    });
    if (!res.ok) throw new Error(`openai /models failed: ${res.status}`);
    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    return (body.data ?? []).map((m) => m.id ?? '').filter(Boolean);
  }

  async run(request: AgentRequest): Promise<AgentResponse> {
    if (!this.apiKey) throw new Error('OPENAI_API_KEY is not set');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 300_000);
    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: request.model ?? 'gpt-4.1',
          max_completion_tokens: request.maxTokens,
          stream: false,
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.prompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`openai /chat/completions failed: ${res.status} ${await res.text()}`);
      const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; model?: string };
      return { text: body.choices?.[0]?.message?.content ?? '', provider: this.name, model: body.model ?? request.model };
    } finally {
      clearTimeout(timer);
    }
  }
}
