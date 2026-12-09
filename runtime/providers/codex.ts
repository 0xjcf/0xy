import { spawn } from 'node:child_process';
import type { AgentProvider, AgentRequest, AgentResponse } from './types.js';

/**
 * Cloud provider: Codex CLI (headless). Spawns `codex exec` and captures stdout.
 * Requires the `codex` binary on PATH and an authenticated session.
 */
export class CodexProvider implements AgentProvider {
  readonly name = 'codex';
  readonly label = 'Codex (cloud CLI)';
  readonly kind = 'cloud' as const;

  async listModels(): Promise<string[]> {
    // Codex does not expose a model list over the CLI reliably; report the
    // default model so callers can override explicitly.
    return ['gpt-5-codex'];
  }

  async run(request: AgentRequest): Promise<AgentResponse> {
    const model = request.model ?? 'gpt-5-codex';
    const args = ['exec', '--skip-git-repo-check', '--full-auto'];
    if (request.model) args.push('--model', model);
    args.push(request.prompt);

    const text = await new Promise<string>((resolve, reject) => {
      const child = spawn('codex', args, {
        env: { ...process.env, CODEX_PROMPT_APPEND: request.systemPrompt },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`codex exec timed out after ${request.timeoutMs ?? 300_000}ms`));
      }, request.timeoutMs ?? 300_000);
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', (e) => { clearTimeout(timer); reject(new Error(`codex spawn failed: ${e.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new Error(`codex exec exited ${code}: ${err.slice(0, 2000)}`));
      });
    });

    return { text, provider: this.name, model };
  }
}
