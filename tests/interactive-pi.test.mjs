import test from 'node:test';
import { visibleWidth } from '@earendil-works/pi-tui';
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import register from '../.pi/extensions/delegate.ts';
import { openDb } from '../db/index.ts';

function renderRow(name, result, expanded, isPartial = false) {
  const tools = new Map();
  register({on() {}, registerTool(tool) { tools.set(tool.name,tool); }});
  const row = tools.get(name).renderResult(result, {expanded,isPartial}, {fg:(_color,text) => text},
    {cwd:process.cwd(), keyHint:() => 'Ctrl+O to expand'});
  return row.render(110).join('\n');
}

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
    if (expectFailure) {
      assert.ok(tool.isError);
      if (toolName === 'plan_project') {
        assert.match(message, /No tasks were saved by this call/);
        assert.doesNotMatch(message, /\nT\d+ /);
      }
      if (delegateArgs.goal === 'tool-shaped answer fixture') {
        const collapsed = renderRow(toolName, tool.result, false);
        assert.match(collapsed, /Worker call failed/);
        assert.match(collapsed, /5 turns · 3 tool calls · 1 failed/);
        const expanded = renderRow(toolName, tool.result, true);
        assert.match(expanded, /T1 +read projectBrief failed/);
        assert.match(expanded, /T4 +Returned an unexecuted read request/);
        assert.match(expanded, /Requests 5\/12/);
      }
      if (delegateArgs.goal === 'text tool fixture') {
        const retry = events.filter(e => e.type === 'tool_execution_end' && e.toolName === toolName)[1];
        assert.ok(retry?.isError);
        assert.ok(retry.result.content[0].text.includes(message));
      }
      return message;
    }
    assert.ok(!tool.isError,message);
    assert.ok(events.some(e=>e.type==='message_end' && e.message.role==='assistant' && e.message.content.some(b=>b.text?.includes('workerResult'))));
    return { sessionId:events[0].id, result:JSON.parse(message), toolResult:tool.result };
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
  const savedReview = interact({taskId:task.taskId,includeBrief:true},'task_status');
  assert.equal(savedReview.result.brief, task.brief);
  assert.deepEqual(savedReview.result.acceptance,task.acceptance);
  assert.deepEqual(savedReview.result.slices[0].checkIds,task.slices[0].checkIds);
  assert.equal(savedReview.result.project.id,plan.projectId);
  const reviewTrace = interact({traceId:savedReview.result.traceId},'inspect_trace').result.review;
  assert.equal(reviewTrace.parentSessionId,savedReview.sessionId);
  assert.ok(reviewTrace.toolMs >= 0);
  assert.ok(reviewTrace.responses.some(r => r.outputTokens > 0 && r.stopReason === 'stop'));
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
  assert.match(interact({goal:'unapproved recipe fixture',projectId:plan.projectId},'plan_project',true), /Unsupported check recipe/);
  const next = interact({sliceId:reviewer.sliceId}).result;
  assert.match(input(next.traceId,'pi.session').systemPrompt, /"revise".*"writerRunId"/);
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
  const historical = interact({traceId:'latest',view:'turns'},'inspect_trace');
  const missing = interact({traceId:'x'},'inspect_trace',true);
  assert.match(missing, /Unknown trace x/);
  assert.ok(missing.includes(clarification.traceId));
  assert.equal(interact({view:'turns'},'inspect_trace').result.traceId,clarification.traceId);
  assert.equal(historical.result.traceId,clarification.traceId);
  assert.equal(historical.result.turns.at(-1).correction,'clarification');
  assert.equal(historical.result.turns.length,2);
  assert.match(renderRow('inspect_trace', historical.toolResult, false), /Needs clarification/);
  assert.match(renderRow('inspect_trace', historical.toolResult, true), /Project brief/);
  assert.match(renderRow('inspect_trace', historical.toolResult, true), /T1 +Drafted a clarification question/);
  assert.deepEqual(clarification.tasks,[]);
  const repeat = interact({sliceId:next.sliceId}).result;
  assert.equal(repeat.sliceId,next.sliceId);
  assert.notEqual(repeat.runId,next.runId);
  const partial = interact({goal:'partial evidence fixture',projectId:plan.projectId},'plan_project').result;
  const verification = partial.tasks[0].slices[0];
  const checked = interact({sliceId:verification.sliceId},'delegate_slice').result;
  assert.equal(checked.executor,'checks');
  assert.deepEqual(checked.evidence.map(r=>[r.id,r.passed]),[['first',true],['second',true]]);
  assert.match(interact({sliceId:verification.sliceId,lifecyclePrefixTrial:true},'delegate_slice',true),
    /single workflow reviewer slice/);
  assert.equal(db.prepare('select status from slices where id=?').get(verification.sliceId).status, 'review');
  const scopedPlan = interact({goal:'bounded exploration fixture',projectId:plan.projectId},'plan_project').result;
  const requests = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='pi.request' ORDER BY rowid")
    .all(scopedPlan.traceId).map(r => JSON.parse(r.input));
  assert.ok(requests.length > 1 && requests.length <= 4);
  assert.ok(requests.at(-1).finalization);
  const leaked = interact({goal:'text tool fixture',projectId:plan.projectId},'plan_project',true);
  assert.match(leaked, /turn 5 returned 1 tool request.*as text/);
  const traceId = leaked.match(/trace ([a-f0-9-]+)/)[1];
  const detail = interact({traceId, view:'turns'},'inspect_trace').result;
  assert.deepEqual(detail.turns.map(t => t.turn), [1,2,3,4,5]);
  assert.equal(detail.turns[0].tools[0].status, 'ok');
  assert.ok(detail.turns[0].tools[0].observation);
  assert.equal(detail.turns[3].contextTokens,95);
  assert.equal(detail.turns[3].finalization,true);
  assert.match(detail.turns[3].phase, /as text/);
  assert.deepEqual(detail.turns[3].tools, []);
  assert.equal(db.prepare("SELECT count(*) n FROM trace_spans WHERE operation='pi.plan' AND json_extract(input,'$.goal')='rephrased retry'").get().n,0);
  assert.match(interact({goal:'tool-shaped answer fixture',projectId:plan.projectId},'plan_project',true), /unexecuted read request/);
  const rejected = interact({view:'turns'},'inspect_trace').result;
  assert.match(rejected.turns.at(-1).phase,/unexecuted read request/);
  assert.equal(rejected.turns.at(-1).tools.length,0);
  const healed = interact({goal:'length recovery fixture',projectId:plan.projectId},'plan_project').result;
  assert.equal(healed.tasks.length,1);
  const healing = interact({traceId:healed.traceId},'inspect_trace').result.groups[0];
  assert.deepEqual(healing.plannerCorrections,[{reason:'length',outcome:'planned'}]);
  assert.deepEqual(healing.firstPassVerdicts,['needed_correction:length']);
  const adapted = interact({goal:'bounded exploration fixture',projectId:plan.projectId},'plan_project').result;
  assert.equal(JSON.parse(input(adapted.traceId,'pi.session').prompt).priorRecovery.traceId,healed.traceId);
  const repairedRequests = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='pi.request' ORDER BY rowid").all(healed.traceId).map(row => JSON.parse(row.input));
  assert.deepEqual(repairedRequests.slice(-2).map(request => request.outputCap),[1209,512]);
  assert.equal(healing.outputTokens,76+190+61+1209+15);
  assert.equal(healing.attempts,1);
  const adaptedRequests = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='pi.request' ORDER BY rowid DESC LIMIT 1").get(adapted.traceId);
  assert.equal(JSON.parse(adaptedRequests.input).finalization.priorTraceId,healed.traceId);
  const grounded = interact({goal:'grounded clarification fixture',projectId:plan.projectId},'plan_project').result;
  assert.equal(grounded.tasks.length,1);
  const groundedTrace = interact({traceId:grounded.traceId,view:'turns'},'inspect_trace').result;
  assert.deepEqual(groundedTrace.turns.map(t=>t.correction ?? null),[null,'clarification']);
  const taskId = scopedPlan.tasks[0].taskId;
  const wholeTask = interact({taskId},'run_task');
  assert.equal(wholeTask.result.dispatched, 2);
  assert.deepEqual(wholeTask.result.report.attempts.map(a=>a.role),['builder','reviewer']);
  assert.equal(wholeTask.result.report.attempts[1].handoff.decision,'ready');
  assert.equal(wholeTask.result.workers,undefined);
  assert.deepEqual(wholeTask.toolResult.details.workers.map(w => w.role),['builder','reviewer']);
  const routeText = renderRow('run_task', wholeTask.toolResult, true);
  for (const worker of wholeTask.toolResult.details.workers) assert.ok(routeText.includes(worker.instanceId));
  assert.match(routeText,/Checks · duplicate-sku-row/);
  assert.match(routeText,/Upstream · run_/);
  assert.equal(wholeTask.result.taskStatus, 'review');
  assert.equal(input(wholeTask.result.traceId, 'pi.route').parentSessionId, wholeTask.sessionId);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM trace_spans WHERE trace_id=? AND operation='handoff'").get(wholeTask.result.traceId).n, 2);
  assert.equal(interact({taskId},'run_task').result.dispatched, 0);

  const workers = interact({traceId:wholeTask.result.traceId,view:'turns'},'inspect_trace').result.workers;
  const selected = interact({traceId:wholeTask.result.traceId,view:'turns', instanceId:workers[1].instanceId},'inspect_trace').result;
  assert.equal(selected.instanceId,workers[1].instanceId);
  assert.deepEqual(selected.projection.upstreamRuns,[workers[0].instanceId]);
  assert.equal(selected.handoff.decision,'ready');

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
  const recovered = interact({goal:'coordinator recovery fixture',projectId:plan.projectId},'plan_project');
  assert.equal(recovered.result.tasks.length,1);
  assert.ok(recovered.result.tasks[0].slices.every(slice => !db.prepare('SELECT id FROM runs WHERE slice_id=?').get(slice.sliceId)));
  const lookedUp = interact({goal:'backlog lookup fixture',projectId:plan.projectId},'plan_project').result;
  assert.ok(lookedUp.tasks.length);
  const plannerPacket = JSON.parse(input(lookedUp.traceId, 'pi.session').prompt);
  assert.equal(plannerPacket.existingTasks.length,10);
  for (const task of plannerPacket.existingTasks) assert.equal(task.status, db.prepare('SELECT status FROM tasks WHERE id=?').get(task.id).status);
  assert.ok(plannerPacket.taskCount > 10);
  assert.ok(Buffer.byteLength(JSON.stringify(plannerPacket)) < 8000);

});

