import type { AgentProvider, AgentRequest, AgentResponse } from './types.js';

/** Local provider: Ollama HTTP API (default http://127.0.0.1:11434). */
export class OllamaProvider implements AgentProvider {
  readonly name = 'ollama';
  readonly label = 'Ollama (local)';
  readonly kind = 'local' as const;
  private readonly baseUrl: string;

  constructor(baseUrl = process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/api/tags`);
    if (!res.ok) throw new Error(`ollama /api/tags failed: ${res.status}`);
    const body = (await res.json()) as { models?: Array<{ name?: string }> };
    return (body.models ?? []).map((m) => m.name ?? '').filter(Boolean);
  }

  async run(request: AgentRequest): Promise<AgentResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 300_000);
    try {
      const res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: request.model ?? 'llama3.1',
          options: { num_predict: request.maxTokens },
          stream: false,
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.prompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`ollama /api/chat failed: ${res.status} ${await res.text()}`);
      const body = (await res.json()) as { message?: { content?: string }; model?: string };
      return { text: body.message?.content ?? '', provider: this.name, model: body.model ?? request.model };
    } finally {
      clearTimeout(timer);
    }
  }
}
