import type { Finding } from './findings.js';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { relative, isAbsolute } from 'node:path';
import type { WorkerProgress } from './progress.js';
import type { WorkerTurn } from './turns.js';

type PlannedTask = Awaited<ReturnType<typeof import('./plan.js').planProject>>['tasks'][number];

export type RouteState = {findings?: Finding[]; at:string; taskId:string; status:string; slices:{id:string;agent:string;status:string}[]; next:string};

export interface FactoryOutcome {
  report?: ReturnType<typeof import('./inspect.js').taskRunReport> | undefined;
  route?: RouteState | undefined;
  traceId?: string | undefined;
  failure?: string;
  question?: string;
  tasks?: PlannedTask[];
  decision?: string;
  summary?: string;
  taskStatus?: string;
  dispatched?: number;
  revisions?: number;
  changedFiles?: { path: string }[];
  evidence?: { id: string; passed: boolean }[];
}

export function cleanLine(value: string) {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function outcomeLabel(result: FactoryOutcome) {
  if (result.failure) return 'Worker call failed';
  if (result.question) return 'Needs clarification';
  if (result.tasks) {
    const slices = result.tasks.reduce((total, task) => total + task.slices.length, 0);
    return result.tasks.length
      ? `Planned · ${result.tasks.length} task${result.tasks.length === 1 ? '' : 's'} · ${slices} slice${slices === 1 ? '' : 's'}`
      : 'Plan complete · no new tasks';
  }
  if (result.decision) return `Handoff · ${result.decision}`;
  if (result.taskStatus)
    return `Task · ${result.taskStatus} · ${result.dispatched} dispatched · ${result.revisions} revisions`;
  return 'Finished';
}

export function toolTarget(target: string, cwd: string) {
  if (!isAbsolute(target)) return cleanLine(target);
  const rel = relative(cwd, target);
  return cleanLine(rel.startsWith('..') ? target : rel || '.');
}

const correctionActivity: Record<string, string> = {
  clarification: 'Checking whether the project brief answers the question',
  format: 'Rewriting the answer to match the plan format',
  length: 'Shortening the plan to fit the output budget',
};

type StatusTheme = Pick<Theme,'fg'>;
function statusText(status: string, theme?: StatusTheme) {
  if (!theme) return status;
  if (status === 'ok' || status === 'passed') return theme.fg('success', status);
  if (status === 'failed' || status === 'error' || status === 'blocked') return theme.fg('error', status);
  return status;
}

// Store only display fields in Pi tool results. Apply the current theme at render time.
function displayTurn(turn: WorkerTurn) {
  return {workerPhase:turn.workerPhase, requestBudget:turn.requestBudget, turn:turn.turn, phase:turn.phase, correction:turn.correction, stopReason:turn.stopReason,
    tools:turn.tools.map(({name,target,detail,status}) => ({name,target,detail,status}))};
}
type DisplayTurn = ReturnType<typeof displayTurn>;

export function turnLine(turn: DisplayTurn | WorkerTurn, cwd: string, limit: number, theme?: StatusTheme) {
  const calls = turn.tools.slice(0, limit).map(call => {
    const detail = call.detail ? ` (${cleanLine(call.detail)})` : '';
    return `${call.name} ${toolTarget(call.target, cwd)}${detail} ${statusText(call.status,theme)}`.trim();
  });
  if (turn.tools.length > limit) calls.push(`+${turn.tools.length - limit} more`);
  const correction = turn.correction;
  let phase = calls.length ? calls.join(' · ') : turn.phase;
  if (correction && !turn.stopReason && phase !== 'Request size exceeded') phase = correctionActivity[correction] ?? 'Revising the plan';
  else if (correction) phase += ` (${correction} retry)`;
  else if (phase === 'Model request') phase = 'Waiting for the model';
  const budget = turn.requestBudget;
  const sizing = budget && (budget.shortenedResults || !budget.admitted)
    ? ` · ${budget.originalBytes} → ${budget.bytes} bytes · ${budget.shortenedResults} shortened · ${budget.admitted ? 'admitted' : 'rejected'}` : '';
  const evidence = turn.workerPhase === 'draft' && budget?.admitted && budget.sources
    ? ` · ${budget.sources.length} supplied excerpt${budget.sources.length === 1 ? '' : 's'} · ${turn.tools.filter(call => call.name === 'read').length} worker reads` : '';
  return `${turn.turn === 0 ? (turn.tools.some(t=>t.name==='run_check') ? 'Check' : 'Render') : 'T'+turn.turn}  ${turn.workerPhase ? turn.workerPhase + ' · ' : ''}${phase}${sizing}${evidence}`;
}

const count = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-US'));

export function liveWorker(p: WorkerProgress, cwd: string) {
  const current = p.turns.at(-1);
  const size = p.requestBytes === null ? '—' : (p.requestBytes / 1024).toFixed(1);
  const budgets = [
    { label:'Request size', used:p.requestBytes, max:p.maxRequestBytes, text:`${size}/${p.maxRequestBytes / 1024} KiB` },
    { label:'Output', used:p.outputTokens, max:p.outputBudget, text:`${count(p.outputTokens)}/${count(p.outputBudget)} tokens` },
    { label:'Requests', used:p.requests, max:p.maxRequests, text:`${p.requests}/${p.maxRequests}` },
  ];
  return {
    role: p.agent,
    instance: p.instanceId.slice(0, 8),
    assignment: p.slice ? cleanLine(p.assignment) : '',
    activity: current ? turnLine(current, cwd, 2) : p.activity,
    turns:p.turns.map(displayTurn),
    attention: current?.tools.some(call => call.status === 'failed') ? 'error' as const :
      current?.correction && !current.stopReason ? 'warning' as const : 'accent' as const,
    model: `omlx/${p.model}`,
    context: `Context (last turn) ${count(p.lastTurnTokens)}/${count(p.contextWindow)} tokens`,
    budgets: budgets.map(b => {
      const warning = b.used !== null && b.max > 0 && b.used >= b.max * 0.85;
      const notice = warning && b.used !== null ? (b.used > b.max ? 'over limit' : b.used === b.max ? 'at limit' : 'near limit') : '';
      return {label:b.label, text:b.text, warning, notice};
    }),
    scope: p.slice ? [p.slice.id, p.slice.checkIds.length ? `Checks ${p.slice.checkIds.join(', ')}` : '', p.slice.feedbackRun ? 'Repair' : ''].filter(Boolean).join(' · ') : '',
    tools: p.tools.split(',').join('  '),
  };
}

// Only the tool's UI details retain this history. The coordinator receives the domain result.
export function workerDisplay(p: WorkerProgress, cwd: string) {
  return {
    role: p.agent,
    instanceId: p.instanceId,
    assignment: cleanLine(p.assignment),
    model: p.model,
    slice: p.slice,
    tools: p.tools,
    requestBytes:p.requestBytes,
    maxRequestBytes:p.maxRequestBytes,
    outputTokens: p.outputTokens,
    outputBudget: p.outputBudget,
    requests: p.requests,
    maxRequests: p.maxRequests,
    contextTokens: p.lastTurnTokens,
    contextWindow: p.contextWindow,
    ...(p.receipts && {receipts:p.receipts}),
    toolCalls: p.turns.reduce((count, turn) => count + turn.tools.length, 0),
    failedTools: p.turns.flatMap((turn) =>
      turn.tools
        .filter((call) => call.status === 'failed')
        .map(
          (call) =>
            `T${turn.turn} ${call.name} ${toolTarget(call.target, cwd)} · ${cleanLine(call.observation ?? 'failed')}`,
        ),
    ),
    turns:p.turns.map(displayTurn),
  };
}

export type WorkerDisplay = Omit<ReturnType<typeof workerDisplay>,'turns'> & {turns:(DisplayTurn | string)[]};

export function displayTurnLine(turn: DisplayTurn | string, cwd: string, theme?: StatusTheme) {
  // Previously saved Pi tool results contain preformatted timeline rows.
  if (typeof turn === 'string') return turn.replace(/\b(ok|failed)(?= · |$)/g, status => statusText(status,theme));
  return turnLine(turn,cwd,8,theme);
}

export function resultLines(result: FactoryOutcome, workers: WorkerDisplay[], expanded: boolean, cwd: string, theme?: StatusTheme) {
  const lines = [outcomeLabel(result)];
  if (result.failure) {
    lines.push(cleanLine(result.failure));
    const last = workers.at(-1);
    if (last)
      lines.push(
        `${last.role} · ${last.turns.filter(t => typeof t === 'string' || t.stopReason).length} turns · ${last.toolCalls} tool calls · ${last.failedTools?.length ?? 0} failed`,
      );
  }
  for (const attempt of result.report?.attempts ?? []) {
    if (attempt.executor === 'checks') {
      lines.push(`Tester · assigned checks · 0 model turns · ${attempt.checks.length} receipt(s)`);
      for (const receipt of attempt.checks) lines.push(`  ${cleanLine(receipt.id)} · ${statusText(receipt.passed ? 'passed' : 'failed',theme)} · ${cleanLine(receipt.summary)}`);
    }
    if (attempt.executor !== 'template') continue;
    const file = attempt.writes[0];
    lines.push(`Documenter · project template · 0 model turns · ${file ? 'wrote '+cleanLine(file.path) : 'render failed'}`);
    if (expanded && attempt.template) lines.push(`  Source · ${cleanLine(attempt.template.path)} · ${attempt.template.sha256}`);
  }
  if (result.route) lines.push(...routeLines(result.route, theme));
  if (result.question || result.summary) lines.push(cleanLine(result.question ?? result.summary ?? ''));
  for (const task of (result.tasks ?? []).slice(0, expanded ? undefined : 2)) {
    lines.push(cleanLine(task.title));
    if (expanded) {
      lines.push(...task.brief.split('\n').map(cleanLine).filter(Boolean));
      for (const slice of task.slices) {
        lines.push(
          `  ${slice.role} · ${cleanLine(slice.title)} · ${slice.sliceId}`,
          `    ${cleanLine(slice.assignment)} · checks ${slice.checkIds.join(', ')}`,
        );
        if (slice.dependsOn.length) lines.push(`    After ${slice.dependsOn.join(', ')}`);
        if (slice.readFirst.length) lines.push(`    Read ${slice.readFirst.map(cleanLine).join(', ')}`);
      }
    }
  }
  if (expanded) {
    for (const worker of workers) {
      lines.push(
        `${worker.role} · ${worker.instanceId} · ${worker.assignment}`,
        `  ${worker.model} · output ${worker.outputTokens}/${worker.outputBudget}`,
      );
      if (worker.requests !== undefined) {
        lines.push(
          `  Requests ${worker.requests}/${worker.maxRequests} · context (last turn) ${worker.contextTokens ?? '—'}/${worker.contextWindow ?? '—'}`,
        );
      }
      if (worker.tools) lines.push(`  Tools  ${worker.tools.split(',').join('  ')}`);
      if (worker.requestBytes != null && worker.maxRequestBytes) {
        lines.push(`  Last request ${(worker.requestBytes / 1024).toFixed(1)}/${worker.maxRequestBytes / 1024} KiB`);
      }
      if (worker.slice) {
        const slice = worker.slice;
        lines.push(`  ${slice.id} · ${cleanLine(slice.assignment)}`);
        if (slice.checkIds.length) lines.push(`  Checks · ${slice.checkIds.join(', ')}`);
        if (slice.readFirst.length) lines.push(`  Read first · ${slice.readFirst.map(cleanLine).join(', ')}`);
        if (slice.upstreamRuns.length) lines.push(`  Upstream · ${slice.upstreamRuns.join(', ')}`);
        if (slice.feedbackRun) lines.push(`  Repair feedback · ${slice.feedbackRun}`);
      }
      for (const receipt of worker.receipts ?? [])
        lines.push(`  Check ${cleanLine(receipt.id)} · ${statusText(receipt.passed ? 'passed' : 'failed',theme)} · ${cleanLine(receipt.summary)}`);
      lines.push(...worker.turns.map(t => displayTurnLine(t,cwd,theme)), ...(worker.failedTools ?? []));
    }
    for (const file of result.changedFiles ?? []) lines.push(`Changed · ${cleanLine(file.path)}`);
    for (const check of result.evidence ?? [])
      lines.push(`Check · ${cleanLine(check.id)} · ${statusText(check.passed ? 'passed' : 'failed',theme)}`);
  }
  if (result.traceId && !result.failure?.includes(result.traceId)) lines.push(`Trace ${result.traceId}`);
  return lines;
}

function findingLines(f:Finding) {
  const lines = [`Finding · ${f.status} · baseline ${f.baseline}`,cleanLine(f.evidence)];
  if (f.attemptedChange) lines.push(`Tested · ${f.attemptedChange}`);
  if (f.followUp) {
    lines.push(`Prior blocker · ${f.followUp.fromRun} · ${cleanLine(f.followUp.missingEvidence.fact)}`);
    if (!f.followUp.addedPolicy.length) lines.push('No new acceptance policy supplied');
    for (const source of f.followUp.addedPolicy) lines.push(`Added policy · ${cleanLine(source.path)}:${source.start} · ${cleanLine(source.text ?? '')}`);
  }
  if (f.status === 'open' && f.change !== f.attemptedChange) lines.push(`Next experiment · ${f.change}`);
  lines.push(`Verify · ${cleanLine(f.verify)}`);
  return lines;
}

function routeLines(route:RouteState, theme?:StatusTheme) {
  return [`Task (${route.at}) · ${route.status}`,...route.slices.map(s => `  ${s.agent} · ${s.id} · ${statusText(s.status,theme)}`),`Next · ${route.next}`,...(route.findings ?? []).flatMap(findingLines)];
}

type TraceTurns = ReturnType<typeof import('./inspect.js').inspectTurns>;

export function traceLines(report: TraceTurns, cwd: string, expanded: boolean, theme?: StatusTheme) {
  if ('review' in report && report.review) {
    const review = report.review;
    const name = report.operation === 'pi.amend_task' ? 'Amend task' : 'Read task status';
    const lines = [`${name} · ${report.status} · ${Math.round(review.toolMs ?? 0)} ms`];
    if (review.taskId) lines.push(`Task ${review.taskId}`);
    if (report.error) lines.push(cleanLine(report.error));
    for (const response of review.responses) {
      lines.push(`Coordinator · ${response.stopReason} · ${(response.durationMs/1000).toFixed(1)} s · ${response.outputTokens} output tokens`);
      if (expanded) lines.push(`  ${response.model} · ${response.inputTokens} input tokens`);
    }
    lines.push(`Trace ${report.traceId}`);
    return lines;
  }
  if (!('projection' in report) || !report.projection)
    return [`Trace ${report.traceId} · ${report.status} · no worker turns`];
  const worker = report.workers.find((row) => row.instanceId === report.instanceId);
  const outcome =
    report.planOutcome?.status === 'clarification'
      ? 'Needs clarification'
      : (report.judgment?.status ?? report.handoff?.decision ?? report.planOutcome?.status ?? report.status);
  const calls = report.turns.reduce((sum, turn) => sum + turn.tools.length, 0);
  const failures = report.turns.reduce(
    (sum, turn) => sum + turn.tools.filter((call) => call.status === 'failed').length,
    0,
  );
  const lines = [
    `${worker?.specialty ?? worker?.role} · ${outcome} · ${report.turns.filter(t => t.stopReason).length} turns · ${calls} tool calls${failures ? ` · ${failures} failed` : ''}`,
  ];
  if (report.route) {
    lines.push(...routeLines(report.route,theme));
  }
  for (const f of report.findings ?? []) if (!report.route?.findings?.some(other => other.runId === f.runId)) lines.push(...findingLines(f));
  for (const observation of report.verification ?? []) {
    lines.push(`${observation.role} verification · ${observation.decision} · ${cleanLine(observation.summary)}`);
    if (expanded) lines.push(`  Baseline · ${observation.baselines.join(', ')}`,...observation.checks.map(c => `  ${c.id} · ${statusText(c.passed?'passed':'failed',theme)}`));
  }
  if (report.planOutcome?.question) lines.push(cleanLine(report.planOutcome.question));
  if (report.error) {
    lines.push(cleanLine(report.error));
    const final = report.turns.at(-1);
    if (!expanded && final) lines.push(turnLine(final, cwd, 3, theme));
  }
  if (expanded) {
    for (const gate of report.writeGates ?? []) lines.push(`T${gate.turn} · printed ${gate.requested.join(', ')} · available ${gate.available.join(', ')} · ${gate.action} · ${gate.remainingOutputTokens} tokens remaining`);
    for (const gate of report.writeGates ?? []) for (const need of gate.needs ?? [])
      lines.push(`  Requested · ${cleanLine(need.path)} · ${need.start ?? '—'}–${need.end ?? '—'} · coverage ${need.coverage}`);
    if (report.projection.template) lines.push(`Template · ${report.projection.template.path} · SHA-256 ${report.projection.template.sha256}`);
    if (report.firstWrite?.turn === 0) lines.push(`Renderer write attempt · ${report.firstWrite.path}`);
    else if (report.firstWrite) lines.push(`First write · T${report.firstWrite.turn} · ${report.firstWrite.remainingOutputTokens} output tokens remaining`);
    const p = report.projection;
    lines.push(`Assignment · ${cleanLine(p.assignment)}`);
    if (p.priorRecovery) lines.push(`Prior correction · ${p.priorRecovery.reason} · trace ${p.priorRecovery.traceId}`);
    if (p.userRequest) lines.push(`User request · ${cleanLine(p.userRequest)}`);
    if (p.projectBrief) lines.push(`Project brief · ${cleanLine(p.projectBrief)}`);
    if (p.checkIds?.length) lines.push(`Checks · ${p.checkIds.join(', ')}`);
    if (p.readFirst?.length) lines.push(`Read first · ${p.readFirst.map(cleanLine).join(', ')}`);
    if (p.upstreamRuns?.length) lines.push(`Upstream · ${p.upstreamRuns.join(', ')}`);
    for (const turn of report.turns) {
      lines.push(turnLine(turn, cwd, turn.tools.length, theme));
      if (turn.finalization) lines.push('  Plan finalization · tools disabled');
      if (turn.stopReason === 'length' && turn.reasoningTokens !== undefined && turn.outputTokens !== null) {
        lines.push(`  Reasoning used ${turn.reasoningTokens} of ${turn.outputTokens} output tokens`);
      }
      for (const call of turn.tools) {
        if (call.observation)
          lines.push(`  ${call.name} ${toolTarget(call.target, cwd)} → ${cleanLine(call.observation)}`);
      }
    }
    for (const receipt of report.receipts ?? [])
      lines.push(`Check ${cleanLine(receipt.id)} · ${statusText(receipt.passed ? 'passed' : 'failed',theme)} · ${cleanLine(receipt.summary)}`);
    if (report.handoff?.summary) lines.push(`Handoff · ${cleanLine(report.handoff.summary)}`);
    for (const attempt of report.workers)
      lines.push(`${attempt.specialty ?? attempt.role} · ${attempt.instanceId} · ${attempt.executor === 'template' ? 'template render' : attempt.executor === 'checks' ? 'assigned checks' : 'model session'} ${attempt.status}${attempt.sliceStatus ? ` · slice attempt ${statusText(attempt.sliceStatus,theme)}` : ''}`);
  }
  lines.push(`Trace ${report.traceId}`);
  return lines;
}