test('Pi streams expandable worker rows and clears the live footer', {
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
  const partials = [];
  const statuses = [];
  let visible = false;
  let result;
  function prompt(goal) {
    child.stdin.write(`${JSON.stringify({type:'prompt',message:JSON.stringify({toolName:'plan_project',delegateArgs:{goal}})})}\n`);
  }
  let promptsFinished = 0;
  prompt('text tool fixture');
  for await (const line of createInterface({input:child.stdout})) {
    const event = JSON.parse(line);
    if (event.method === 'setStatus') {
      visible = Boolean(event.statusText);
      if (visible) statuses.push(event.statusText);
    }
    if (event.type === 'tool_execution_update' && event.partialResult?.details?.live) {
      partials.push(event.partialResult);
    }
    if (event.type === 'tool_execution_end' && event.toolName === 'plan_project') result = event.result;
    if (event.type === 'agent_settled') {
      assert.equal(visible,false);
      if (++promptsFinished === 2) break;
      assert.match(renderRow('plan_project',partials.at(-1),false,true), /T5 +Returned 1 tool request as text \(format retry\)/);
      prompt('bounded exploration fixture');
    }
  }
  assert.ok(statuses.some(text => /planner T4 .*\/180s/.test(text)));
  const last = renderRow('plan_project',partials.at(-1),true,true);
  assert.match(renderRow('plan_project', result, false), /Planned · 1 task · 2 slices/);
  assert.match(renderRow('plan_project', result, true), /Detect duplicates/);
  assert.match(renderRow('plan_project', result, true), /T4 +Returned a plan for validation/);
  assert.match(last, /omlx\/Inkling-2-Mini-4bit[\s\S]*Context \(last turn\) 95\/64,000/);
  assert.match(last, /Request size [\d.]+\/24 KiB +Output 60\/2,048 tokens +Requests 4\/12/);
  assert.match(last, /T1 +ls .*ok/);
  assert.match(last, /T4 +Returned a plan for validation/);
  assert.match(last, /Tools +read +find +grep +ls/);
  const db = openDb(path);
  try {
    const request = db.prepare("SELECT input FROM trace_spans WHERE operation='pi.session' ORDER BY rowid DESC LIMIT 1").get();
    const packet = JSON.parse(JSON.parse(request.input).prompt);
    assert.equal(JSON.parse(packet.userRequest).delegateArgs.goal, 'bounded exploration fixture');
    const row = db.prepare("SELECT input FROM trace_spans WHERE operation='pi.request'").get();
    assert.ok(JSON.parse(row.input).bytes > 0);
  } finally { db.close(); }
});

