import { randomUUID } from 'node:crypto';
import { budgetFor } from '../budgets.js';
import { span, traceEvent } from '../tracing.js';
import type { Slice } from '../../db/queries.js';
import { executeCheck } from './check-tool.mjs';
import type { AcceptanceCheck } from './inputs.js';
import type { CheckEvidence } from './session.js';

/** Execute only the recipes bound to this tester slice. Each retry gets fresh receipts. */
export function runAssignedChecks(slice:Slice, runId:string, prompt:string, cwd:string,
  checks:AcceptanceCheck[], evidence:CheckEvidence[], signal?:AbortSignal) {
  const {timeoutMs} = budgetFor('tester');
  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal,deadline]) : deadline;
  return span('pi.session', {agent:'tester',sliceId:slice.id,sliceTitle:slice.title,taskId:slice.task_id,
    instanceId:runId,executor:'checks',provider:'factory',model:null,tools:'run_check',cwd,prompt,timeoutMs}, async () => {
    for (const check of checks) {
      stop.throwIfAborted();
      const toolCallId = randomUUID();
      const event = {turn:0,id:toolCallId,tool:'run_check',target:check.id,detail:JSON.stringify({id:check.id})};
      traceEvent('tool_execution_start',event);
      try {
        const result = await executeCheck(check.argv,cwd,stop);
        const receipt = {id:check.id,toolCallId,exitCode:result.exitCode,passed:result.exitCode === 0,summary:result.summary};
        traceEvent('check.result',receipt);
        evidence.push(receipt);
        traceEvent('tool_execution_end',{...event,isError:!receipt.passed,toolStatus:receipt.passed?'ok':'failed',observation:receipt.summary});
      } catch (error) {
        traceEvent('tool_execution_end',{...event,isError:true,toolStatus:'failed',observation:String(error)});
        throw new Error(`Could not complete ${check.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    stop.throwIfAborted();
    const summary = `Completed ${evidence.length} assigned check(s); ${evidence.filter(r=>r.passed).length} passed.`;
    return {summary,
      changedFiles:[] as {path:string;toolCallId:string}[], evidence};
  }, result=>({turns:0,inputTokens:0,outputTokens:0,evidence:result.evidence}));
}
