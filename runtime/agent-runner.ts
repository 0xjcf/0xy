import { createHash } from 'node:crypto';
import { localInferenceConfig } from './pi/metadata.js';
import { loadSystemPrompt, renderPrompt, type PromptValues } from './prompts.js';
export { loadSystemPrompt } from './prompts.js';
import { getProvider } from './providers/index.js';
import type { AgentProvider, AgentResponse } from './providers/types.js';
import { budgetFor } from './budgets.js';
import { span } from './tracing.js';
import { loadConfig, resolveModel } from './config.js';

export interface RunAgentOptions {
  /** Agent name (directory under agents/). */
  agent: string;
  /** User/task prompt to send. */
  prompt: string;
  /** Override the agent's system prompt file. */
  systemPrompt?: string | undefined;
  /** Bind additional named slots, including in a caller-supplied system prompt. */
  promptValues?: PromptValues;
  providerName?: string | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  /** Override the provider instance (tests, custom wiring). */
  provider?: AgentProvider;
}

export interface RunAgentResult extends AgentResponse {
  agent: string;
  prompt: string;
}

/** Run one agent headlessly against a provider. */
export async function runAgent(opts: RunAgentOptions): Promise<RunAgentResult> {
  const config = loadConfig();
  const provider = opts.provider ?? getProvider(opts.providerName ?? config.defaultProvider);
  const model = resolveModel(provider.name, opts.model);
  const values = { ...opts.promptValues, role: opts.agent, model: model ?? 'provider default', provider: provider.name };
  const systemPrompt = opts.systemPrompt === undefined ? loadSystemPrompt(opts.agent, values)
    : opts.promptValues ? renderPrompt(opts.systemPrompt, values) : opts.systemPrompt;
  const request = { agent: opts.agent, prompt: opts.prompt, systemPrompt, model, ...budgetFor(opts.agent, opts.timeoutMs) };
  const inference = provider.name === 'omlx' ? {
    localSettings: localInferenceConfig(process.env.OMLX_BASE_URL ?? 'http://127.0.0.1:8000', model),
    promptSha256: createHash('sha256').update(systemPrompt).digest('hex'),
  } : {};
  const response = await span('model.call', { ...request, provider: provider.name, ...inference }, () => provider.run(request),
    ({ provider, model, text, usage, finishReason }) => ({ provider, model, text, usage, finishReason }));
  return { ...response, agent: opts.agent, prompt: opts.prompt };
}