test('planner row shows the active correction before its history at narrow widths', async () => {
  const {liveWorker} = await import('../runtime/pi/presentation.ts');
  const {workerTurn, recordTool, recordResponse} = await import('../runtime/pi/turns.ts');
  const tools = new Map();
  register({on() {}, registerTool(tool) { tools.set(tool.name,tool); }});
  const renderer = tools.get('plan_project');
  const theme = {fg:(_color, text) => text};
  const ctx = {cwd:process.cwd(),keyHint:() => 'Ctrl+O for details'};
  const turns = [];
  recordTool(workerTurn(turns,1),'a','grep',{path:'.',pattern:'pipeline|workflow'},'ok');
  recordTool(workerTurn(turns,2),'b','read',{path:'README.md'},'ok');
  recordTool(workerTurn(turns,3),'c','read',{path:'README.md',offset:80},'ok');
  recordResponse(workerTurn(turns,4),'stop','{"question":"Which workflow?"}',undefined,'planner');
  workerTurn(turns,5).correction = 'clarification';
  const goal = 'Create the docs/ workflow diagram only. '.repeat(14);
  const live = liveWorker({agent:'planner',instanceId:'ddfe57a5',assignment:goal,activity:'Correcting plan',turns,
    model:'Inkling-2-Mini-4bit',tools:'read,find,grep,ls',contextWindow:64000,lastTurnTokens:3508,requests:5,maxRequests:12,
    outputTokens:240,outputBudget:2048,requestBytes:22528,maxRequestBytes:24576},ctx.cwd);
  for (const width of [40,80,120]) {
    const header = renderer.renderCall({goal},theme,ctx).render(width);
    assert.equal(header.length,1);
    assert.ok(visibleWidth(header[0]) <= width);
    const render = expanded => renderer.renderResult({details:{live},content:[]},{expanded,isPartial:true},theme,ctx)
      .render(width).join('\n').replace(/\s+/g,' ');
    const compact = render(false);
    assert.match(compact,/Planner T5 Checking whether the project brief answers the question/);
    assert.match(compact,/Request size 22.0\/24 KiB · near limit/);
    assert.doesNotMatch(compact,/Earlier turns|README|Output|Create the docs/);
    const expanded = render(true);
    assert.ok(expanded.indexOf('T5') < expanded.indexOf('Earlier turns'));
    assert.match(expanded,/T1 grep . \(pipeline\|workflow\) ok/);
    assert.match(expanded,/T3 read README.md \(from line 80\) ok/);
    assert.match(expanded,/T4 Drafted a clarification question/);
    assert.equal(expanded.match(/T5/g).length,1);
  }
});

