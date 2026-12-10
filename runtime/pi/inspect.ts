import { recordedWriteGates, latestFinding,traceFindings,traceVerification } from './findings.js';
import type { RouteState } from './presentation.js';
import Database from 'better-sqlite3';
import { workerTurn, recordTool, recordResponse, type WorkerTurn } from './turns.js';
import { loadConfig } from '../config.js';
import { migrate, openDb, type Db } from '../../db/index.js';
export { taskStatus, readTaskStatus, amendTask, recordReviewResponse } from './task-review.js';

export function openTraceReader() {
  return new Database(loadConfig().dbPath,{readonly:true,fileMustExist:true});
}

export async function withFactoryStore<T>(read: (db: Db) => T | Promise<T>) {
  const db = openDb(loadConfig().dbPath);
  try {
    migrate(db);
    return await read(db);
  } finally {
    db.close();
  }
}

interface Row {
  span_id: string;
  parent_id: string | null;
  operation: string;
  duration_ms: number | null;
  status: string;
  input: string;
  outcome: string | null;
}

function recentTraces(db: Db, limit: number) {
  return db.prepare(`SELECT trace_id, operation, status, started_at FROM trace_spans
    WHERE parent_id IS NULL ORDER BY rowid DESC LIMIT ?`).all(limit) as {
    trace_id: string; operation: string; status: string; started_at: string;
  }[];
}

function resolveTraceId(db: Db, id: string) {
  if (id !== 'latest') return id;
  const latest = recentTraces(db, 1)[0];
  if (!latest) throw new Error('The factory trace store is empty.');
  return latest.trace_id;
}

function unknownTrace(db: Db, id: string) {
  const recent = recentTraces(db, 3);
  const hint = recent.length
    ? `Recent trace IDs (newest first): ${recent.map(row => row.trace_id).join(', ')}. Use one of these IDs or omit traceId to list recent traces.`
    : 'The factory trace store is empty.';
  return new Error(`Unknown trace ${id}. ${hint}`);
}

