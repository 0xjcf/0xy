import test from 'node:test';
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from '../db/index.ts';

test('project Pi extension delegates to a fresh worker and returns its traced handoff', {
  skip: spawnSync('pi', ['--version']).status !== 0 && 'Pi CLI unavailable',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), '0xy-interactive-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const profile = join(dir,'profile');
  mkdirSync(profile);
  writeFileSync(join(profile,'models.json'), JSON.stringify({ providers: { omlx: {
    api:'openai-completions',baseUrl:'http://pi-fixture.invalid/v1',apiKey:'fixture',models:[{id:'Inkling-2-Mini-4bit'}],
  } } }));
  const dbPath = join(dir,'factory.db');
  function interact(delegateArgs,toolName='delegate_slice',expectFailure=false,mode='factory') {
    const p = spawnSync('pi', ['--mode','json','--offline','--approve','--no-session','--provider','omlx','--model','Inkling-2-Mini-4bit',JSON.stringify({delegateArgs,toolName})], {
      env:{...process.env,FACTORY_PI_MODE:mode,FACTORY_DB:dbPath,PI_CODING_AGENT_DIR:profile,NODE_OPTIONS:`--import=${import.meta.resolve('./pi-http-fixture.mjs')}`},
      encoding:'utf8', timeout:20000, maxBuffer:4_000_000,
    });
    assert.equal(p.status,0,p.stderr);
    const events = p.stdout.trim().split('\n').map(JSON.parse);
    const tool = events.find(e=>e.type==='tool_execution_end' && e.toolName===toolName);
    assert.ok(tool,`${p.stderr}\n${JSON.stringify(events.filter(e=>e.type==='message_end').map(e=>e.message.errorMessage))}`);
    const message = tool.result.content[0].text;
    if (expectFailure) { assert.ok(tool.isError); return message; }
    assert.ok(!tool.isError,message);
    assert.ok(events.some(e=>e.type==='message_end' && e.message.role==='assistant' && e.message.content.some(b=>b.text?.includes('workerResult'))));
    return { sessionId:events[0].id, result:JSON.parse(message) };
  }
  const { sessionId, result:plan } = interact({goal:'Import CSV inventory'},'plan_project');
  const db = openDb(dbPath);
  t.after(()=>db.close());
  const input = (trace, op) => JSON.parse(db.prepare('SELECT input FROM trace_spans WHERE trace_id=? AND operation=?').get(trace,op).input);
  assert.equal(input(plan.traceId,'pi.plan').parentSessionId,sessionId);
  assert.equal(input(plan.traceId,'pi.session').agent,'planner');
  assert.equal(input(plan.traceId,'pi.session').sliceId,undefined);
  const plannerPrompt = input(plan.traceId,'pi.session').systemPrompt;
  assert.ok(plannerPrompt.includes(plan.projectId));
  assert.match(plannerPrompt, /"tasks":\[/);
  assert.doesNotMatch(plannerPrompt, /\{\{/);
  assert.equal(db.prepare('select count(*) as n from runs').get().n,0);
  const [task] = plan.tasks;
  assert.match(task.brief,/Duplicate SKUs produce a validation error/);
  const [builder, reviewer] = task.slices;
  assert.ok(task.brief.includes('Scope and integration points'));
  assert.deepEqual(builder.checkIds,['duplicate-sku-row']);
  assert.equal(task.acceptance[0].argv,undefined);
  assert.deepEqual(reviewer.dependsOn,[builder.sliceId]);
  const result = interact({sliceId:builder.sliceId}).result;
  assert.equal(result.decision,'ready');
  const builderPrompt = input(result.traceId,'pi.session').systemPrompt;
  assert.ok(builderPrompt.includes(builder.sliceId));
  assert.match(builderPrompt, /800 characters/);
  assert.doesNotMatch(builderPrompt, /\{\{|builderRunId/);
  const packet = JSON.parse(input(result.traceId,'pi.session').prompt);
  assert.equal(packet.acceptance,undefined);
  assert.equal(packet.scope,'CSV import.');
  assert.deepEqual(packet.checks.map(c=>c.id),builder.checkIds);
  assert.match(interact({goal:'disconnected tester fixture',projectId:plan.projectId},'plan_project',true), /needs an assigned tester/);
  assert.match(interact({goal:'unverified executable fixture',projectId:plan.projectId},'plan_project',true), /needs an assigned tester/);
  const next = interact({sliceId:reviewer.sliceId}).result;
  assert.match(input(next.traceId,'pi.session').systemPrompt, /"revise".*"builderRunId"/);
  assert.equal(input(next.traceId,'slice').upstreamRunIds[0],result.runId);
  const invalid = interact({goal:'invalid fixture',projectId:plan.projectId},'plan_project',true);
  assert.match(invalid, /dependency/);
  const failedTrace = invalid.match(/Planning failed \(trace ([a-f0-9-]+)\)/)?.[1];
  assert.equal(input(failedTrace, 'pi.plan').goal, 'invalid fixture');
  assert.match(interact({goal:'unassigned fixture',projectId:plan.projectId},'plan_project',true),/check missing/);
  assert.match(interact({goal:'missing file fixture',projectId:plan.projectId},'plan_project',true),/missing-input/);
  assert.equal(db.prepare('select count(*) as n from tasks').get().n,1);
  assert.equal(db.prepare('select count(*) as n from slices').get().n,2);
  const clarification = interact({goal:'ambiguous fixture',projectId:plan.projectId},'plan_project').result;
  assert.ok(clarification.question);
  assert.deepEqual(clarification.tasks,[]);
  const repeat = interact({sliceId:next.sliceId}).result;
  assert.equal(repeat.sliceId,next.sliceId);
  assert.notEqual(repeat.runId,next.runId);
  const partial = interact({goal:'partial evidence fixture',projectId:plan.projectId},'plan_project').result;
  const verification = partial.tasks[0].slices[0];
  assert.match(interact({sliceId:verification.sliceId},'delegate_slice',true), /Missing execution evidence for second/);
  assert.equal(db.prepare('select status from slices where id=?').get(verification.sliceId).status, 'blocked');
  const scopedPlan = interact({goal:'bounded exploration fixture',projectId:plan.projectId},'plan_project').result;
  const requests = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='pi.request' ORDER BY rowid")
    .all(scopedPlan.traceId).map(r => JSON.parse(r.input));
  assert.ok(requests.length > 1 && requests.length <= 4);
  assert.ok(requests.at(-1).finalization);
  const taskId = scopedPlan.tasks[0].taskId;
  const wholeTask = interact({taskId},'run_task');
  assert.equal(wholeTask.result.dispatched, 2);
  assert.equal(wholeTask.result.taskStatus, 'review');
  assert.equal(input(wholeTask.result.traceId, 'pi.route').parentSessionId, wholeTask.sessionId);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM trace_spans WHERE trace_id=? AND operation='handoff'").get(wholeTask.result.traceId).n, 2);
  assert.equal(interact({taskId},'run_task').result.dispatched, 0);

  const inspected = interact({traceId:wholeTask.result.traceId,baselineId:next.traceId},'inspect_trace').result;
  assert.ok(inspected.current.groups.some(g => g.role === 'builder' && g.firstPassVerdicts.includes('ready')));
  const review = inspected.comparisons.find(g => g.role === 'reviewer');
  assert.equal(review.delta.outputTokens,0);
  assert.deepEqual(interact({taskId},'task_status').result.slices.map(s=>s.status), ['review','review']);
  assert.ok(interact({taskId}, 'task_status', false, 'general').result.slices.length);
  for (let i=0; i<12; i++) {
    db.prepare('INSERT INTO tasks(id,project_id,title,description) VALUES(?,?,?,?)')
      .run(`backlog-${i}`, plan.projectId, `Large task ${i}`, 'large sibling scope '.repeat(3000));
  }
  const lookedUp = interact({goal:'backlog lookup fixture',projectId:plan.projectId},'plan_project').result;
  assert.ok(lookedUp.tasks.length);
  const plannerPacket = JSON.parse(input(lookedUp.traceId, 'pi.session').prompt);
  assert.equal(plannerPacket.existingTasks.length,10);
  assert.ok(plannerPacket.taskCount > 10);
  assert.ok(Buffer.byteLength(JSON.stringify(plannerPacket)) < 8000);

});

test('Pi sends the worker widget real request and usage metrics', {
  skip: spawnSync('pi', ['--version']).status !== 0 && 'Pi CLI unavailable', timeout: 20000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), '0xy-pi-widget-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const path = join(dir, 'factory.db');
  writeFileSync(join(dir, 'models.json'), JSON.stringify({providers:{omlx:{api:'openai-completions',
    baseUrl:'http://pi-fixture.invalid/v1', apiKey:'fixture', models:[{id:'Inkling-2-Mini-4bit', contextWindow:64000, maxTokens:4096}]}}}));
  const child = spawn('pi', ['--mode','rpc','--offline','--approve','--no-session','--provider','omlx','--model','Inkling-2-Mini-4bit'], {
    env:{...process.env, FACTORY_DB:path, PI_CODING_AGENT_DIR:dir, NODE_OPTIONS:`--import=${import.meta.resolve('./pi-http-fixture.mjs')}`},
    stdio:['pipe','pipe','inherit'],
  });
  t.after(() => child.kill());
  const widgets = [];
  child.stdin.write(`${JSON.stringify({type:'prompt',message:JSON.stringify({toolName:'plan_project',delegateArgs:{goal:'Import CSV inventory'}})})}\n`);
  for await (const line of createInterface({input:child.stdout})) {
    const event = JSON.parse(line);
    if (event.method === 'setWidget' && event.widgetLines) widgets.push(event.widgetLines.join('\n'));
    if (event.type === 'agent_end') break;
  }
  const last = widgets.at(-1);
  assert.ok(last, 'worker widget missing');
  assert.match(last, /planner .*Finished/);
  assert.match(last, /omlx\/Inkling-2-Mini-4bit .*95\/64,000/);
  assert.match(last, /Request [\d.]+\/24 KiB .*Output 15\/2,048 .*Requests 1\/12 .*\/180s/);
  assert.match(last, /Tools +read +find +grep +ls/);
  const db = openDb(path);
  try {
    const row = db.prepare("SELECT input FROM trace_spans WHERE operation='pi.request'").get();
    assert.ok(JSON.parse(row.input).bytes > 0);
  } finally { db.close(); }
});