test('subagent rows color individual result labels in the live, completed and trace panels', async () => {
  const { liveWorker, workerDisplay } = await import('../runtime/pi/presentation.ts');
  const { workerTurn, recordTool } = await import('../runtime/pi/turns.ts');
  const turns = [];
  const mixed = workerTurn(turns,1);
  recordTool(mixed,'one','read',{path:'failed.md'},'ok');
  recordTool(mixed,'two','run_check',{id:'ok'},'failed');
  const p = {agent:'tester',instanceId:'test-run',assignment:'Verify diagram',model:'local',tools:'read,run_check',
    requests:1,maxRequests:12,outputTokens:42,outputBudget:1536,requestBytes:1024,maxRequestBytes:24576,
    contextWindow:64000,lastTurnTokens:300,turns};
  const defs = new Map();
  register({on(){},registerTool(tool){defs.set(tool.name,tool);}});
  const theme = {fg:(color,text) => ['success','error'].includes(color) ? `[${color}]${text}[/]` : text};
  const ctx = {cwd:process.cwd(),keyHint:()=>''};
  function draw(tool,details,isPartial=false,expanded=true) {
    return defs.get(tool).renderResult({details,content:[]},{expanded,isPartial},theme,ctx).render(120).join('\n');
  }
  const expected = /read failed\.md \[success\]ok\[\/\] · run_check ok \[error\]failed\[\/\]/;
  assert.match(draw('delegate_slice',{live:liveWorker(p,ctx.cwd)},true,false),expected);
  workerTurn(turns,2);
  assert.match(draw('delegate_slice',{live:liveWorker(p,ctx.cwd)},true),expected);
  const completed = draw('delegate_slice',{decision:'ready',workers:[workerDisplay(p,ctx.cwd)], evidence:[{id:'ok',passed:false}]});
  assert.match(completed,expected);
  assert.match(completed,/Check · ok · \[error\]failed\[\/\]/);
  assert.match(draw('inspect_trace',{traceId:'example',status:'completed',projection:{assignment:'Verify diagram'},
    instanceId:'test-run',workers:[{role:'tester',instanceId:'test-run'}],turns}),expected);
});
