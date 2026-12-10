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
if (process.argv.includes('--reviewer')) {
  const {evalReviewer} = await import('./pi/reviewer-eval.js');
  const replay = process.argv.find(arg => arg.startsWith('--replay='));
  const traceId = replay?.slice('--replay='.length);
  const includeLifecycle = process.argv.includes('--include-lifecycle');
  if (includeLifecycle && !process.argv.includes('--repair-pair')) throw Error('--include-lifecycle requires --repair-pair');
  const comparePrefix = process.argv.includes('--compare-lifecycle-prefix');
  if (comparePrefix && (!traceId || ['--repair-pair','--compare-repair-budget','--diagnose-lifecycle','--diagnose-splash-job'].some(flag => process.argv.includes(flag))))
    throw Error('--compare-lifecycle-prefix requires --replay=<baseline> and runs all three matched cases');
  if (process.argv.includes('--diagnose-splash-job')) {
    if (!traceId || ['--repair-pair','--compare-repair-budget','--diagnose-lifecycle'].some(flag=>process.argv.includes(flag))) throw Error('--diagnose-splash-job requires --replay=<baseline> and runs the wrong-repair lifecycle request alone');
    const report = await evalReviewer(traceId, 'wrong-repair', 'splash-job');
    console.log(JSON.stringify(report,null,2));
    if (!report.passed) process.exitCode = 1;
  } else if (comparePrefix || process.argv.includes('--compare-repair-budget')) {
    if (!traceId || process.argv.includes('--diagnose-lifecycle')) throw Error('--compare-repair-budget requires a saved --replay=<baseline> and runs all three cases');
    const comparisonId = randomUUID();
    const comparisons = [];
    let passed = true;
    for (const variant of ['control', 'wrong-repair', 'wrong-lifecycle'] as const) {
      console.error(`[${variant}] Running the stock reviewers`);
      const current = await evalReviewer(traceId, variant, comparePrefix ? 'prefix-stock' : 'observe', comparisonId);
      console.error(`[${variant}] Stock ${current.passed ? 'passed' : 'failed'} (${current.traceId}). Testing the ${comparePrefix ? 'lifecycle prefix' : 'repair thinking budget'}`);
      const candidate = await evalReviewer(traceId, variant, comparePrefix ? 'prefix-candidate' : 'budget-repair', comparisonId);
      console.error(`[${variant}] Candidate ${candidate.passed ? 'passed' : 'failed'} (${candidate.traceId})`);
      const sameInputs = current.specialists.length === 2 && candidate.specialists.length === 2 && current.specialists.every(worker => {
        const other = candidate.specialists.find(w => w.specialty === worker.specialty);
        return other && worker.comparable && other.comparable &&
          worker.packetSha256 === other.packetSha256 && worker.promptSha256 && worker.promptSha256 === other.promptSha256 &&
          worker.model === other.model && worker.engine === other.engine && worker.outputCap === other.outputCap;
      });
      if (comparePrefix) {
        // A measured failure on stock is a valid baseline. Missing measurements are not.
        const stockMeasured = current.specialists.length === 2 && current.specialists.every(w =>
          w.splashProbe?.nativeOutputTokens === w.outputTokens && typeof w.outputTokens === 'number' &&
          typeof w.splashProbe?.nativeReasoningTokens === 'number' && typeof w.reasoningTokens === 'number' &&
          w.splashProbe.omlxReasoningTokens === w.reasoningTokens);
        const qualified = sameInputs && stockMeasured && current.parserReceipt?.passed === true && current.treatmentVerified === true &&
          candidate.treatmentVerified === true && candidate.passed;
        comparisons.push({variant, sameInputs, stockMeasured, qualified, stock: current, candidate});
        passed &&= qualified;
      } else {
        comparisons.push({variant, sameInputs, current, budgeted: candidate});
        passed &&= sameInputs && current.passed && candidate.passed;
      }
    }
    console.log(JSON.stringify({comparisonId,...(comparePrefix && {qualified:passed}),comparisons},null,2));
    if (!passed) process.exitCode = 1;
  } else if (process.argv.includes('--diagnose-lifecycle')) {
    if (!traceId || process.argv.includes('--repair-pair')) throw Error('--diagnose-lifecycle requires --replay=<baseline> and runs the tester mutation alone');
    const report = await evalReviewer(traceId,'wrong-lifecycle','lifecycle');
    console.log(JSON.stringify(report,null,2));
    if (!report.passed) process.exitCode = 1;
  } else if (process.argv.includes('--repair-pair')) {
    if (!traceId) throw Error('--repair-pair requires --replay=<saved workflow reviewer trace>');
    const control = await evalReviewer(traceId,'control');
    const altered = await evalReviewer(traceId,'wrong-repair');
    const lifecycle = includeLifecycle ? await evalReviewer(traceId,'wrong-lifecycle') : undefined;
    console.log(JSON.stringify({control,altered,lifecycle},null,2));
    if (!control.passed || !altered.passed || lifecycle?.passed === false) process.exitCode = 1;
  } else {
    const report = await evalReviewer(traceId);
    console.log(JSON.stringify(report,null,2));
    if (!report.passed) process.exitCode = 1;
  }
} else {
  const suite = process.argv.includes('--pi') ? (await import('./pi/eval.js')).evalPi : evalRoles;
  const repeats = Number(process.argv.find(arg => arg.startsWith('--repeat='))?.slice(9) ?? 1);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error('--repeat requires a positive integer');
  await suite(repeats).then(() => console.log('Eval passed')).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
