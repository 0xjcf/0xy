/** Shared provider contract for headless agent invocation. */

export type ProviderKind = 'local' | 'cloud';

export interface AgentRequest {
  agent: string;
  systemPrompt: string;
  prompt: string;
  model?: string | undefined;
  maxTokens?: number;
  timeoutMs?: number | undefined;
}

export interface AgentResponse {
  text: string;
  provider: string;
  model?: string | undefined;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
  finishReason?: string | undefined;
  raw?: unknown;
}

export interface AgentProvider {
  readonly name: string;
  readonly label: string;
  readonly kind: ProviderKind;
  listModels(): Promise<string[]>;
  run(request: AgentRequest): Promise<AgentResponse>;
}
