import { authorizeTool, workspacePath } from './permissions.mjs';
import { ownedEvidence } from './lifecycle-evidence.mjs';
import { executableFindings, handoffFromFindings, reviewsWorkflow, reviewSources, reviewHandoff } from './workflow-review.mjs';
import { diagnoseUsage, matchesPrefixJob, type SplashProbe, observesSpecialist, specialistAssignments, specialistSources, type ReviewDiagnostic, type Specialty } from './review-specialists.js';
import { revisionLimit } from './route-policy.js';
import { DiagramPermissionError, diagramPolicy, diagramPath, diagramTemplate, templatePolicy, renderDiagram, writeDiagram } from './workflow-diagram.mjs';
import { randomUUID } from 'node:crypto';
import { documenterExperiment } from './findings.js';
import { workerTurn, recordResponse, recordTool } from './turns.js';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { maxRequestBytes, maxRequests, reviewThinkingBudget } from './limits.mjs';
import type { WorkerProgress, ProgressListener } from './progress.js';
import { createHash } from 'node:crypto';
import { localInferenceConfig, promptTemplateHash } from './metadata.js';
import type { AcceptanceCheck } from './inputs.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { LOCAL_MODEL, ROOT } from '../config.js';
import { budgetFor } from '../budgets.js';
import { loadSystemPrompt, renderPart, renderPrompt } from '../prompts.js';
import { span, traceEvent } from '../tracing.js';
import type { AgentName, Slice } from '../../db/queries.js';
import { profiles } from './roles.js';

export interface CheckEvidence {
  id: string;
  toolCallId: string;
  exitCode: number | null;
  passed: boolean;
  summary: string;
}

export async function runPi(slice: Slice, runId: string, prompt: string, cwd: string, signal?: AbortSignal, checks: AcceptanceCheck[] = [], onProgress?: ProgressListener, lifecyclePrefixTrial = false) {
  return runPiSession(slice.agent, { sliceId: slice.id, sliceTitle: slice.title, taskId: slice.task_id, instanceId: runId, ...(lifecyclePrefixTrial && {lifecyclePrefixTrial}) }, prompt, cwd, signal, checks, onProgress);
}

type SessionScope = { instanceId: string; lifecyclePrefixTrial?: boolean } & (
  { sliceId: string; sliceTitle: string; taskId: string } | { projectId: string; goalPreview:string; inputDirectory:string }
);

export const maxSummaryChars = 800;

