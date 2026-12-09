import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDb, migrate } from '../db/index.ts';
import { createOrchestratorTools } from '../agents/orchestrator/tools.ts';

test('Pi routes scoped handoffs and repeats only affected slices', { skip: spawnSync('pi', ['--version']).status !== 0 && 'Pi CLI unavailable' }, t => {
  const cwd = mkdtempSync(join(tmpdir(), '0xy-chain-test-'));
  const path = join(cwd,'fixture.db');
  const db = openDb(path);
  t.after(() => { db.close(); rmSync(cwd,{recursive:true, force:true}); });
  migrate(db);
  const profile = join(cwd,'profile');
  mkdirSync(profile);
  writeFileSync(join(profile,'models.json'), JSON.stringify({ providers: { omlx:{
    api:'openai-completions', baseUrl:'http://pi-fixture.invalid/v1', apiKey:'fixture', models:[{id:'Inkling-2-Mini-4bit'}],
  } } }));
  writeFileSync(join(cwd,'marker.txt'),'marker '.repeat(4000));
  const tools = createOrchestratorTools(db);
  const project = tools.createProject({name:'fixture', workspace:cwd});
  const task = tools.createTask({projectId:project.id,title:'two work streams'});
  const slice = (agent,title,dependsOn=[]) => tools.createSlice({taskId:task.id,agent,title,dependsOn});
  const a = slice('builder','build A'), b = slice('builder','build B');
  const check = slice('tester','test A',[a.id]);
  slice('reviewer','review A',[check.id]);
  const cli = (entry, ...args) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'),resolve(entry), ...args], {
    cwd, encoding:'utf8', timeout:60000,
    env:{...process.env, FACTORY_DB:path, FACTORY_EXECUTOR:'pi', PI_CODING_AGENT_DIR:profile,
      NODE_OPTIONS:`--import=${import.meta.resolve('./pi-http-fixture.mjs')}`},
  });
  const route = (...args) => cli('agents/orchestrator/runtime.ts', ...args);
  const early = route('run-slice',check.id);
  assert.equal(early.status,1);
  assert.match(early.stderr,/dependencies/);
  const first = route('run-slice',a.id);
  assert.equal(first.status,0, `${first.stderr}\n${JSON.stringify(db.prepare("select input from trace_spans where operation='pi.turn'").all())}`);
  const all = route('route',task.id);
  assert.equal(all.status,0,all.stderr);
  assert.equal(tools.listRuns(a.id).length,2);
  assert.equal(tools.listRuns(b.id).length,1);
  assert.equal(tools.listRuns(check.id).length,2);
  const events = op => db.prepare('select input from trace_spans where operation=? order by rowid').all(op).map(r=>JSON.parse(r.input));
  const sessions = events('pi.session');
  const builderSessions = sessions.filter(s=>s.agent==='builder');
  assert.equal(new Set(builderSessions.map(s=>s.instanceId)).size,3);
  for (const s of builderSessions) assert.ok(s.systemPrompt.includes(s.sliceId));
  assert.ok(builderSessions.find(s=>s.sliceId===b.id).systemPrompt.includes('build B'));
  const checks = sessions.filter(s=>s.agent==='tester').map(s=>JSON.parse(s.prompt));
  assert.deepEqual(checks.map(p=>p.upstream.map(h=>h.summary)), [['first marker A'],['fixed marker A']]);
  assert.equal(checks[0].project.id,project.id);
  assert.ok(sessions.some(s=>JSON.parse(s.prompt).feedback?.summary === 'A needs repair'));
  assert.equal(new Set(events('pi.start').map(e=>e.sessionId)).size,sessions.length);
  assert.equal(events('tool_execution_end').filter(e=>e.tool==='read' && !e.isError).length,2);
  assert.equal(tools.getTask(task.id).status,'review');
  assert.equal(route('route',task.id).status,0);
  assert.equal(tools.listRuns().length,sessions.length);
  const loop = tools.createTask({projectId:project.id,title:'repeated failure'});
  const builder = tools.createSlice({taskId:loop.id,agent:'builder',title:'build B'});
  tools.createSlice({taskId:loop.id,agent:'tester',title:'test A',description:'always revise',dependsOn:[builder.id]});
  const blocked = route('route',loop.id);
  assert.equal(blocked.status,1);
  assert.match(blocked.stderr,/Revision limit exhausted/);
  assert.equal(tools.listRuns(builder.id).length,3);
  assert.equal(route('route',loop.id).status,1);
  assert.equal(tools.listRuns(builder.id).length,3);
  const rehearsal = cli('runtime/eval.ts','--pi');
  assert.equal(rehearsal.status,0,rehearsal.stderr);
  const receipts = events('check.result');
  assert.deepEqual(receipts.map(r => [r.id, r.exitCode, r.passed]), [
    ['duplicate-sku-row', 1, false], ['duplicate-sku-row', 0, true],
  ]);
  assert.ok(receipts.every(r => r.toolCallId));
  const corrected = events('handoff').find(h => h.modelDecision === 'ready' && h.decision === 'revise');
  assert.deepEqual(corrected.evidence, [receipts[0]]);
  const repair = events('pi.session').find(s => JSON.parse(s.prompt).feedback?.runId === corrected.runId);
  assert.deepEqual(JSON.parse(repair.prompt).feedback.evidence, [receipts[0]]);
  assert.ok(events('tool_execution_start').some(e => e.tool === 'bash' && e.detail.includes('pwd')));
  const [labelCase, duplicateCase] = events('eval.case');
  assert.equal(labelCase.repeat, 1);
  assert.equal(duplicateCase.caseId, 'duplicate-sku-repair');
  assert.equal(labelCase.harnessSha256, duplicateCase.harnessSha256);
  assert.match(duplicateCase.harnessSha256, /^[a-f0-9]{64}$/);
  assert.ok(events('pi.config').every(e => e.outputCap > 0 && e.promptSha256.length === 64));
  assert.throws(()=>tools.createSlice({taskId:loop.id,agent:'reviewer',title:'bad edge',dependsOn:[a.id]}),/same task/);
});
