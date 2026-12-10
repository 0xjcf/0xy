import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSystemPrompt, renderPrompt, renderPart } from '../runtime/prompts.ts';

test('prompt slots are required, literal and single-pass', () => {
  const value = 'CSV {{role}}\n$& `sample`';
  assert.equal(renderPrompt('{{input}} / {{ input }} / {{count}}', { input: value, count: 0 }), `${value} / ${value} / 0`);
  for (const invalid of ['{{unknown}}', '{{constructor}}', '{{bad-key}}', '{{unfinished']) {
    assert.throws(() => renderPrompt(invalid, {}), /prompt (slot|value)/i);
  }
  assert.equal(renderPart('task-brief', { brief: value, acceptance_checks: '- keeps braces' }),
    `${value}\nAcceptance checks\n- keeps braces`);
});

test('each direct role has a complete prompt and honors the requested output format', () => {
  for (const role of ['orchestrator','planner','builder','tester','reviewer','documenter']) {
    const prompt = loadSystemPrompt(role);
    assert.ok(prompt.includes(`You are the ${role}`));
    assert.match(prompt, /Follow the requested answer format/);
    assert.doesNotMatch(prompt, /\{\{/);
  }
});


test('planner trims old tool results to fit its final request and preserves the assignment', async () => {
  const {finishPlannerExploration, maxRequestBytes} = await import('../runtime/pi/limits.mjs');
  const calls = ['one','two','three'];
  const messages = [{role:'system',content:'Plan'}, {role:'user',content:JSON.stringify({goal:'Scope the first deliverable'})},
    {role:'assistant',tool_calls:calls.map(id => ({id,function:{name:'read',arguments:JSON.stringify({path:id})}}))},
    ...calls.map(id => ({role:'tool',tool_call_id:id,content:'detail'.repeat(1800)}))];
  const payload = {messages, tools:[{name:'read'}], max_tokens:2048};
  const bytes = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(bytes > maxRequestBytes);
  const meta = finishPlannerExploration(payload, bytes, 2, 'Return tasks and acceptance checks');
  assert.equal(meta.shortenedResults, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= maxRequestBytes);
  assert.deepEqual(payload.messages.map(m => m.role), ['system','user']);
  assert.match(payload.messages[0].content, /tasks and acceptance checks/);
  const packet = JSON.parse(payload.messages[1].content);
  assert.equal(packet.goal, 'Scope the first deliverable');
  assert.deepEqual(packet.observations.map(o => o.source), calls.map(path => `read · ${path}`));
  assert.equal(packet.observations[2].excerpt, messages[5].content);
  assert.equal(payload.response_format.type, 'json_schema');
  const alternatives = payload.response_format.json_schema.schema.anyOf;
  assert.deepEqual(alternatives.map(branch => branch.required), [['tasks'],['question']]);
  assert.ok(alternatives.every(branch => branch.additionalProperties === false));
  assert.equal(payload.tools, undefined);
  assert.equal(messages[3].content, 'detail'.repeat(1800));
});

test('planner removes find after an unavailable fd error and keeps read-only alternatives', async t => {
  const {default: limits} = await import('../runtime/pi/limits.mjs');
  t.mock.method(process, 'exit', () => { throw new Error('unexpected budget exit'); });
  const original = {...process.env};
  process.env.FACTORY_PI_ROLE = 'planner';
  process.env.FACTORY_PI_OUTPUT_LIMIT = '2048';
  process.env.FACTORY_PI_REQUEST_OUTPUT_CAP = '2048';
  delete process.env.FACTORY_PI_METRICS_FD;
  t.after(() => {
    for (const key of ['FACTORY_PI_ROLE','FACTORY_PI_OUTPUT_LIMIT','FACTORY_PI_REQUEST_OUTPUT_CAP','FACTORY_PI_METRICS_FD']) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  const hooks = new Map();
  limits({on:(name,handler) => hooks.set(name,handler)});
  const payload = {messages:[{role:'user',content:'{"goal":"Locate the workflow"}'}],
    tools:['find','ls','grep'].map(name => ({function:{name}}))};
  const request = () => hooks.get('before_provider_request')({payload});
  assert.equal(request().tools.length,3);
  const hint = hooks.get('tool_result')({toolName:'find',isError:true,
    content:[{type:'text',text:'fd is not available and could not be downloaded'}]});
  assert.match(hint.content[0].text,/ls.*grep/);
  assert.deepEqual(request().tools.map(t => t.function.name),['ls','grep']);
});