export async function runPiSession(agent: AgentName, scope: SessionScope, prompt: string, cwd: string, signal?: AbortSignal, checks: AcceptanceCheck[] = [], onProgress?: ProgressListener, replaySources?: ReturnType<typeof reviewSources>, diagnostic?: ReviewDiagnostic) {
  if (scope.lifecyclePrefixTrial) diagnostic = 'prefix-candidate';
  const semantic = checks.filter(check => !check.argv);
  const jobs = reviewsWorkflow(agent,checks) ? specialistAssignments(semantic) : [];
  if (!jobs.length || !('sliceId' in scope)) return singleSession(agent,scope,prompt,cwd,signal,checks,onProgress,replaySources);

  const packet = JSON.parse(prompt);
  const readFirst = new Set<string>(packet.readFirst);
  if (!replaySources) {
    for (const path of ['README.md','runtime/pi/route.ts']) {
      if (existsSync(join(cwd,path))) readFirst.add(path);
    }
  }
  const sources = reviewSources(cwd,{...packet,readFirst:[...readFirst]},semantic,replaySources);
  if (diagnostic === 'splash-job') {
    const job = jobs.find(j => j.specialty === 'workflow-lifecycle');
    if (!job) throw Error('Expected a lifecycle specialist in the replay assignment');
    return singleSession(agent,scope,prompt,cwd,signal,[job.check],onProgress,
      specialistSources(sources,job.specialty),{name:job.specialty,diagnostic});
  }
  const writers = packet.writerSources ?? [];
  const receipts = packet.receipts ?? [];
  return span('review.assignment',{...scope,agent,model:LOCAL_MODEL,provider:'omlx',tools:'',assignedChecks:checks,
    prompt:JSON.stringify({...packet,checks:checks.map(({id,criterion})=>({id,criterion})),sources}),specialties:jobs.map(j=>j.specialty)}, async () => {
    signal?.throwIfAborted();
    const verified = executableFindings(checks,receipts);
    type Finding = ReturnType<typeof reviewHandoff>['findings'][number];
    const judgments: (Finding & {specialty:Specialty;instanceId:string;assignedId:string})[] = [];
    let turns = 0, inputTokens = 0, outputTokens = 0;
    for (const job of jobs) {
      signal?.throwIfAborted();
      const instanceId = randomUUID();
      const identity = {specialty:job.specialty,instanceId,assignedId:job.assignedId};
      let observed: WorkerProgress | undefined;
      try {
        const result = await singleSession(agent,{...scope,instanceId},prompt,cwd,signal,[job.check],progress => {
          observed = progress;
          onProgress?.(progress);
        },specialistSources(sources,job.specialty),{name:job.specialty,parentRunId:scope.instanceId,diagnostic:
          diagnostic === 'prefix-candidate' && job.specialty === 'workflow-repair-acceptance' ? 'prefix-stock' :
          observesSpecialist(diagnostic,job.specialty) ? diagnostic : undefined});
        const finding = (JSON.parse(result.text) as ReturnType<typeof reviewHandoff>).findings[0];
        if (!finding) throw Error('Missing specialist judgment');
        judgments.push({...finding,...identity});
      } catch (error) {
        signal?.throwIfAborted();
        judgments.push({...identity,id:job.check.id,outcome:'missing',citations:[],
          detail:`${job.specialty}: ${error instanceof Error ? error.message : error}`.slice(0,300)});
      }
      turns += observed?.turns.filter(t=>t.stopReason).length ?? 0;
      inputTokens += observed?.inputTokens ?? 0;
      outputTokens += observed?.outputTokens ?? 0;
    }
    const semanticFindings = semantic.map(check => {
      const parts = judgments.filter(row=>row.assignedId === check.id);
      const decisive = parts.find(row=>row.outcome === 'missing') ?? parts.find(row=>row.outcome === 'defect') ?? parts[0];
      if (!decisive) throw Error(`No specialist assigned to ${check.id}`);
      return {...decisive,id:check.id,judgments:parts,
        citations:parts.flatMap(row=>row.citations as Finding['citations'][number][]),
        detail:decisive.outcome === 'met' ? parts.map(row=>row.detail).join(' ') : decisive.detail};
    });
    const handoff = handoffFromFindings([...verified,...semanticFindings],writers);
    traceEvent('review.result',handoff);
    return {text:JSON.stringify(handoff),reviewFindings:handoff.findings,specialistCount:jobs.length,turns,inputTokens,outputTokens,
      changedFiles:[] as {path:string;toolCallId:string}[],evidence:[] as CheckEvidence[]};
  }, result => ({turns:result.turns,inputTokens:result.inputTokens,outputTokens:result.outputTokens}));
}

