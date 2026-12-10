import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.js';

export type PromptValues = Readonly<Record<string, string | number>>;

/** Resolve named slots once. Text supplied by a caller is always literal. */
export function renderPrompt(source: string, values: PromptValues): string {
  return source.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}|\{\{/g, (match, name: string | undefined) => {
    if (!name) throw new Error('Malformed prompt slot. Use {{name}}.');
    if (!Object.hasOwn(values, name)) throw new Error(`Missing prompt value ${match}`);
    const value = values[name];
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`Invalid prompt value ${match}`);
    return String(value);
  });
}

export function renderPart(part: 'workflow-specialist-output' | 'workflow-review-output' | 'workflow-lifecycle' | 'workflow-repair-acceptance' | 'workflow-review' | 'workflow-diagram' | 'brief-spec' | 'plan-final' | 'plan-output' | 'project-context' | 'slice-context' | 'slice-output' | 'task-brief', values: PromptValues) {
  return renderPrompt(readFileSync(join(ROOT, 'agents', 'templates', `${part}.md`), 'utf8').trim(), values);
}

export function loadSystemPrompt(agent: string, values: PromptValues = {}): string {
  if (!/^[a-z][a-z0-9_-]*$/.test(agent)) throw new Error(`Invalid agent name: ${agent}`);
  const source = readFileSync(join(ROOT, 'agents', agent, 'system-prompt.md'), 'utf8');
  return renderPrompt(source, {
    role: agent,
    scope: 'Use the current request as your assignment.',
    tools: 'Use only tools supplied by the caller.',
    output_contract: 'Follow the requested answer format. Ground any claims about completed work in observed evidence.',
    ...values,
  });
}
