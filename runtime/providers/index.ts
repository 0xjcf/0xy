import { OllamaProvider } from './ollama.js';
import { OmlxProvider } from './omlx.js';
import { CodexProvider } from './codex.js';
import { OpenAiProvider } from './openai.js';
import { MockProvider } from './mock.js';
import type { AgentProvider } from './types.js';

export type { AgentProvider, AgentRequest, AgentResponse, ProviderKind } from './types.js';

export const PROVIDERS: Record<string, () => AgentProvider> = {
  ollama: () => new OllamaProvider(),
  omlx: () => new OmlxProvider(),
  codex: () => new CodexProvider(),
  openai: () => new OpenAiProvider(),
  mock: () => new MockProvider(),
};

export function getProvider(name: string): AgentProvider {
  const factory = PROVIDERS[name];
  if (!factory) throw new Error(`unknown provider "${name}". Available: ${Object.keys(PROVIDERS).join(', ')}`);
  return factory();
}

export function listProviderNames(): string[] {
  return Object.keys(PROVIDERS);
}