async function singleSession(agent: AgentName, scope: SessionScope, prompt: string, cwd: string, signal: AbortSignal | undefined,
  checks: AcceptanceCheck[], onProgress?: ProgressListener, replaySources?: ReturnType<typeof reviewSources>,
  specialist?: {name:Specialty;parentRunId?:string;diagnostic:ReviewDiagnostic | undefined}) {
  if (agent === 'documenter' && 'sliceId' in scope && JSON.parse(prompt).artifactContract === templatePolicy) {
    return span('pi.session', {agent,...scope,provider:'factory',executor:'template',model:null,tools:'read,write',cwd,prompt},
      async () => {
        signal?.throwIfAborted();
        let markdown:string;
        try {
          authorizeTool(agent,profiles.documenter.tools.split(','),'read',{path:diagramTemplate},cwd);
          const source = readFileSync(workspacePath(cwd,diagramTemplate),'utf8');
          traceEvent('diagram.template',{path:diagramTemplate,sha256:createHash('sha256').update(source).digest('hex'),revisionLimit});
          const draft = renderDiagram(renderPrompt(source,{revision_limit:revisionLimit}));
          if (!draft.markdown) throw new Error(draft.blocked || 'Expected a workflow graph in the template');
          markdown = draft.markdown;
        } catch (error) {
          traceEvent('diagram.result',{status:'template_error',path:diagramTemplate,reason:String(error)});
          throw error;
        }
        const file = writeRenderedDiagram(cwd,markdown,0,null);
        return {text:JSON.stringify({status:'ready',summary:`Rendered ${diagramPath} from the project template. Tester and reviewer verification pending.`,changedFiles:[file.path]}),
          turns:0,inputTokens:0,outputTokens:0,changedFiles:[file],evidence:[] as CheckEvidence[]};
      }, result=>result);
  }
  const budget = budgetFor(agent);
  const profile = profiles[agent];
  const namedChecks = agent === 'tester' && checks.length > 0;
  const diagramDraft = agent === 'documenter' && JSON.parse(prompt).artifactContract === diagramPolicy;
  const workflowReview = Boolean(specialist) || reviewsWorkflow(agent,checks);
  const requestLimit = workflowReview ? 1 : maxRequests;
  const reviewPacket = workflowReview ? JSON.parse(prompt) : undefined;
  const semanticChecks = checks.filter(check => !check.argv);
  const sources = specialist && replaySources ? replaySources : reviewPacket && semanticChecks.length ? reviewSources(cwd,reviewPacket,semanticChecks,replaySources) : [];
  const groups = specialist ? ownedEvidence(sources,specialist.name) : undefined;
  if (reviewPacket) prompt = JSON.stringify({checks:semanticChecks, constraints:reviewPacket.constraints, ...(groups && {ownedEvidence:groups}), ...(specialist ? {specialty:specialist.name} : {scope:reviewPacket.scope}), sources});
  const tools = diagramDraft || workflowReview ? '' : namedChecks ? `${profile.tools},run_check` : profile.tools;
  const slice = 'sliceId' in scope;
  const values = {
    ...(slice ? { slice_id: scope.sliceId, slice_title: JSON.stringify(scope.sliceTitle), task_id: scope.taskId } : { project_id: scope.projectId }),
    role: agent, tools, model: LOCAL_MODEL, provider: 'omlx', instance_id: scope.instanceId,
    max_summary_chars: maxSummaryChars,
    revision_rule: ['tester', 'reviewer'].includes(agent)
      ? 'For a repairable implementation defect use "revise" and include "writerRunId" from writerSources for the builder or documenter responsible.'
      : '',
  };
  const contract = renderPart(slice ? 'slice-output' : 'plan-output', values);
  const systemPrompt = specialist ? renderPart(specialist.name,{output_contract:renderPart('workflow-specialist-output',{})}) : workflowReview ? renderPart('workflow-review',{output_contract:renderPart('workflow-review-output',{})}) : diagramDraft ? renderPart('workflow-diagram',{...values,target:diagramPath}) : loadSystemPrompt(agent, {
    ...values,
    scope: renderPart(slice ? 'slice-context' : 'project-context', values),
    output_contract: contract,
  });
  const finalPrompt = slice ? '' : renderPart('plan-final', {...values, output_contract:contract});
  return span('pi.session', { agent, ...scope, provider: 'omlx', model: LOCAL_MODEL, tools, cwd,
    prompt, systemPrompt, ...(specialist && {specialty:specialist.name,parentRunId:specialist.parentRunId}), ...(workflowReview && {assignedChecks:checks, receipts:reviewPacket.receipts ?? [], writerSources:reviewPacket.writerSources ?? [],
      reviewAssignment:{assignment:reviewPacket.assignment,readFirst:reviewPacket.readFirst,project:reviewPacket.project,upstream:reviewPacket.upstream,feedback:reviewPacket.feedback}}), ...(finalPrompt && {finalPrompt}), ...budget, maxRequestBytes, maxRequests:requestLimit }, async () => {
    signal?.throwIfAborted();
    const verified = reviewPacket ? executableFindings(checks,reviewPacket.receipts ?? []) : [];
    if (reviewPacket && !semanticChecks.length) {
      const handoff = reviewHandoff('{"findings":[]}',checks,verified,sources,reviewPacket.writerSources ?? []);
      traceEvent('review.result',handoff);
      return {text:JSON.stringify(handoff),reviewFindings:handoff.findings,turns:0,inputTokens:0,outputTokens:0,
        changedFiles:[] as {path:string;toolCallId:string}[],evidence:[] as CheckEvidence[]};
    }
    const dir = mkdtempSync(join(tmpdir(), '0xy-pi-'));
    try {
      // Carry over just the known local provider. Skip personal prompts, history,
      // packages, tools, and cloud credentials in the interactive profile.
      const configDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi/agent');
      const config = JSON.parse(readFileSync(join(configDir, 'models.json'), 'utf8'));
      const provider = config.providers?.omlx;
      const model = provider?.models?.find((m: {id: string}) => m.id === LOCAL_MODEL);
      if (!model || provider.api !== 'openai-completions') throw new Error('Configure the Pi omlx provider and Inkling-2-Mini-4bit first');
      const outputCap = Math.min(model.maxTokens ?? budget.maxTokens, budget.maxTokens);
      traceEvent('pi.config', {model: model.id, contextWindow: model.contextWindow ?? null, outputCap,
        roleBudget: budget.maxTokens, promptTemplateHash:diagramDraft || workflowReview ? createHash('sha256').update(systemPrompt).digest('hex') : promptTemplateHash(agent), localSettings: localInferenceConfig(provider.baseUrl),
        promptSha256: createHash('sha256').update(systemPrompt).digest('hex')});
      writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { omlx: {
        ...provider, models: [{ ...model, maxTokens: outputCap }],
      } } }), { mode: 0o600 });
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));
      const args = ['--agent-dir', dir, '--mode', 'json', '--offline', '--no-session', '--no-approve',
        '--no-context-files', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes',
        '-e', join(ROOT, 'runtime/pi/limits.mjs'), ...(namedChecks ? ['-e', join(ROOT, 'runtime/pi/check-tool.mjs')] : []), '--provider', 'omlx', '--model', LOCAL_MODEL,
        ...(diagramDraft || workflowReview ? ['--no-tools'] : ['--tools',tools]), '--system-prompt', systemPrompt, prompt];
      const progress: WorkerProgress = {agent, instanceId:scope.instanceId, turns:[], assignment: specialist?.name ?? (slice ? scope.sliceTitle : scope.goalPreview),
        model: model.id, tools, contextWindow: model.contextWindow ?? null, lastTurnTokens: null,
        outputTokens: 0, outputBudget: budget.maxTokens, requestBytes: null, maxRequestBytes,
        requests: 0, maxRequests:requestLimit, timeoutMs: budget.timeoutMs, activity: 'Starting'};
      onProgress?.(progress);
      const result = await collect(args, cwd, budget, outputCap, namedChecks ? checks : [], progress, finalPrompt, workflowReview, diagramDraft, agent === 'documenter' && JSON.parse(prompt).finding?.change === documenterExperiment, slice ? undefined : scope.inputDirectory, onProgress, signal, specialist?.diagnostic, scope.lifecyclePrefixTrial ? specialist?.name : undefined);
      if (reviewPacket) {
        const handoff = reviewHandoff(result.text,checks,verified,sources,reviewPacket.writerSources ?? [],groups);
        traceEvent(specialist ? 'review.judgment' : 'review.result',handoff);
        return {...result,text:JSON.stringify(handoff),reviewFindings:handoff.findings};
      }
      return result;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, result => result);
}

