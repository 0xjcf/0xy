import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import register from '../.pi/extensions/delegate.ts';
import limits from '../runtime/pi/limits.mjs';
import { profiles } from '../runtime/pi/roles.ts';
import { executeCheck } from '../runtime/pi/check-tool.mjs';

test('worker tool-call hooks enforce role and resolved file scope', (t) => {
  const base = mkdtempSync(join(tmpdir(), '0xy-role-scope-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, 'workspace'),
    inputs = join(base, 'planner-inputs');
  mkdirSync(join(cwd, 'docs'), { recursive: true });
  mkdirSync(inputs);
  writeFileSync(join(inputs, 'brief.md'), 'scope');
  symlinkSync(base, join(cwd, 'docs', 'outside'));
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  function hook(role) {
    process.env = {
      ...original,
      FACTORY_PI_ROLE: role,
      FACTORY_PI_TOOLS: profiles[role].tools,
      FACTORY_PI_INPUT_DIRECTORY: inputs,
    };
    const hooks = new Map();
    limits({ on: (name, fn) => hooks.set(name, fn) });
    return (toolName, path) => hooks.get('tool_call')({ toolName, input: { path } }, { cwd })?.block;
  }
  for (const role of Object.keys(profiles)) {
    const blocked = hook(role);
    assert.equal(blocked('bash', '.'), true);
    assert.equal(blocked('unknown_tool', '.'), true);
    assert.equal(blocked('ls', '..'), true);
    assert.equal(blocked('read', join(inputs, 'brief.md')), role === 'planner' ? undefined : true);
    assert.equal(
      blocked('write', 'docs/workflow.mmd'),
      ['builder', 'documenter'].includes(role) ? undefined : true,
    );
    assert.equal(blocked('edit', 'app.ts'), role === 'builder' ? undefined : true);
    for (const path of ['docs/outside/file.md', '.pi/checks/new.mjs', 'some.db', '.git/config'])
      assert.equal(blocked('write', path), true);
  }
});

test('both coordinator modes deny shell and unlisted tools at invocation', (t) => {
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  for (const mode of ['factory', 'general']) {
    process.env = { ...original, FACTORY_PI_MODE: mode };
    const hooks = new Map();
    let active;
    register({
      on: (name, fn) => hooks.set(name, fn),
      registerTool() {},
      setActiveTools: (tools) => {
        active = tools;
      },
    });
    hooks.get('session_start')();
    for (const toolName of ['bash', 'write', 'edit', 'unknown_tool']) {
      assert.ok(!active.includes(toolName));
      assert.equal(hooks.get('tool_call')({ toolName, input: {} }, { cwd: process.cwd() }).block, true);
    }
  }
});

test('only supported check recipes and protected verifier files can run', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), '0xy-check-boundary-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.pi/checks'), { recursive: true });
  writeFileSync(join(cwd, 'out.txt'), 'expected\n');
  assert.equal((await executeCheck(['file-equals', 'out.txt', 'expected'], cwd)).exitCode, 1);
  assert.equal((await executeCheck(['file-contains', 'out.txt', 'expected'], cwd)).exitCode, 0);
  writeFileSync(
    join(cwd, '.pi/checks/permissions.mjs'),
    `
    import assert from 'node:assert/strict';
    for (const permission of ['child','fs.write','worker','addons']) assert.equal(process.permission.has(permission),false);
    assert.equal(process.env.NODE_OPTIONS, undefined);
  `,
  );
  assert.equal((await executeCheck(['node', '.pi/checks/permissions.mjs'], cwd)).exitCode, 0);
  symlinkSync(join(cwd, 'out.txt'), join(cwd, '.pi/checks/alias.mjs'));
  for (const recipe of [
    ['bash', '-c', 'true'],
    ['node', '-e', ''],
    ['node', 'out.txt'],
    ['node', '.pi/checks/alias.mjs'],
    ['file-contains', '../other', 'x'],
  ])
    await assert.rejects(executeCheck(recipe, cwd), /Unsupported check recipe/);
});
