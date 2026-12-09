import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb, migrate } from '../db/index.ts';
import { createOrchestratorTools } from '../agents/orchestrator/tools.ts';
import { budgetFor } from '../runtime/budgets.ts';

test('direct local route correlates model calls, budgets, run IDs and failed slices', t => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-test-'));
  const path = join(dir, 'factory.db');
  const db = openDb(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
  migrate(db);
  migrate(db);
  const tools = createOrchestratorTools(db);
  const project = tools.createProject({ name: 'eval project' });
  const task = tools.createTask({ projectId: project.id, title: 'exercise route' });
  const slices = ['reply', 'simulate failure'].map(title => tools.createSlice({ taskId: task.id, agent: 'tester', title }));
  const env = { ...process.env, FACTORY_DB: path, FACTORY_EXECUTOR: 'direct', OMLX_BASE_URL: 'http://127.0.0.1:8000', OMLX_API_KEY: 'fixture', FACTORY_TESTER_MAX_TOKENS: '77' };
  delete env.FACTORY_PROVIDER;
  delete env.FACTORY_MODEL;
  const command = (...args) => spawnSync(process.execPath, ['--import', 'tsx', '--import', './tests/omlx-fixture.mjs', 'agents/orchestrator/runtime.ts', ...args], { env, encoding: 'utf8' });
  assert.equal(command('route', task.id).status, 1);
  assert.deepEqual(slices.map(s => tools.getSlice(s.id).status), ['review', 'blocked']);
  const root = JSON.parse(command('trace').stdout)[0];
  assert.equal(root.status, 'failed');
  const spans = JSON.parse(command('trace', root.trace_id).stdout);
  assert.equal(spans.length, 5);
  const model = spans.find(s => s.operation === 'model.call' && s.status === 'completed');
  assert.equal(model.input.maxTokens, 77);
  assert.equal(model.outcome.usage.completion_tokens, 2);
  assert.equal(model.outcome.finishReason, 'stop');
  const parent = spans.find(s => s.span_id === model.parent_id);
  assert.equal(parent.parent_id, root.trace_id);
  assert.equal(tools.listRuns(slices[0].id)[0].id, parent.input.runId);
  assert.match(spans.find(s => s.operation === 'model.call' && s.status === 'failed').outcome.error, /503/);
});

test('invalid timeout fails before dispatch', () => {
  assert.throws(() => budgetFor('tester', NaN), /positive/);
});

test('standalone agent honors CLI overrides and records only the task as user input', t => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-direct-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'factory.db');
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'agents/builder/runtime.ts', 'write example', '--provider', 'mock', '--model', 'example'], {
    env: { ...process.env, FACTORY_DB: path, FACTORY_BUILDER_TIMEOUT_MS: '91000' }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const db = openDb(path);
  try {
    const row = db.prepare('SELECT * FROM trace_spans').get();
    assert.equal(row.parent_id, null);
    assert.equal(row.status, 'completed');
    const input = JSON.parse(row.input);
    assert.equal(input.prompt, 'write example');
    assert.equal(input.model, 'example');
    assert.equal(input.provider, 'mock');
    assert.equal(input.timeoutMs, 91000);
    assert.equal(JSON.parse(row.outcome).model, 'mock-1');
  } finally {
    db.close();
  }
});
