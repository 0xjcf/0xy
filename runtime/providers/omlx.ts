import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_MODEL } from '../config.js';
import type { AgentProvider, AgentRequest, AgentResponse } from './types.js';

/**
 * Local provider: omlx (MLX-backed OpenAI-compatible server).
 * Base URL defaults to http://127.0.0.1:8000 (override with OMLX_BASE_URL).
 */
export class OmlxProvider implements AgentProvider {
  readonly name = 'omlx';
  readonly label = 'omlx (local, MLX)';
  readonly kind = 'local' as const;
  private readonly baseUrl: string;

  constructor(baseUrl = process.env.OMLX_BASE_URL ?? 'http://127.0.0.1:8000') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  private headers(): Record<string, string> {
    let key = process.env.OMLX_API_KEY;
    if (!key && this.baseUrl === 'http://127.0.0.1:8000') {
      try {
        const settings = JSON.parse(readFileSync(join(homedir(), '.omlx/settings.json'), 'utf8'));
        key = settings.auth?.api_key;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return key ? { authorization: `Bearer ${key}` } : {};
  }

  async listModels(): Promise<string[]> {
    const res = await fetch(`${this.baseUrl}/v1/models`, { headers: this.headers(), signal: AbortSignal.timeout(10000), redirect: 'error' });
    if (!res.ok) throw new Error(`omlx /v1/models failed: ${res.status}`);
    const body = (await res.json()) as { data?: Array<{ id?: string }> };
    return (body.data ?? []).map((m) => m.id ?? '').filter(Boolean);
  }

  async run(request: AgentRequest): Promise<AgentResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 300_000);
    try {
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        headers: { ...this.headers(), 'content-type': 'application/json' },
        body: JSON.stringify({
          model: request.model ?? LOCAL_MODEL,
          max_tokens: request.maxTokens,
          stream: false,
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.prompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`omlx /v1/chat/completions failed: ${res.status} ${await res.text()}`);
      const body = await res.json() as {
        choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
        model?: string;
        usage?: AgentResponse['usage'];
      };
      const choice = body.choices?.[0];
      if (typeof choice?.message?.content !== 'string' || !choice.message.content.trim()) {
        throw new Error(`oMLX returned no visible output (finish_reason=${choice?.finish_reason ?? 'unknown'})`);
      }
      return { text: choice.message.content, provider: this.name, model: body.model ?? request.model,
        finishReason: choice.finish_reason, usage: body.usage };
    } catch (error) {
      if (error instanceof TypeError && error.cause instanceof Error) {
        throw new Error(`oMLX connection failed: ${error.cause.message}`, { cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
