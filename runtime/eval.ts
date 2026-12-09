import { runAgent } from './agent-runner.js';
import { harnessHash } from './pi/metadata.js';
import { randomUUID } from 'node:crypto';
import { span } from './tracing.js';

const cases = [
  { agent: 'planner', task: 'Assign one owner to a slice that verifies a failing test. Return only the role name.', expected: 'tester' },
  { agent: 'builder', task: 'Implement the slice inline. Return only the expression for adding the JavaScript variables a and b, with spaces around the operator.', expected: 'a + b' },
  { agent: 'tester', task: 'The supplied test report says 3 passed and 1 failed. Classify the suite. Reply with exactly PASS or FAIL.', expected: 'FAIL' },
  { agent: 'reviewer', task: 'A change claims tests pass but supplies no evidence. Classify whether to APPROVE or REQUEST_EVIDENCE. Reply only with the classification.', expected: 'REQUEST_EVIDENCE' },
  { agent: 'documenter', task: 'The CLI help gives the usage "factory list-projects". Return only the command to list projects.', expected: 'factory list-projects' },
];

async function evalRoles(repeats: number) {
  const suiteRunId = randomUUID();
  const harnessSha256 = harnessHash();
  return span('eval', { suite: 'role-smoke-v1', suiteRunId, harnessSha256, repeats }, async () => {
    let failed = 0;
    for (let repeat = 1; repeat <= repeats; repeat++) {
      for (const { agent, task, expected } of cases) {
        try {
          await span('eval.case', { agent, caseId: agent, repeat, suiteRunId, harnessSha256, expected, grader: 'trimmed exact match' }, async () => {
            const response = await runAgent({ agent, prompt: task, providerName: 'omlx' });
            if (response.finishReason === 'length' || response.text.trim() !== expected) {
              throw new Error('Response was truncated or differed from expected output');
            }
          });
          console.log(`PASS ${agent}`);
        } catch (err) {
          failed++;
          console.error(`FAIL ${agent}: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
    if (failed) throw new Error(`${failed}/${cases.length * repeats} eval cases failed`);
    return { passed: cases.length * repeats };
  }, result => result);
}
const suite = process.argv.includes('--pi') ? (await import('./pi/eval.js')).evalPi : evalRoles;
const repeats = Number(process.argv.find(arg => arg.startsWith('--repeat='))?.slice(9) ?? 1);
if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('--repeat requires a positive integer');
await suite(repeats).then(() => console.log('Eval passed')).catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
