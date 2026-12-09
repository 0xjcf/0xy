import type { AgentProvider, AgentRequest, AgentResponse } from './types.js';

/** Deterministic provider for tests and offline development. */
export class MockProvider implements AgentProvider {
  readonly name = 'mock';
  readonly label = 'Mock (offline)';
  readonly kind = 'local' as const;

  async listModels(): Promise<string[]> {
    return ['mock-1'];
  }

  async run(request: AgentRequest): Promise<AgentResponse> {
    return {
      text: `[mock] ${request.agent} processed ${request.prompt.length} chars of input`,
      provider: this.name,
      model: 'mock-1',
    };
  }
}
