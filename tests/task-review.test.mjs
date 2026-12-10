import assert from 'node:assert/strict';
import test from 'node:test';
import register from '../.pi/extensions/delegate.ts';
import { realpathSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb, migrate } from '../db/index.ts';
import { createProject, createSlice, createTask, createRun } from '../db/queries.ts';
import { amendTask, readTaskStatus, renderBrief } from '../runtime/pi/task-review.ts';

test('approved amendment updates pending plan in place and rolls back invalid or stale edits', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  t.after(() => db.close());
  const caller = { cwd: process.cwd(), sessionId: 'review', toolCallId: 'tool-a' };
  const project = createProject(db, {
    name: 'Workflow',
    description: 'Circles represent inputs.',
    workspace: caller.cwd,
  });
  const brief = {
    outcome: 'Document workflow',
    currentState: 'Old example',
    scope: 'docs/',
    constraints: 'Markdown only',
  };
  const check = { id: 'shape', criterion: 'Has diagram' };
  const task = createTask(db, {
    projectId: project.id,
    title: 'Diagram',
    description: renderBrief(brief, [check]),
  });
  const doc = createSlice(db, {
    taskId: task.id,
    agent: 'documenter',
    title: 'Draw',
    description: 'Create diagram',
  });
  const judge = createSlice(db, { taskId: task.id, agent: 'reviewer', title: 'Check', dependsOn: [doc.id] });
  db.prepare('INSERT INTO task_checks VALUES (?,?,?,?)').run(task.id, check.id, check.criterion, null);
  for (const s of [doc, judge]) db.prepare('INSERT INTO slice_inputs VALUES (?,?,?)').run(s.id, '["shape"]', '[]');
  const read = () => readTaskStatus(db, caller, task.id, true);
  const old = await read();
  assert.equal(old.project.brief, project.description);
  assert.deepEqual(old.slices[1].checkIds, ['shape']);
  assert.ok(!old.slices[1].tools.includes('run_check'));
  const patch = {
    taskId: task.id,
    revision: old.revision,
    brief: { ...brief, currentState: 'README has an existing flowchart' },
    checks: [{ id: 'shape', criterion: 'Uses circles' }],
    slices: [{ sliceId: judge.id, assignment: 'Check circles against README', readFirst: ['README.md'] }],
  };
  const approve = async () => true;
  await assert.rejects(
    amendTask(db, caller, patch, async () => false),
    /not approved/,
  );
  await assert.rejects(amendTask(db, { ...caller, cwd: tmpdir() }, patch, approve), /Unknown task/);
  await assert.rejects(
    amendTask(db, caller, { ...patch, slices: [{ sliceId: doc.id, dependsOn: [judge.id] }] }, approve),
    /cycle/,
  );
  await assert.rejects(
    amendTask(
      db,
      caller,
      { ...patch, checks: [{ id: 'shape', criterion: 'Uses circles', argv: ['bash', '-c', 'true'] }] },
      approve,
    ),
    /Unsupported check/,
  );
  assert.equal((await read()).revision, old.revision);
  const saved = await amendTask(db, caller, patch, approve);
  assert.equal(saved.taskId, task.id);
  assert.deepEqual(
    saved.slices.map((s) => s.sliceId),
    [doc.id, judge.id],
  );
  assert.deepEqual(saved.slices[1].dependsOn, [doc.id]);
  assert.deepEqual(saved.slices[1].readFirst, ['README.md']);
  assert.match(saved.brief, /README has an existing flowchart/);
  assert.match(saved.brief, /\[shape\] Uses circles/);
  assert.equal(saved.context.constraints, 'Markdown only');
  assert.equal(db.prepare('select count(*) n from runs').get().n, 0);
  const audit = JSON.parse(
    db.prepare("select input from trace_spans where trace_id=? and operation='task.amended'").get(saved.traceId)
      .input,
  );
  assert.equal(audit.before.revision, old.revision);
  assert.equal(audit.revision, saved.revision);
  await assert.rejects(amendTask(db, caller, patch, approve), /plan changed/);
  await assert.rejects(
    amendTask(db, caller, { ...patch, revision: saved.revision }, async () => {
      createRun(db, { sliceId: doc.id, agent: 'documenter', provider: 'mock' });
      return true;
    }),
    /no dispatched runs/,
  );
});

test('workflow verifier parses Mermaid in a closed Markdown fence under Node permissions', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), '0xy-mermaid-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'docs'));
  function check(source) {
    writeFileSync(join(cwd, 'docs/workflow.md'), source);
    return spawnSync(
      process.execPath,
      [
        '--experimental-permission',
        `--allow-fs-read=${process.cwd()}`,
        `--allow-fs-read=${realpathSync(cwd)}`,
        resolve('.pi/checks/workflow-diagram.mjs'),
      ],
      { cwd, env: {}, encoding: 'utf8', timeout: 30000 },
    );
  }
  const valid = check(
    ['```mermaid', 'flowchart TD', ' A(("Input")) --> B["Task"] --> C{"Ready?"}', '```'].join('\n'),
  );
  assert.equal(valid.status, 0, valid.stderr);
  for (const source of [
    'just text',
    '```mermaid\nflowchart TD\nA --> B',
    '```mermaid\nflowchart TD\nA --> {\n```',
    '```mermaid\nsequenceDiagram\n A->>B: hi\n```',
  ])
    assert.equal(check(source).status, 1);
});

test('interactive amendment tool shows the exact edit and requires the user’s answer', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), '0xy-amend-confirm-'));
  const dbPath = join(directory, 'factory.db');
  const db = openDb(dbPath);
  migrate(db);
  const previous = process.env.FACTORY_DB;
  process.env.FACTORY_DB = dbPath;
  t.after(() => {
    if (previous === undefined) delete process.env.FACTORY_DB;
    else process.env.FACTORY_DB = previous;
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = createProject(db, { name: 'Review', workspace: directory });
  const task = createTask(db, { projectId: project.id, title: 'Draft' });
  const doc = createSlice(db, { taskId: task.id, agent: 'documenter', title: 'Write' });
  const caller = { cwd: directory, sessionId: 'pi-review-test', toolCallId: 'read' };
  const review = await readTaskStatus(db, caller, task.id, true);
  const input = {
    taskId: task.id,
    revision: review.revision,
    slices: [{ sliceId: doc.id, assignment: 'Use circles for inputs.' }],
  };
  const tools = new Map();
  register({
    on() {},
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
  });
  const amend = tools.get('amend_task');
  let approved = false,
    prompts = 0;
  const ctx = {
    cwd: directory,
    sessionManager: { getSessionId: () => caller.sessionId },
    hasUI: true,
    ui: {
      async confirm(title, message) {
        prompts++;
        assert.ok(title.includes(task.id));
        assert.deepEqual(JSON.parse(message), { slices: input.slices });
        return approved;
      },
    },
  };
  await assert.rejects(amend.execute('one', input, undefined, undefined, ctx), /not approved.*trace/);
  approved = true;
  const result = await amend.execute('two', input, undefined, undefined, ctx);
  assert.equal(prompts, 2);
  assert.equal(result.details.slices[0].assignment, input.slices[0].assignment);
  assert.equal(result.details.slices[0].sliceId, doc.id);
  assert.equal(result.details.status, 'pending');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM runs').get().n, 0);
});
