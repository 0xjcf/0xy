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
  const messages = [{role:'system',content:'Plan'}, {role:'user',content:'Scope the first deliverable'},
    {role:'assistant',tool_calls:calls.map(id => ({id}))},
    ...calls.map(id => ({role:'tool',tool_call_id:id,content:'detail'.repeat(1800)}))];
  const payload = {messages, tools:[{name:'read'}], max_tokens:2048};
  const bytes = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(bytes > maxRequestBytes);
  const meta = finishPlannerExploration(payload, bytes, 2);
  assert.equal(meta.shortenedResults, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= maxRequestBytes);
  assert.deepEqual(payload.messages.slice(0,3), messages.slice(0,3));
  assert.deepEqual(payload.messages.slice(3,6).map(m => m.tool_call_id), calls);
  assert.equal(payload.messages[5].content, messages[5].content);
  assert.equal(payload.tools, undefined);
  assert.equal(messages[3].content, 'detail'.repeat(1800));
});