async function collect(args: string[], cwd: string, budget: ReturnType<typeof budgetFor>, outputCap: number, checks: AcceptanceCheck[],
  progress: WorkerProgress, finalPrompt: string, workflowReview:boolean, diagramDraft:boolean, boundedDocumenter:boolean, inputDirectory: string | undefined, onProgress?: ProgressListener, signal?: AbortSignal, reviewDiagnostic?: ReviewDiagnostic, trialSpecialty?: Specialty) {
  signal?.throwIfAborted();
  const probeMode = reviewDiagnostic === 'prefix-stock' ? 'job-stock' :
    reviewDiagnostic === 'prefix-candidate' || reviewDiagnostic === 'splash-job' ? 'job' : reviewDiagnostic ? '1' : '';
  const child = spawn('pi', args, { cwd, stdio: ['ignore', 'pipe', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, FACTORY_PI_SPLASH_PROBE: probeMode, FACTORY_PI_REPAIR_THINKING_BUDGET: reviewDiagnostic === 'budget-repair' ? '1' : '', FACTORY_PI_TOOLS: progress.tools, FACTORY_PI_INPUT_DIRECTORY: inputDirectory ?? '', FACTORY_PI_METRICS_FD: '3', FACTORY_PI_ROLE: progress.agent, FACTORY_PI_WORKFLOW_REVIEW: workflowReview ? '1' : '', FACTORY_PI_DOCUMENT_EXPERIMENT: diagramDraft ? diagramPolicy : boundedDocumenter ? documenterExperiment : '', FACTORY_PI_PLAN_FINAL_PROMPT: finalPrompt, FACTORY_PI_OUTPUT_LIMIT: String(budget.maxTokens), FACTORY_PI_REQUEST_OUTPUT_CAP: String(outputCap), FACTORY_PI_CHECKS: JSON.stringify(checks) } });
  const [ ,stdout,stderr,metricsPipe] = child.stdio;
  if (!stdout || !stderr || !(metricsPipe instanceof Readable)) {
    child.kill();
    throw new Error('Missing Pi worker pipes');
  }
  let splashProbe: SplashProbe | undefined;
  const metrics = createInterface({input: metricsPipe});
  metrics.on('line', line => {
    const metric = JSON.parse(line);
    if (metric.splashProbe) {
      splashProbe = metric.splashProbe;
      traceEvent('pi.splash_probe',metric.splashProbe);
      return;
    }
    if (metric.gate) {
      traceEvent('pi.write_response_gate',metric.gate);
      return;
    }
    const reading = metric as {request: number; bytes: number; originalBytes:number; shortenedResults:number; admitted:boolean; phase?:string; sources?:import('./turns.js').SourceReference[]; outputCap?:number; requestedThinkingBudget?:number; finalization?: {originalBytes: number; shortenedResults: number; correction?:string}};
    progress.requests = reading.request;
    progress.requestBytes = reading.bytes;
    progress.activity = reading.bytes > maxRequestBytes ? 'Request size exceeded' : reading.finalization?.correction ? `Correcting plan · ${reading.finalization.correction}` : reading.finalization ? 'Writing plan' : 'Model request';
    const turn = workerTurn(progress.turns, reading.request);
    turn.requestBytes = reading.bytes;
    turn.requestBudget = reading;
    if (reading.phase) turn.workerPhase = reading.phase;
    if (reading.finalization) turn.finalization = true;
    if (reading.finalization?.correction) turn.correction = reading.finalization.correction;
    if (!turn.stopReason) turn.phase = progress.activity;
    traceEvent('pi.request', {request: reading.request, bytes: reading.bytes, maxRequestBytes, originalBytes:reading.originalBytes, shortenedResults:reading.shortenedResults, admitted:reading.admitted, phase:reading.phase, sources:reading.sources, outputCap:reading.outputCap, requestedThinkingBudget:reading.requestedThinkingBudget, ...(reading.finalization && {finalization: reading.finalization})});
    onProgress?.(progress);
  });
  function kill() {
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
  }
  signal?.addEventListener('abort', kill, { once: true });
  let expired = false;
  const timer = setTimeout(() => { expired = true; kill(); }, budget.timeoutMs);
  let diagnostic = '';
  stderr.setEncoding('utf8').on('data', data => { diagnostic = (diagnostic + data).slice(-2000); });
  const closed = once(child, 'close');
  // Observe spawn errors immediately, even while draining stdout.
  void closed.catch(() => {});
  let text = '', reason = '', buffer = '', turns = 0, outputTokens = 0, inputTokens = 0;
  let settled = false, firstWrite = false;
  let modelError = '';
  const evidence = new Map<string, CheckEvidence>();
  const pendingWrites = new Map<string, string>();
  const changedFiles = new Map<string, {path:string; toolCallId:string}>();
  const pendingChecks = new Map<string, string>();
  try {
    for await (const data of stdout.setEncoding('utf8')) {
      buffer += data;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        const e = JSON.parse(line);
        if (e.type === 'session') traceEvent('pi.start', { sessionId: e.id });
        if (e.type === 'message_end' && e.message.role === 'assistant') {
          const m = e.message;
          turns++;
          inputTokens += m.usage?.input ?? 0;
          outputTokens += m.usage?.output ?? 0;
          progress.lastTurnTokens = m.usage?.totalTokens > 0 ? m.usage.totalTokens : null;
          progress.outputTokens = outputTokens;
          progress.inputTokens = inputTokens;
          reason = m.stopReason;
          modelError = m.errorMessage ?? '';
          text = m.content.filter((b: {type: string}) => b.type === 'text').map((b: {text: string}) => b.text).join('');
          const turn = workerTurn(progress.turns, turns);
          recordResponse(turn, reason, text, m.usage, progress.agent);
          progress.activity = turn.phase;
          onProgress?.(progress);
          traceEvent('pi.turn', { turn: turns, model: m.responseModel ?? m.model, usage: m.usage, stopReason: reason,
            answerChars: text.length, text: workflowReview ? text : text.slice(0, 4000), error: m.errorMessage });
        }
        if (e.type === 'tool_execution_start' || e.type === 'tool_execution_end') {
          let toolStatus = e.type === 'tool_execution_start' ? 'running' : e.isError ? 'failed' : 'ok';
          if (e.toolName === 'run_check' && e.type === 'tool_execution_start' && checks.some(check => check.id === e.args?.id)) {
            pendingChecks.set(e.toolCallId, e.args.id);
          }
          const id = pendingChecks.get(e.toolCallId);
          if (e.type === 'tool_execution_end' && id) {
            pendingChecks.delete(e.toolCallId);
            const details = e.result?.details;
            const exitCode = details?.id === id && Number.isInteger(details.exitCode) ? details.exitCode as number : null;
            const receipt = {id, toolCallId: e.toolCallId, exitCode, passed: !e.isError && exitCode === 0 && !details.killed && !details.truncated,
              summary: String(details?.summary ?? e.result?.content?.[0]?.text ?? '').slice(-600)};
            if (!receipt.passed) toolStatus = 'failed';
            evidence.set(id, receipt);
            progress.receipts = [...evidence.values()];
            traceEvent('check.result', receipt);
          }
          progress.activity = `${e.toolName} · ${toolStatus}`;
          const toolTurn = workerTurn(progress.turns, turns);
          recordTool(toolTurn, e.toolCallId, e.toolName, e.args, toolStatus,
            toolStatus === 'failed' ? e.result?.content?.find((part: {type:string}) => part.type === 'text')?.text : undefined);
          onProgress?.(progress);
          if (e.type === 'tool_execution_start' && ['write', 'edit'].includes(e.toolName) && typeof e.args?.path === 'string') {
            pendingWrites.set(e.toolCallId, relative(cwd, resolve(cwd, e.args.path)));
          }
          if (e.type === 'tool_execution_end' && pendingWrites.has(e.toolCallId)) {
            const path = pendingWrites.get(e.toolCallId);
            if (path && !e.isError) changedFiles.set(path, {path, toolCallId:e.toolCallId});
            pendingWrites.delete(e.toolCallId);
          }
          if (e.type === 'tool_execution_start' && ['write','edit'].includes(e.toolName) && !firstWrite) {
            firstWrite = true;
            traceEvent('pi.first_write',{turn:turns, remainingOutputTokens:budget.maxTokens-outputTokens, path:e.args?.path});
          }
          const details = e.args ?? e.result?.content?.filter((b: {type: string}) => b.type === 'text');
          traceEvent(e.type, { turn: turns, id: e.toolCallId, tool: e.toolName, durationMs: e.durationMs,
            isError: e.isError, toolStatus, ...(e.type === 'tool_execution_start'
              ? {target:toolTurn.tools.find(call => call.id === e.toolCallId)?.target}
              : {observation:e.result?.content?.find((part: {type:string}) => part.type === 'text')?.text?.slice(0,140)}),
            detail: JSON.stringify(details ?? '').slice(0, 1600) });
        }
        if (e.type === 'agent_settled') settled = !e.aborted;
      }
      if (buffer.length > 8_000_000) throw new Error('Pi JSONL record too large');
    }
    const [code] = await closed;
    let verifiedTrial = true;
    let trialUsage: string | undefined;
    if (trialSpecialty) {
      const active = trialSpecialty === 'workflow-lifecycle';
      const requested = active ? reviewThinkingBudget(outputCap) : null;
      const turn = progress.turns.at(-1);
      trialUsage = diagnoseUsage(splashProbe ?? null, requested, turn?.reasoningTokens ?? null, outputTokens);
      verifiedTrial = matchesPrefixJob(splashProbe ?? null, active, requested) &&
        turn?.requestBudget?.admitted === true && (turn.requestBudget.requestedThinkingBudget ?? null) === requested &&
        trialUsage === (active ? 'both counts within requested budget' : 'usage observed without a requested budget');
      traceEvent('review.prefix_trial', {specialty:trialSpecialty, verified:verifiedTrial, requested, usage:trialUsage,
        expectedPrefix:active ? 'inkling-explicit' : 'stock', outputCap, observation:splashProbe ?? null});
    }
    signal?.throwIfAborted();
    if (expired) throw new Error(`Pi exceeded ${budget.timeoutMs} ms`);
    if (code !== 0) throw new Error(`Pi exited ${code}: ${diagnostic}`);
    if (reason === 'length' && diagramDraft) {
      const last = progress.turns.at(-1);
      const failure = {status:'output_limit',answerChars:text.trim().length,reasoningTokens:last?.reasoningTokens ?? null,outputTokens:last?.outputTokens ?? null};
      traceEvent('diagram.result',failure);
      throw new Error(`Diagram draft reached its output limit (${failure.reasoningTokens ?? 'unreported'} reasoning tokens, ${failure.outputTokens ?? 'unreported'} output tokens, ${failure.answerChars} answer characters).`);
    }
    if (buffer.trim() || !settled || reason !== 'stop' || !text.trim()) throw new Error(modelError || `Incomplete Pi session (stop reason: ${reason})`);
    if (!verifiedTrial) throw Error(`Unverified ${trialSpecialty} prefix trial. Check the observed prefix and engine budget. Usage: ${trialUsage}.`);
    if (outputTokens > budget.maxTokens) throw new Error('Pi exceeded the role output budget');
    if (diagramDraft) {
      let draft:ReturnType<typeof renderDiagram>;
      try { draft = renderDiagram(text); }
      catch (error) {
        traceEvent('diagram.result',{status:'invalid_draft',reason:String(error)});
        throw error;
      }
      if (draft.blocked) {
        traceEvent('diagram.result',{status:'insufficient_source_evidence',reason:draft.blocked,missingEvidence:draft.missingEvidence});
        workerTurn(progress.turns,turns).phase = 'Blocked · missing source evidence';
        onProgress?.(progress);
        text = JSON.stringify({status:'blocked',summary:draft.blocked});
      }
      else if (draft.markdown) {
        const file = writeRenderedDiagram(cwd,draft.markdown,turns,budget.maxTokens-outputTokens);
        changedFiles.set(file.path,file);
        recordTool(workerTurn(progress.turns,turns),file.toolCallId,'write',{path:file.path},'ok','Runtime diagram renderer');
        onProgress?.(progress);
        text = JSON.stringify({status:'ready',summary:`Rendered ${diagramPath}. Tester and reviewer verification pending.`,changedFiles:[diagramPath]});
      }
    }
    return { text, turns, inputTokens, outputTokens, changedFiles:[...changedFiles.values()], evidence: [...evidence.values()] };
  } finally {
    signal?.removeEventListener('abort', kill);
    metrics.close();
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) kill();
    await closed.catch(() => {});
  }
}

function writeRenderedDiagram(cwd:string,markdown:string,turn:number,remainingOutputTokens:number|null) {
  const id = randomUUID();
  const event = {turn,id,tool:'write',origin:'diagram renderer',target:diagramPath};
  traceEvent('pi.first_write',{turn,path:diagramPath,remainingOutputTokens,origin:event.origin});
  traceEvent('tool_execution_start',{...event,detail:JSON.stringify({path:diagramPath})});
  try {
    writeDiagram(cwd,markdown,profiles.documenter.tools.split(','));
  } catch (error) {
    traceEvent('diagram.result',{status:error instanceof DiagramPermissionError ? 'write_denied' : 'write_failed',reason:String(error)});
    traceEvent('tool_execution_end',{...event,isError:true,toolStatus:'failed',observation:String(error)});
    throw new Error(`Diagram write failed: ${error instanceof Error ? error.message : error}`);
  }
  traceEvent('tool_execution_end',{...event,isError:false,toolStatus:'ok',observation:'Rendered and wrote the validated draft.'});
  traceEvent('diagram.result',{status:'written',path:diagramPath,receiptId:id});
  return {path:diagramPath,toolCallId:id};
}
