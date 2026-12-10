import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { planProject } from './plan.js';
import { harnessHash } from './metadata.js';
import { loadSliceInputs } from './inputs.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb } from '../../db/index.js';
import { createProject, createSlice, createTask, listRuns } from '../../db/queries.js';
import { routeTask } from './route.js';
import { span, traceEvent } from '../tracing.js';

/** Run real Pi against a disposable project. Keep the eval trace in FACTORY_DB. */
async function labelCase() {
  const workspace = mkdtempSync(join(tmpdir(), '0xy-pi-eval-'));
  const db = openDb(':memory:');
  try {
    migrate(db);
    writeFileSync(join(workspace, 'label.txt'), 'draft\n');
    const project = createProject(db, { name: 'Label fixture', workspace });
    const task = createTask(db, { projectId: project.id, title: 'Publish the label', description: 'label.txt contains exactly published followed by a newline.' });
    const build = createSlice(db, { taskId: task.id, agent: 'builder', title: 'Update the label',
      description: 'Edit label.txt to meet the acceptance criterion. Give the tester its relative path.' });
    const test = createSlice(db, { taskId: task.id, agent: 'tester', title: 'Verify the label', dependsOn: [build.id],
      description: 'Verify the label bytes with the assigned published-label check.' });
    db.prepare('INSERT INTO task_checks VALUES (?,?,?,?)').run(task.id, 'published-label', task.description, JSON.stringify(['file-equals','label.txt','published\n']));
    for (const slice of [build, test]) db.prepare('INSERT INTO slice_inputs VALUES (?,?,?)').run(slice.id, '["published-label"]', '[]');
    const result = await routeTask(db, task.id);
    if (readFileSync(join(workspace, 'label.txt'), 'utf8') !== 'published\n' || result.taskStatus !== 'review') {
      throw new Error('Pi eval failed the independent label or task status check');
    }
    return result;
  } finally {
    db.close();
    rmSync(workspace, { recursive: true, force: true });
  }
}

const brokenImporter = 'export function duplicateRow(_rows) { return null; }\n';
const assertions = `import assert from 'node:assert/strict';
import { duplicateRow } from './import.mjs';
assert.equal(duplicateRow(['A', 'B', 'A']), 3);
assert.equal(duplicateRow(['A', 'A']), 2);
assert.equal(duplicateRow(['B', 'A']), null);
`;
const verifier = assertions.replace("'./import.mjs'", "'../../import.mjs'");
const checkId = 'duplicate-sku-row';
const goal = 'Fix duplicateRow in import.mjs. It returns the one-based index of the first repeated SKU, or null when all are unique. ' +
  'Create one task with a builder slice and a dependent tester slice. Assign both the check duplicate-sku-row. ' +
  'Use the existing acceptance verifier node .pi/checks/verify.mjs. The verifier is supplied by the test owner. Only edit import.mjs.';

async function duplicateCase() {
  const workspace = mkdtempSync(join(tmpdir(), '0xy-csv-eval-'));
  const db = openDb(':memory:');
  try {
    migrate(db);
    writeFileSync(join(workspace, 'import.mjs'), brokenImporter);
    mkdirSync(join(workspace,'.pi/checks'), {recursive:true});
    writeFileSync(join(workspace, '.pi/checks/verify.mjs'), verifier);
    const plan = await planProject({goal}, {sessionId: 'eval', toolCallId: randomUUID(), cwd: workspace}, db);
    const task = plan.tasks[0];
    const [build, test] = task?.slices ?? [];
    if (plan.tasks.length !== 1 || task?.slices.length !== 2 || build?.role !== 'builder' || test?.role !== 'tester' ||
        !test.dependsOn.includes(build.sliceId) || !build.checkIds.includes(checkId)) throw new Error('Planner did not assign the requested slice chain');
    const checks = loadSliceInputs(db, task.taskId, test.sliceId)?.checks ?? [];
    if (checks.length !== 1 || checks[0]?.id !== checkId || JSON.stringify(checks[0].argv) !== '["node",".pi/checks/verify.mjs"]') {
      throw new Error('Planner did not bind the tester to the supplied acceptance fixture');
    }
    await routeTask(db, task.taskId, build.sliceId);
    // Reintroduce the known defect after the first handoff so every repeat exercises repair.
    writeFileSync(join(workspace, 'import.mjs'), brokenImporter);
    traceEvent('eval.fault', {path: 'import.mjs', checkId});
    const result = await routeTask(db, task.taskId);
    const attempts = listRuns(db, test.sliceId).filter(run => run.output).map(run => JSON.parse(run.output as string));
    const verifiedFailure = attempts.some(run => run.status === 'revise' && run.evidence?.some(
      (e: {id: string; passed: boolean}) => e.id === checkId && !e.passed));
    if (!verifiedFailure) throw new Error('Expected a failed assigned check in the tester repair handoff');
    const grade = spawnSync(process.execPath, ['--input-type=module', '-e', assertions], {cwd: workspace, timeout: 5000, encoding: 'utf8'});
    if (result.taskStatus !== 'review' || result.revisions < 1 || grade.status !== 0 ||
        readFileSync(join(workspace, '.pi/checks/verify.mjs'), 'utf8') !== verifier) {
      throw new Error(`Repair failed independent grading: ${grade.stderr?.slice(-800) ?? result.taskStatus}`);
    }
    return result;
  } finally {
    db.close();
    rmSync(workspace, {recursive: true, force: true});
  }
}

export async function evalPi(repeats = 1) {
  const suiteRunId = randomUUID();
  const harnessSha256 = harnessHash();
  return span('eval', {suite: 'pi-slice-handoff-v2', suiteRunId, harnessSha256, repeats}, async () => {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const [caseId, run] of [['label-handoff', labelCase], ['duplicate-sku-repair', duplicateCase]] as const) {
        await span('eval.case', {caseId, repeat, suiteRunId, harnessSha256}, run, result => result);
        console.log(`PASS ${caseId} (${repeat}/${repeats})`);
      }
    }
    return {passed: 2 * repeats};
  }, result => result);
}