function summarize(db: Db, traceId: string) {
  const rows = db.prepare('SELECT * FROM trace_spans WHERE trace_id=? ORDER BY rowid').all(traceId) as Row[];
  const root = rows.find((row) => !row.parent_id);
  if (!root) throw unknownTrace(db, traceId);
  const byId = new Map(rows.map((row) => [row.span_id, row]));
  const children = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.parent_id) continue;
    const siblings = children.get(row.parent_id) ?? [];
    siblings.push(row);
    children.set(row.parent_id, siblings);
  }
  const groups = new Map<string, ReturnType<typeof newGroup>>();
  const seenSlices = new Set<string>();
  const rootInput = JSON.parse(root.input);
  for (const row of rows.filter((r) => r.operation === 'pi.session' || r.operation === 'model.call')) {
    const input = JSON.parse(row.input);
    const outcome = JSON.parse(row.outcome ?? '{}');
    const parent = byId.get(row.parent_id ?? '');
    let ancestor = parent;
    while (ancestor && ancestor.operation !== 'eval.case') ancestor = byId.get(ancestor.parent_id ?? '');
    const evalCase = JSON.parse(ancestor?.input ?? '{}');
    const scope = { caseId: evalCase.caseId ?? null, repeat: evalCase.repeat ?? null, role: String(input.specialty ?? input.agent) };
    const key = JSON.stringify(scope);
    const group = groups.get(key) ?? newGroup(scope);
    groups.set(key, group);
    group.attempts++;
    if (input.executor === 'template' || input.executor === 'checks') group.outputTokens ??= 0;
    group.elapsedMs += row.duration_ms ?? 0;
    const events = children.get(row.span_id) ?? [];
    const cfg = events.find((e) => e.operation === 'pi.config');
    const config = JSON.parse(cfg?.input ?? '{}');
    const settings = {
      model: config.model ?? input.model,
      executor:input.executor,
      tools: input.tools,
      contextWindow: config.contextWindow,
      outputBudget: input.maxTokens,
      requestOutputCap: config.outputCap,
      timeoutMs: input.timeoutMs,
      requestLimit: input.maxRequestBytes,
      maxRequests: input.maxRequests,
      inference: config.localSettings ?? input.localSettings,
      promptTemplateHash: config.promptTemplateHash,
      harnessHash: evalCase.harnessSha256 ?? rootInput.harnessSha256,
    };
    group.configurations.add(JSON.stringify(settings));
    const prompt = config.promptSha256 ?? input.promptSha256;
    if (prompt) group.renderedPromptHashes.add(prompt);
    const turns = events.filter((e) => e.operation === 'pi.turn').map((e) => JSON.parse(e.input));
    const outputs = turns.map((t) => t.usage?.output).filter(Number.isFinite);
    const directOutput = outcome.usage?.completion_tokens ?? outcome.usage?.output;
    if (Number.isFinite(directOutput)) outputs.push(directOutput);
    if (outputs.length) group.outputTokens = (group.outputTokens ?? 0) + outputs.reduce((a, b) => a + b, 0);
    for (const e of events.filter((e) => e.operation === 'pi.request')) {
      group.peakRequestBytes = Math.max(group.peakRequestBytes ?? 0, JSON.parse(e.input).bytes);
    }
    const parentInput = JSON.parse(parent?.input ?? '{}');
    const parentOutcome = JSON.parse(parent?.outcome ?? '{}');
    const repair = Boolean(parentInput.feedbackRunId);
    if (repair) group.repairs++;
    const correction = events.find(e => e.operation === 'pi.request' && JSON.parse(e.input).finalization?.correction);
    const correctionReason = correction && JSON.parse(correction.input).finalization.correction;
    if (correctionReason) {
      group.plannerCorrections.push({reason:correctionReason,
        outcome:parent?.status === 'running' ? 'running' : parentOutcome.tasks?.length ? 'planned' :
          parentOutcome.question ? 'clarification' : parentOutcome.tasks ? 'no_new_tasks' : 'failed'});
    }
    const handoff = (children.get(row.parent_id ?? '') ?? []).find((e) => e.operation === 'handoff');
    const judgment = events.find(e=>e.operation === 'review.judgment');
    const verdict = judgment ? JSON.parse(judgment.input).status : handoff ? JSON.parse(handoff.input).decision : undefined;
    if (verdict === 'revise') group.revisionsRequested++;
    const failure = outcome.error ?? parentOutcome.error;
    const sliceKey = JSON.stringify([scope, input.sliceId ?? row.span_id]);
    const firstPass = !repair && !seenSlices.has(sliceKey);
    if (firstPass)
      group.firstPassVerdicts.push(
        correctionReason ? `needed_correction:${correctionReason}` : verdict ??
          (failure
            ? 'failed'
            : parentOutcome.question
              ? 'clarification'
              : parent?.operation === 'pi.plan' && parent.status === 'completed'
                ? 'planned'
                : parent?.operation === 'eval.case'
                  ? parent.status
                  : row.status),
      );
    seenSlices.add(sliceKey);
    group.stopReasons.add(failure ?? turns.at(-1)?.stopReason ?? outcome.finishReason ?? row.status);
  }
  return {
    traceId,
    findings:traceFindings(db,traceId), verification:traceVerification(db,traceId),
    operation:root.operation,
    ...(['pi.task_status','pi.amend_task'].includes(root.operation) && {review:{
      parentSessionId:rootInput.parentSessionId, taskId:rootInput.taskId, toolMs:root.duration_ms,
      outcome:JSON.parse(root.outcome ?? 'null'), responses:rows.filter(r=>r.operation==='pi.coordinator_response').map(r=>JSON.parse(r.input)),
    }}),
    status: root.status,
    error: JSON.parse(root.outcome ?? '{}').error ?? null,
    groups: [...groups.values()].map((g) => ({
      ...g,
      elapsedMs: Math.round(g.elapsedMs),
      stopReasons: [...g.stopReasons],
      renderedPromptHashes: [...g.renderedPromptHashes],
      configurations: [...g.configurations].map((s) => JSON.parse(s)),
    })),
  };
}

