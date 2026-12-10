import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_MODEL, ROOT } from '../config.js';

export function promptTemplateHash(agent: string) {
  const hash = createHash('sha256');
  const parts = agent === 'planner' ? ['project-context','plan-output','plan-final'] : ['slice-context','slice-output'];
  for (const path of [`agents/${agent}/system-prompt.md`, ...parts.map(part => `agents/templates/${part}.md`)]) {
    hash.update(readFileSync(join(ROOT, path))).update('\0');
  }
  return hash.digest('hex');
}

export function harnessHash() {
  const hash = createHash('sha256');
  const files = ['pnpm-lock.yaml', 'runtime/eval.ts', 'runtime/agent-runner.ts', 'runtime/providers/omlx.ts', 'runtime/config.ts',
    'db/schema.sql', 'runtime/pi/session.ts', 'runtime/pi/plan.ts', 'runtime/pi/inputs.ts', 'runtime/pi/limits.mjs', 'runtime/pi/plan-format.mjs','runtime/pi/workflow-diagram.mjs','runtime/pi/workflow-review.mjs','runtime/pi/review-specialists.ts','runtime/pi/document-evidence.mjs', 'runtime/pi/turns.ts',
    'runtime/pi/check-run.ts','runtime/pi/check-tool.mjs', 'runtime/pi/check-policy.mjs', 'runtime/pi/permissions.mjs', 'runtime/pi/roles.ts', 'runtime/prompts.ts', 'runtime/budgets.ts', 'runtime/pi/eval.ts',
    '.pi/templates/workflow.json','runtime/pi/route-policy.ts','runtime/pi/route.ts','runtime/pi/findings.ts', ...['planner','builder','tester','reviewer','documenter'].map(role => `agents/${role}/system-prompt.md`),
    ...['workflow-specialist-output','workflow-review-output','workflow-lifecycle','workflow-repair-acceptance','workflow-review','workflow-diagram','brief-spec','slice-output','plan-output','plan-final','task-brief','project-context','slice-context'].map(name => `agents/templates/${name}.md`)];
  for (const file of files) hash.update(file).update('\0').update(readFileSync(join(ROOT, file))).update('\0');
  return hash.digest('hex');
}

export function localInferenceConfig(baseUrl: string, model = LOCAL_MODEL) {
  try {
    if (!['localhost','127.0.0.1','[::1]'].includes(new URL(baseUrl).hostname)) return null;
    const settings = JSON.parse(readFileSync(join(homedir(), '.omlx/model_settings.json'), 'utf8')).models?.[model];
    if (!settings) return null;
    return {engine: settings.external_engine ?? null, contextWindow: settings.max_context_window ?? null,
      mtpEnabled: settings.mtp_enabled ?? null};
  } catch {
    return null;
  }
}
