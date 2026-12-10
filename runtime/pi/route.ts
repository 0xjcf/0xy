import { reviewsWorkflow } from './workflow-review.mjs';
import { specialistAssignments } from './review-specialists.js';
import { runAssignedChecks } from './check-run.js';
import { revisionLimit } from './route-policy.js';
import { diagramContract,diagramPolicy,templatePolicy } from './workflow-diagram.mjs';
import { printedTools } from './tool-text.mjs';
import { latestFinding, recordDocumenterFinding } from './findings.js';
import { snapshotRoute } from './inspect.js';
import { checkRecipe } from './check-policy.mjs';
import type { ProgressListener } from './progress.js';
import type { Db } from '../../db/index.js';
import { createRun, finishRun, getProject, getRun, getTask, listRuns, listSlices, updateSliceStatus, updateTaskStatus,
  type AgentName } from '../../db/queries.js';
import { LOCAL_MODEL } from '../config.js';
import { loadSliceInputs, readFirstFiles, validateVerification } from './inputs.js';
import { maxSummaryChars, runPi, type CheckEvidence } from './session.js';
import { span, traceEvent } from '../tracing.js';

type Decision = 'ready' | 'revise' | 'blocked';
interface FileReceipt {path: string; toolCallId: string; runId: string}
interface Handoff { sliceId: string; runId: string; agent: AgentName; summary: string; evidence?: CheckEvidence[]; changedFiles?: FileReceipt[] }
interface State {
  accepted: Handoff[];
  repairs: Record<string, { feedback: Handoff; previous: Handoff; count: number }>;
  revisions: number;
}
interface Row { state: string; owner_pid: number | null; active_run: string | null }

function decision(text: string, agent: AgentName) {
  const printed = printedTools(text);
  if (printed.length) throw new Error(`Invalid ${agent} handoff: printed tool requests (${printed.join(', ')}) performed no action.`);
  const object = JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''));
  if (!object || !['ready', 'revise', 'blocked'].includes(object.status) ||
      typeof object.summary !== 'string' || !object.summary.trim() || object.summary.length > maxSummaryChars) {
    throw new Error(`Invalid handoff: expected status and a nonempty summary of at most ${maxSummaryChars} characters`);
  }
  object.writerRunId ??= object.builderRunId; // Accept handoffs produced with the original builder-only contract.
  if (object.status === 'revise' && (!['tester','reviewer'].includes(agent) || typeof object.writerRunId !== 'string')) {
    throw new Error('Revision requires a tester or reviewer and a writerRunId');
  }
  return object as { status: Decision; summary: string; writerRunId?: string; changedFiles?: unknown };
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