function newGroup(scope: { caseId: string | null; repeat: number | null; role: string }) {
  return {
    ...scope,
    attempts: 0,
    elapsedMs: 0,
    peakRequestBytes: null as number | null,
    outputTokens: null as number | null,
    repairs: 0,
    plannerCorrections: [] as {reason:string; outcome:string}[],
    revisionsRequested: 0,
    firstPassVerdicts: [] as string[],
    stopReasons: new Set<string>(),
    configurations: new Set<string>(),
    renderedPromptHashes: new Set<string>(),
  };
}

export function inspectTrace(db: Db, traceId?: string, baselineId?: string) {
  if (!traceId) {
    if (baselineId) throw new Error('A comparison requires two trace IDs');
    return {recent: recentTraces(db, 20)};
  }
  const current = summarize(db, resolveTraceId(db, traceId));
  if (!baselineId) return current;
  const baseline = summarize(db, resolveTraceId(db, baselineId));
  const comparisons = current.groups.map((after) => {
    const before = baseline.groups.find(
      (g) => g.caseId === after.caseId && g.repeat === after.repeat && g.role === after.role,
    );
    const delta = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
    const configs = [...(before?.configurations ?? []), ...after.configurations];
    const keys = new Set(configs.flatMap((config) => Object.keys(config)));
    const values = (configurations: Record<string, unknown>[], key: string) =>
      [...new Set(configurations.map((config) => JSON.stringify(config[key] ?? null)))].sort();
    const changedSettings = before
      ? [...keys].filter(
          (key) =>
            JSON.stringify(values(before.configurations, key)) !==
            JSON.stringify(values(after.configurations, key)),
        )
      : [];
    return {
      caseId: after.caseId,
      repeat: after.repeat,
      role: after.role,
      delta: before
        ? {
            peakRequestBytes: delta(after.peakRequestBytes, before.peakRequestBytes),
            outputTokens: delta(after.outputTokens, before.outputTokens),
            elapsedMs: after.elapsedMs - before.elapsedMs,
            repairs: after.repairs - before.repairs,
            changedSettings,
          }
        : null,
    };
  });
  return { baseline, current, comparisons };
}

/** Saved route snapshots are historical. Older traces can only show the current task state. */
function routeState(db: Db, traceId:string, root:Row) {
  const input = JSON.parse(root.input);
  const taskId = input.request?.taskId ?? input.taskId;
  if (!taskId || !['pi.route','route','pi.delegate','run-slice'].includes(root.operation)) return undefined;
  const row = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='route.state' ORDER BY rowid DESC LIMIT 1").get(traceId) as {input:string} | undefined;
  if (row) return {at:'run end',...JSON.parse(row.input)} as RouteState;
  return snapshotRoute(db,taskId,'current');
}



export function snapshotRoute(db:Db, taskId:string, at:string):RouteState | undefined {
  const task = db.prepare('SELECT status FROM tasks WHERE id=?').get(taskId) as {status:string} | undefined;
  if (!task) return undefined;
  const slices = db.prepare('SELECT id,agent,status FROM slices WHERE task_id=? ORDER BY rowid').all(taskId) as RouteState['slices'];
  const next = db.prepare(`SELECT s.id FROM slices s WHERE s.task_id=? AND s.status IN ('blocked','pending')
    AND NOT EXISTS (SELECT 1 FROM slice_dependencies d JOIN slices u ON u.id=d.upstream_id WHERE d.slice_id=s.id AND u.status NOT IN ('review','done'))
    ORDER BY s.rowid LIMIT 1`).get(taskId) as {id:string} | undefined;
  const findings = slices.flatMap(s => latestFinding(db,s.id) ?? []);
  return {at,taskId,status:task.status,slices,findings,next:next?.id ?? (task.status==='review'?'Final acceptance':'—')};
}

/** Drill into one fresh worker at a time, including traces written before the live widget. */
export function inspectTurns(db: Db, id = 'latest', instanceId?: string) {
  const traceId = resolveTraceId(db, id);
  const root = db.prepare('SELECT * FROM trace_spans WHERE trace_id=? AND parent_id IS NULL').get(traceId) as Row | undefined;
  if (!root) throw unknownTrace(db, traceId);
  const sessions = db.prepare("SELECT s.span_id,s.parent_id,s.input,s.status,coalesce(p.status,a.status) AS sliceStatus FROM trace_spans s LEFT JOIN trace_spans p ON p.span_id=s.parent_id AND p.operation='slice' LEFT JOIN trace_spans r ON r.span_id=s.parent_id AND r.operation='review.assignment' LEFT JOIN trace_spans a ON a.span_id=r.parent_id AND a.operation='slice' WHERE s.trace_id=? AND s.operation='pi.session' ORDER BY s.rowid").all(traceId) as (Row & {sliceStatus:string|null})[];
  const workers = sessions.map(row => {
    const input = JSON.parse(row.input);
    return {spanId:row.span_id, instanceId:input.instanceId ?? row.span_id, role:input.agent, specialty:input.specialty as string|undefined, executor:input.executor, sliceId:input.sliceId, sliceStatus:row.sliceStatus, status:row.status};
  });
  const index = instanceId ? workers.findIndex(w => w.instanceId === instanceId) : 0;
  const worker = workers[index];
  if (instanceId && !worker) throw new Error(`Unknown worker instance ${instanceId} in trace ${traceId}`);
  const header = {findings:traceFindings(db,traceId), verification:traceVerification(db,traceId), route:routeState(db,traceId,root), traceId, status:root.status, error:JSON.parse(root.outcome ?? '{}').error ?? null, workers};
  const row = sessions[index];
  if (!worker || !row) {
    const review = ['pi.task_status','pi.amend_task'].includes(root.operation) ? summarize(db,traceId).review : undefined;
    return {...header, operation:root.operation, review, turns:[]};
  }
  const scope = JSON.parse(row.input);
  const packet = {...JSON.parse(scope.prompt), ...scope.reviewAssignment};
  const planRow = db.prepare("SELECT outcome FROM trace_spans WHERE span_id=? AND operation='pi.plan'").get(row.parent_id) as Pick<Row,'outcome'> | undefined;
  const plan = JSON.parse(planRow?.outcome ?? 'null');
  const planOutcome = plan?.question ? {status:'clarification', question:plan.question} :
    Array.isArray(plan?.tasks) ? {status:'planned', taskCount:plan.tasks.length} : undefined;
  const events = db.prepare('SELECT operation,input FROM trace_spans WHERE parent_id=? ORDER BY rowid').all(worker.spanId) as Row[];
  const turns: WorkerTurn[] = [];
  // Old tool spans record transport success even when a named check exited nonzero.
  const receipts = events.filter(row => row.operation === 'check.result').map(row => JSON.parse(row.input)) as
    {id:string;passed:boolean;summary:string;toolCallId:string}[];
  const failedChecks = new Set(receipts.filter(receipt => receipt.passed === false).map(receipt => receipt.toolCallId));
  for (const row of events) {
    const e = JSON.parse(row.input);
    if (row.operation === 'pi.request') {
      const turn = workerTurn(turns, e.request);
      if (e.phase) turn.workerPhase = e.phase;
      turn.requestBytes = e.bytes;
      if (typeof e.admitted === 'boolean') turn.requestBudget = e;
      if (e.admitted === false || e.bytes > e.maxRequestBytes) turn.phase = 'Request rejected before dispatch';
      if (e.finalization?.correction) turn.correction = e.finalization.correction;
      if (e.finalization) {
        turn.finalization = true;
        if (!turn.stopReason) turn.phase = 'Writing plan';
      }
    } else if (row.operation === 'pi.turn') {
      recordResponse(workerTurn(turns, e.turn), e.stopReason, e.text ?? '', e.usage, worker.role);
    } else if (row.operation === 'diagram.result' && e.status === 'insufficient_source_evidence') {
      const turn = turns.at(-1);
      if (turn) turn.phase = 'Blocked · missing source evidence';
    } else if (row.operation === 'tool_execution_start' || row.operation === 'tool_execution_end') {
      const start = row.operation === 'tool_execution_start';
      let detail: unknown;
      // Older traces store a bounded string which may end partway through JSON.
      try { detail = JSON.parse(e.detail); } catch { /* The tool identity is still available. */ }
      const args = start && detail && typeof detail === 'object' && !Array.isArray(detail)
        ? detail as Record<string, unknown> : e.target ? {path:e.target} : undefined;
      const observation = e.observation ?? (!start && Array.isArray(detail) ? detail.find(part => part.type === 'text')?.text : undefined);
      recordTool(workerTurn(turns, e.turn), e.id, e.tool, args, start ? 'started' : e.toolStatus ?? (e.isError || failedChecks.has(e.id) ? 'failed' : 'ok'), observation);
    }
  }
  const handoff = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='handoff' AND json_extract(input,'$.runId')=?").get(traceId, scope.parentRunId ?? worker.instanceId) as {input:string} | undefined;
  const verdict = JSON.parse(handoff?.input ?? '{}');
  const writeGates = recordedWriteGates(db,worker.spanId);
  const firstWriteEvent = events.find(e => e.operation === 'pi.first_write');
  const firstWrite = firstWriteEvent && JSON.parse(firstWriteEvent.input);
  const templateEvent = events.find(e=>e.operation==='diagram.template');
  const projection = {...(templateEvent && {template:JSON.parse(templateEvent.input)}), ...(packet.priorRecovery && {priorRecovery:packet.priorRecovery}), assignment:String(packet.assignment ?? packet.goal ?? scope.sliceTitle ?? '').slice(0,400),
    ...(packet.userRequest && {userRequest:String(packet.userRequest).slice(0,1000)}),
    ...(packet.userRequestFile && {userRequestFile:packet.userRequestFile}),
    ...(packet.projectBrief && {projectBrief:String(packet.projectBrief).slice(0,1500)}),
    ...(packet.projectBriefFile && {projectBriefFile:packet.projectBriefFile}),
    model:scope.model, availableTools:scope.tools, outputBudget:scope.maxTokens, readFirst:packet.readFirst,
    checkIds:(scope.assignedChecks ?? packet.checks)?.map((check: {id:string}) => check.id), projectId:scope.projectId ?? packet.project?.id, taskId:scope.taskId,
    upstreamRuns:packet.upstream?.map((ref: {runId:string}) => ref.runId), feedbackRun:packet.feedback?.runId};
  const judgment = events.find(e=>e.operation === 'review.judgment');
  const trial = events.find(e=>e.operation === 'review.prefix_trial');
  return {...header, ...(trial && {prefixTrial:JSON.parse(trial.input)}), instanceId:worker.instanceId, judgment:judgment && JSON.parse(judgment.input), projection, writeGates, firstWrite, planOutcome, receipts, upstreamReceipts:scope.receipts ?? packet.receipts, turns:turns.sort((a,b) => a.turn-b.turn),
    handoff:handoff ? {decision:verdict.decision, summary:verdict.summary,...(verdict.findings && {findings:verdict.findings})} : null};
}