export async function routeTask(db: Db, taskId: string, onlySlice?: string, signal?: AbortSignal, onProgress?: ProgressListener, lifecyclePrefixTrial = false) {
  signal?.throwIfAborted();
  const task = getTask(db, taskId);
  if (!task) throw new Error(`Unknown task ${taskId}`);
  const workspace = db.prepare('SELECT path FROM project_workspaces WHERE project_id=?').get(task.project_id) as {path: string} | undefined;
  const cwd = workspace?.path ?? process.cwd();
  const project = getProject(db, task.project_id);
  if (!project) throw new Error(`Unknown project ${task.project_id}`);
  validateVerification(db, taskId);
  const context = db.prepare('SELECT scope,constraints_text AS constraints FROM task_context WHERE task_id=?').get(taskId) as
    {scope:string; constraints:string} | undefined;
  const slices = listSlices(db, taskId);
  if (lifecyclePrefixTrial) {
    const slice = slices.find(s => s.id === onlySlice);
    const checks = slice ? loadSliceInputs(db, taskId, slice.id)?.checks ?? [] : [];
    if (!slice || !reviewsWorkflow(slice.agent, checks) ||
        !specialistAssignments(checks.filter(c => !c.argv)).some(job => job.specialty === 'workflow-lifecycle'))
      throw new Error('The lifecycle prefix trial requires a single workflow reviewer slice with an assigned lifecycle check.');
  }
  const edges = db.prepare(`SELECT slice_id, upstream_id FROM slice_dependencies
    JOIN slices ON slices.id=slice_id WHERE task_id=?`).all(taskId) as {slice_id: string; upstream_id: string}[];
  const dependencies = (id: string) => edges.filter(e => e.slice_id === id).map(e => e.upstream_id);
  function ancestors(id: string) {
    const found = new Set<string>();
    const queue = dependencies(id);
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (!found.has(next)) { found.add(next); queue.push(...dependencies(next)); }
    }
    return found;
  }
  const persist = (state: State, run: string | null) => db.prepare(
    'UPDATE pi_chains SET state=?,active_run=? WHERE task_id=? AND owner_pid=?'
  ).run(JSON.stringify(state), run, taskId, process.pid);

  const state = db.transaction(() => {
    const row = db.prepare('SELECT * FROM pi_chains WHERE task_id=?').get(taskId) as Row | undefined;
    if (row?.owner_pid && alive(row.owner_pid)) throw new Error('Pi chain already running for this task');
    if (row?.active_run) {
      const interrupted = getRun(db, row.active_run);
      finishRun(db, row.active_run, { status: 'failed', error: 'Previous Pi route interrupted' });
      if (interrupted?.slice_id) updateSliceStatus(db, interrupted.slice_id, 'blocked');
    }
    const initial: State = { accepted: [], repairs: {}, revisions: 0 };
    const state: State = row ? JSON.parse(row.state) : initial;
    // Seed compact evidence for slices completed before routing through Pi.
    for (const slice of slices) {
      if (!['done','review'].includes(slice.status) || state.accepted.some(h => h.sliceId === slice.id)) continue;
      const run = listRuns(db, slice.id).find(r => r.status === 'completed' && r.output);
      if (run?.output) {
        let saved: Partial<Handoff> | null = null;
        try { saved = JSON.parse(run.output); } catch { /* Older direct workers returned text. */ }
        state.accepted.push({agent:slice.agent, runId:run.id, sliceId:slice.id,
          summary: typeof saved?.summary === 'string' ? saved.summary : run.output.slice(0, maxSummaryChars),
          ...(Array.isArray(saved?.evidence) && {evidence:saved.evidence}),
          ...(Array.isArray(saved?.changedFiles) && {changedFiles:saved.changedFiles})});
      }
    }
    if (onlySlice && state.accepted.some(h => h.sliceId === onlySlice)) {
      const affected = slices.filter(s => s.id === onlySlice || ancestors(s.id).has(onlySlice));
      const ids = new Set(affected.map(s => s.id));
      state.accepted = state.accepted.filter(h => !ids.has(h.sliceId));
      for (const s of affected) updateSliceStatus(db, s.id, 'pending');
    }
    db.prepare(`INSERT INTO pi_chains(task_id,state,owner_pid) VALUES(?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET state=excluded.state,owner_pid=excluded.owner_pid,active_run=NULL`)
      .run(taskId, JSON.stringify(state), process.pid);
    return state;
  }).immediate();

  let dispatched = 0;
  try {
    while (true) {
      const remaining = listSlices(db, taskId).filter(s => !['review','done'].includes(s.status) && (!onlySlice || s.id === onlySlice));
      if (!remaining.length) break;
      const slice = remaining.find(s => dependencies(s.id).every(id => state.accepted.some(h => h.sliceId === id)));
      if (!slice) throw new Error('Slice dependencies are incomplete or missing handoff evidence');
      const repair = state.repairs[slice.id];
      if (repair && repair.count > revisionLimit) {
        if (!onlySlice) throw new Error(`Revision limit exhausted for ${slice.id}. Inspect feedback before explicitly retrying this slice.`);
        repair.count = 0;
      }
      const prior = state.accepted.filter(h => dependencies(slice.id).includes(h.sliceId));
      const feedback = repair?.feedback ?? null;
      const inputs = loadSliceInputs(db, taskId, slice.id);
      const sourceIds = ancestors(slice.id);
      const sources = state.accepted.filter(h => sourceIds.has(h.sliceId));
      const writerSources = sources.filter(h => h.agent === 'builder' || h.agent === 'documenter');
      const baselines = ['tester','reviewer'].includes(slice.agent) ? writerSources.flatMap(source => {
        const upstream = latestFinding(db,source.sliceId);
        return upstream?.status === 'verified' ? [upstream.baseline] : [];
      }) : [];
      const checkIds = new Set(inputs?.checks.map(check => check.id));
      const evidenceSources = sources.filter(h => dependencies(slice.id).includes(h.sliceId) ||
        loadSliceInputs(db, taskId, h.sliceId)?.checks.some(check => checkIds.has(check.id)));
      const readsEvidence = slice.agent === 'reviewer' || slice.agent === 'documenter';
      const projection = inputs ? {
        ...(context ?? {scope: task.description.split('\nAcceptance checks\n')[0]}),
        readFirst: inputs.readFirst,
        checks: inputs.checks.map(({id, criterion, argv}) => slice.agent === 'tester' ? {id, criterion, argv} : {id, criterion}),
        changedFiles: evidenceSources.flatMap(h => h.changedFiles ?? []),
        ...(readsEvidence && {receipts: sources.filter(h => h.agent === 'tester').flatMap(h => (h.evidence ?? [])
          .filter(receipt => checkIds.has(receipt.id)).map(receipt => ({runId:h.runId, ...receipt})))}),
        upstream: prior.map(({sliceId,runId,agent,summary}) => ({sliceId,runId,agent,summary})),
      } : {acceptance:task.description, upstream:prior};
      const previousFinding = slice.agent === 'documenter' ? latestFinding(db,slice.id) : undefined;
      const contract = diagramContract(cwd,slice.agent,slice.description,inputs?.checks ?? []);
      // A revision needs a fresh author to address the tester or reviewer feedback.
      const artifactContract = feedback && contract === templatePolicy ? diagramPolicy : contract;
      const checkRun = slice.agent === 'tester' && !!inputs?.checks.length && inputs.checks.every(check => Array.isArray(check.argv));
      const executor = checkRun ? 'checks' : artifactContract === templatePolicy ? 'template' : undefined;
      const observed:CheckEvidence[] = [];
      const finding = previousFinding?.status === 'open' ? {...previousFinding,...(artifactContract && {change:artifactContract})} : undefined;
      const prompt = JSON.stringify({project:{id:project.id, name:project.name}, taskId, sliceId:slice.id, task:task.title,
        slice:slice.title, assignment:slice.description, ...projection, ...(artifactContract && {artifactContract}), ...(finding && {finding}),
        ...(['reviewer','tester'].includes(slice.agent) && {writerSources:writerSources.map(({sliceId,runId,agent}) => ({sliceId,runId,agent}))}),
        previous:repair?.previous, feedback});
      const run = db.transaction(() => {
        const r = createRun(db, { sliceId: slice.id, agent: slice.agent, provider: executor ? 'factory' : 'omlx', model: executor ? null : LOCAL_MODEL, input: prompt });
        updateTaskStatus(db, taskId, 'in_progress');
        updateSliceStatus(db, slice.id, 'in_progress');
        persist(state, r.id);
        return r;
      }).immediate();
      dispatched++;
      try {
        await span('slice', { projectId: project.id, taskId, sliceId: slice.id, runId: run.id, agent: slice.agent,
          upstreamRunIds: prior.map(h => h.runId), feedbackRunId: feedback?.runId, revisions: state.revisions }, async () => {
          if (!executor && Buffer.byteLength(prompt) > 8000) throw new Error('Task and upstream handoffs exceed 8000 bytes');
          if (slice.agent === 'tester') {
            if (!inputs?.checks.length) throw new Error('Assign a named acceptance check before running this tester slice.');
            for (const check of inputs.checks) checkRecipe(check.argv, cwd);
          }
          if (inputs) readFirstFiles(inputs.readFirst, cwd);
          const focus = {id:slice.id, assignment:slice.description, readFirst:inputs?.readFirst ?? [],
            checkIds:[...checkIds], upstreamRuns:prior.map(h => h.runId), feedbackRun:feedback?.runId ?? null};
          const result = checkRun && inputs ? await runAssignedChecks(slice,run.id,prompt,cwd,inputs.checks,observed,signal) : await runPi(slice, run.id, prompt, cwd, signal, inputs?.checks, onProgress && (progress => {
            progress.slice = focus;
            onProgress(progress);
          }), lifecyclePrefixTrial);
          const verdict:ReturnType<typeof decision> = 'summary' in result ? {status:'ready',summary:result.summary} : decision(result.text, slice.agent);
          if (finding && verdict.status === 'ready' && !result.changedFiles.some(f => !finding.target || f.path === finding.target))
            throw new Error(finding.verify);
          const modelDecision = verdict.status;
          if (slice.agent === 'tester' && inputs && verdict.status === 'ready') {
            const missing = inputs.checks.filter(check => !result.evidence.some(e => e.id === check.id));
            if (missing.length) throw new Error(`Missing execution evidence for ${missing.map(check => check.id).join(', ')}`);
            const failed = result.evidence.filter(e => !e.passed);
            if (failed.length) {
              const message = `Assigned check failed: ${failed.map(e => e.id).join(', ')}`;
              const owners = writerSources.filter(source => {
                const owned = loadSliceInputs(db, taskId, source.sliceId)?.checks ?? [];
                return failed.every(receipt => owned.some(check => check.id === receipt.id));
              });
              const target = owners.length === 1 ? owners[0] : undefined;
              if (!target) throw new Error(`${message}. Cannot identify one upstream writer owning the failed checks.`);
              verdict.status = 'revise';
              verdict.summary = message;
              verdict.writerRunId = target.runId;
            }
          }
          const files = new Map(repair?.previous.changedFiles?.map(file => [file.path, file]));
          for (const file of result.changedFiles) files.set(file.path, {...file, runId:run.id});
          if (verdict.changedFiles !== undefined && (!Array.isArray(verdict.changedFiles) ||
              verdict.changedFiles.some(path => typeof path !== 'string' || !files.has(path)))) {
            throw new Error('Changed-file claim has no successful edit or write receipt');
          }
          const handoff = {agent: slice.agent, sliceId: slice.id, runId: run.id, summary: verdict.summary,
            ...('reviewFindings' in result && {findings:result.reviewFindings}),
            ...(files.size ? {changedFiles:[...files.values()]} : {}),
            ...(result.evidence.length ? {evidence: result.evidence} : {})};
          const writer = writerSources.find(h => h.runId === verdict.writerRunId);
          if (verdict.status === 'revise' && !writer) throw new Error('Revision target must identify an upstream builder or documenter run');
          const target = writer && {writerRunId:writer.runId, ...(writer.agent === 'builder' && {builderRunId:writer.runId})};
          traceEvent('handoff', { ...handoff, decision: verdict.status, ...(executor ? {executor} : 'specialistCount' in result ? {executor:'specialists',specialistCount:result.specialistCount} : {modelDecision}), ...target });
          if (verdict.status === 'blocked') throw new Error(verdict.summary);
          db.transaction(() => {
            if (verdict.status === 'revise' && writer) {
              state.revisions++;
              const count = (state.repairs[writer.sliceId]?.count ?? 0) + 1;
              state.repairs[writer.sliceId] = { feedback: handoff, previous: writer, count };
              const affected = slices.filter(s => s.id === writer.sliceId || ancestors(s.id).has(writer.sliceId)).map(s => s.id);
              state.accepted = state.accepted.filter(h => !affected.includes(h.sliceId));
              for (const id of affected) updateSliceStatus(db, id, id === writer.sliceId && count > revisionLimit ? 'blocked' : 'pending');
            } else {
              state.accepted = state.accepted.filter(h => h.sliceId !== slice.id);
              state.accepted.push(handoff);
              updateSliceStatus(db, slice.id, 'review');
            }
            finishRun(db, run.id, { status: 'completed', output: JSON.stringify({status:verdict.status, ...target, ...handoff}) });
            if (finding) recordDocumenterFinding(db,run.id,finding);
            persist(state, null);
          }).immediate();
          if (verdict.status === 'revise' && Object.values(state.repairs).some(r => r.feedback.runId === run.id && r.count > revisionLimit)) {
            throw new Error(`Revision limit exhausted: ${verdict.summary}`);
          }
          if (baselines.length) traceEvent('rsi.verification',{
            baselines,role:slice.agent,sliceId:slice.id,runId:run.id,decision:verdict.status,summary:verdict.summary,
            checks:result.evidence,
          });
          return verdict;
        }, v => v, db);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        db.transaction(() => {
          finishRun(db, run.id, { status: 'failed', error: message, ...(observed.length && {output:JSON.stringify({status:'blocked',evidence:observed})}) });
          if (baselines.length) traceEvent('rsi.verification',{
            baselines,role:slice.agent,sliceId:slice.id,runId:run.id,decision:'blocked',summary:message.slice(0,400),checks:observed,
          });
          if (slice.agent === 'documenter') recordDocumenterFinding(db,run.id,finding);
          updateSliceStatus(db, slice.id, 'blocked');
          updateTaskStatus(db, taskId, 'blocked');
          persist(state, null);
        }).immediate();
        throw error;
      }
      if (onlySlice) break;
    }
    const all = listSlices(db, taskId);
    const pending = all.some(s => !['review','done'].includes(s.status));
    const taskStatus = all.some(s => s.status === 'blocked') ? 'blocked' :
      dispatched ? (pending ? 'in_progress' : 'review') : task.status;
    updateTaskStatus(db, taskId, taskStatus);
    return { dispatched, revisions: state.revisions, taskStatus, route:snapshotRoute(db,taskId,'run end') };
  } finally {
    try {
      const snapshot = snapshotRoute(db,taskId,'run end');
      if (snapshot) traceEvent('route.state',snapshot);
    } finally {
      db.prepare('UPDATE pi_chains SET owner_pid=NULL WHERE task_id=? AND owner_pid=?').run(taskId, process.pid);
    }
  }
}