/** Coordinator evidence for this invocation, including failures before a handoff. */
export function taskRunReport(db:Db,traceId:string) {
  const sessions = db.prepare("SELECT span_id,input FROM trace_spans WHERE trace_id=? AND operation='pi.session' ORDER BY rowid").all(traceId) as Row[];
  const events = db.prepare("SELECT operation,input FROM trace_spans WHERE parent_id=? ORDER BY rowid");
  const attempts = sessions.map(session => {
    const scope = JSON.parse(session.input);
    const packet = JSON.parse(scope.prompt);
    const entries = (events.all(session.span_id) as Row[]).map(row=>({op:row.operation,e:JSON.parse(row.input)}));
    const handoff = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='handoff' AND json_extract(input,'$.runId')=?").get(traceId,scope.parentRunId ?? scope.instanceId) as Row|undefined;
    const result = JSON.parse(handoff?.input ?? '{}');
    const calls = entries.filter(row=>row.op==='tool_execution_start' && ['write','edit'].includes(row.e.tool));
    const previous = packet.finding && db.prepare(`SELECT span_id FROM trace_spans WHERE trace_id=? AND operation='pi.session' AND json_extract(input,'$.instanceId')=?`).get(packet.finding.traceId,packet.finding.runId) as {span_id:string}|undefined;
    const priorEvents = previous ? (events.all(previous.span_id) as Row[]).map(row=>({op:row.operation,e:JSON.parse(row.input)})) : [];
    const draftRequest = entries.find(row=>row.op==='pi.request' && row.e.phase==='draft' && row.e.admitted);
    const finding = entries.find(row=>row.op==='rsi.finding')?.e;
    const template = entries.find(row=>row.op==='diagram.template')?.e;
    const lastTurn = entries.filter(row=>row.op==='pi.turn').at(-1)?.e;
    const diagramResult = entries.find(row=>row.op==='diagram.result')?.e ??
      (draftRequest && lastTurn?.stopReason === 'length' ? {status:'output_limit',reasoningTokens:lastTurn.usage?.reasoning ?? null,
        outputTokens:lastTurn.usage?.output ?? null,answerChars:(lastTurn.text ?? '').trim().length} : null);
    const trial = entries.find(row=>row.op==='review.prefix_trial');
    return { ...(trial && {prefixTrial:trial.e}),role:scope.agent,specialty:scope.specialty,instanceId:scope.instanceId,sliceId:scope.sliceId,runId:scope.parentRunId ?? scope.instanceId,judgment:entries.find(row=>row.op==='review.judgment')?.e,executor:scope.executor ?? 'pi',
      ...(template && {template}),
      ...(draftRequest && {suppliedExcerpts:draftRequest.e.sources?.length,workerReads:entries.filter(r=>r.op==='tool_execution_start' && r.e.tool==='read').length}),
      ...(finding?.followUp && {followUp:finding.followUp}),
      ...(previous && {previousAttempt:{turns:priorEvents.filter(r=>r.op==='pi.turn').length,
        outputTokens:priorEvents.filter(r=>r.op==='pi.turn').reduce((n,r)=>n+(r.e.usage?.output ?? 0),0),
        writeAttempts:priorEvents.filter(r=>r.op==='tool_execution_start' && ['write','edit'].includes(r.e.tool)).length,
        corrections:priorEvents.filter(r=>r.op==='pi.write_response_gate').map(r=>r.e.action)}}),
      outputTokens:entries.filter(r=>r.op==='pi.turn').reduce((n,r)=>n+(r.e.usage?.output ?? 0),0),writeAttempts:calls.length,
      writeSources:entries.find(row=>row.op==='pi.request' && ['write','draft'].includes(row.e.phase))?.e.sources,
      ...(packet.finding && {baseline:packet.finding.baseline,comparisonTrace:packet.finding.traceId,experiment:packet.finding.change}),
      turns:entries.filter(row=>row.op==='pi.turn').length,
      corrections:recordedWriteGates(db,session.span_id),
      ...(packet.artifactContract && {diagramResult}),
      firstWrite:entries.find(row=>row.op==='pi.first_write')?.e ?? null,
      writes:calls.flatMap(({e})=>entries.some(row=>row.op==='tool_execution_end' && row.e.id===e.id && row.e.toolStatus==='ok')?[{path:e.target,toolCallId:e.id,origin:e.origin ?? 'worker tool'}]:[]),
      checks:entries.filter(row=>row.op==='check.result').map(row=>row.e),
      handoff:handoff ? {decision:result.decision,summary:result.summary,...(result.findings && {findings:result.findings})} : null,
    };
  });
  return {attempts};
}
