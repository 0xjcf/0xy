import { loadSliceInputs } from './inputs.js';
import { diagramContract } from './workflow-diagram.mjs';
// Findings are immutable trace events. Each attempt points back to its first failure.
import { readNeeds } from './document-evidence.mjs';
import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index.js';
import type { SourceReference } from './turns.js';

import { documenterExperiment } from './tool-text.mjs';
export { documenterExperiment };
export interface Finding {
  baseline: string;
  runId: string;
  sliceId: string;
  traceId: string;
  status: 'open' | 'verified';
  evidence: string;
  change: string;
  attemptedChange?: string;
  verify: string;
  target?: string;
  comparisonTrace?: string;
  sourceNeeds?: unknown[];
  missingEvidence?: {source:string; fact:string};
  followUp?: {
    fromRun:string;
    missingEvidence: {source:string; fact:string};
    addedPolicy: SourceReference[];
  };
}

/** v1 recorded the blocker fields in the model response; v2 also records them on the result. */
function sourceBlocker(result: {status?:string; missingEvidence?:Finding['missingEvidence']} | undefined, text?:string) {
  if (result?.status !== 'insufficient_source_evidence') return undefined;
  if (result.missingEvidence) return result.missingEvidence;
  try {
    const blocked = JSON.parse(text ?? '').blocked;
    if (typeof blocked?.source === 'string' && typeof blocked.fact === 'string')
      return {source:blocked.source as string, fact:blocked.fact as string};
  } catch { /* The original failure reason is still available in the finding. */ }
  return undefined;
}

function priorSession(db:Db, finding:Finding) {
  return db.prepare("SELECT span_id FROM trace_spans WHERE trace_id=? AND operation='pi.session' AND json_extract(input,'$.instanceId')=?").get(finding.traceId,finding.runId) as {span_id:string}|undefined;
}

export function latestFinding(db: Db, sliceId: string): Finding | undefined {
  const row = db.prepare("SELECT input FROM trace_spans WHERE operation='rsi.finding' AND json_extract(input,'$.sliceId')=? ORDER BY rowid DESC LIMIT 1").get(sliceId) as {input:string} | undefined;
  if (!row) return undefined;
  const finding:Finding = JSON.parse(row.input);
  // Historical events retain their tested policy. A fresh retry receives the current one.
  if (finding.status !== 'open') return finding;
  const slice = db.prepare('SELECT task_id,description,agent FROM slices WHERE id=?').get(sliceId) as {task_id:string;description:string;agent:string};
  const workspace = db.prepare('SELECT w.path FROM project_workspaces w JOIN tasks t ON t.project_id=w.project_id WHERE t.id=?').get(slice.task_id) as {path:string}|undefined;
  const contract = diagramContract(workspace?.path ?? process.cwd(),slice.agent,slice.description,loadSliceInputs(db,slice.task_id,sliceId)?.checks ?? []) ?? documenterExperiment;
  const previous = priorSession(db,finding);
  if (previous && !finding.missingEvidence && contract !== documenterExperiment) {
    const child = db.prepare('SELECT input FROM trace_spans WHERE parent_id=? AND operation=? ORDER BY rowid DESC LIMIT 1');
    const input = (op:string) => (child.get(previous.span_id,op) as {input:string}|undefined)?.input;
    const missing = sourceBlocker(JSON.parse(input('diagram.result') ?? 'null'),JSON.parse(input('pi.turn') ?? '{}').text);
    if (missing) finding.missingEvidence = missing;
  }
  const sourceNeeds = previous ? recordedWriteGates(db,previous.span_id).flatMap(g=>(g.needs ?? []).map((need:object)=>({...need,turn:g.turn,outcome:g.action}))) : [];
  return {...finding, change:contract, ...(sourceNeeds.length && {sourceNeeds})};
}

export function recordedWriteGates(db:Db,sessionSpan:string) {
  const rows = db.prepare(`SELECT g.input gate,t.input turn,r.input request FROM trace_spans g
    LEFT JOIN trace_spans t ON t.parent_id=g.parent_id AND t.operation='pi.turn' AND json_extract(t.input,'$.turn')=json_extract(g.input,'$.turn')
    LEFT JOIN trace_spans r ON r.parent_id=g.parent_id AND r.operation='pi.request' AND json_extract(r.input,'$.request')=json_extract(g.input,'$.turn')
    WHERE g.parent_id=? AND g.operation='pi.write_response_gate' ORDER BY g.rowid`).all(sessionSpan) as {gate:string;turn:string|null;request:string|null}[];
  return rows.map(row=>{
    const gate = JSON.parse(row.gate);
    const sources = JSON.parse(row.request ?? '{}').sources;
    const needs = readNeeds(JSON.parse(row.turn ?? '{}').text ?? '',sources ?? []);
    return needs.length ? {...gate,needs:needs.map(n=>sources ? n : {...n,coverage:'unrecorded'})} : gate;
  });
}

export function traceFindings(db: Db, traceId: string): Finding[] {
  return (db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='rsi.finding' ORDER BY rowid").all(traceId) as {input:string}[]).map(r => JSON.parse(r.input));
}

/** Derive the finding from this run's own tool receipts and final response. Safe to replay. */
export function recordDocumenterFinding(db: Db, runId: string, prior?: Finding) {
  const session = db.prepare("SELECT span_id,trace_id,input FROM trace_spans WHERE operation='pi.session' AND json_extract(input,'$.instanceId')=? AND json_extract(input,'$.agent')='documenter'").get(runId) as {span_id:string;trace_id:string;input:string} | undefined;
  if (!session || traceFindings(db,session.trace_id).some(f => f.runId === runId)) return;
  const scope = JSON.parse(session.input);
  const packet = JSON.parse(scope.prompt);
  const events = (db.prepare('SELECT operation,input FROM trace_spans WHERE parent_id=? ORDER BY rowid').all(session.span_id) as {operation:string;input:string}[]).map(row => ({op:row.operation,e:JSON.parse(row.input)}));
  const turns = events.filter(r => r.op === 'pi.turn');
  const starts = events.filter(r => r.op === 'tool_execution_start');
  const writes = starts.filter(r => ['write','edit'].includes(r.e.tool));
  const run = db.prepare('SELECT status,error,output FROM runs WHERE id=?').get(runId) as {status:string;error:string|null;output:string|null};
  const target = prior?.target ?? packet.assignment?.match(/\b(?:write|create|author|update|edit)\s+`?(docs\/[\w./-]+?\.(?:md|mmd|rst|txt|mermaid))\b/i)?.[1];
  const output = JSON.parse(run.output ?? '{}');
  const file = output.changedFiles?.find((f:{runId:string;path:string}) => f.runId === runId && (!target || f.path === target));
  const verified = run.status === 'completed' && output.status === 'ready' && file;
  const missingEvidence = sourceBlocker(events.find(r=>r.op==='diagram.result')?.e,turns.at(-1)?.e.text);
  if (!prior && !missingEvidence && (turns.at(-1)?.e.stopReason !== 'length' || writes.length || run.status !== 'failed')) return;
  const reads = starts.filter(r => r.e.tool === 'read');
  const paths = new Map<string,number>();
  for (const read of reads) paths.set(read.e.target,(paths.get(read.e.target) ?? 0)+1);
  const repeated = [...paths.entries()].filter(([,n]) => n>1).sort((a,b)=>b[1]-a[1])[0];
  const repeatedSummary = repeated ? ` (${repeated[1]} on ${repeated[0]})` : '';
  const shortened = events.filter(r => r.op === 'pi.request' && r.e.admitted && r.e.shortenedResults > 0).length;
  const corrections = events.filter(r => r.op === 'pi.write_response_gate');
  const gateEvidence = corrections.map(r => `T${r.e.turn} printed ${r.e.requested.join(', ')}; available: ${r.e.available.join(', ')}; ${r.e.action}.`).join(' ');
  const draftRequest = events.find(r=>r.op==='pi.request' && r.e.phase==='draft' && r.e.admitted);
  const supplied:SourceReference[] = draftRequest?.e.sources ?? [];
  let followUp:Finding['followUp'];
  if (prior?.missingEvidence && draftRequest) {
    const previous = priorSession(db,prior);
    const request = previous && db.prepare("SELECT input FROM trace_spans WHERE parent_id=? AND operation='pi.request' AND json_extract(input,'$.phase')='draft' AND json_extract(input,'$.admitted')=1 ORDER BY rowid DESC LIMIT 1").get(previous.span_id) as {input:string}|undefined;
    const old:SourceReference[] = JSON.parse(request?.input ?? '{}').sources ?? [];
    const addedPolicy = supplied.filter(s=>s.kind==='acceptance policy' && !old.some(p=>p.path===s.path && p.kind===s.kind && p.text===s.text));
    followUp = {fromRun:prior.runId,missingEvidence:prior.missingEvidence,addedPolicy};
  }
  const finding:Finding = {
    ...(missingEvidence && {missingEvidence}), ...(followUp && {followUp}),
    ...(prior && {comparisonTrace:prior.traceId}),
    ...(corrections.length && {sourceNeeds:corrections.flatMap(r=>(r.e.needs ?? []).map((need:object)=>({...need,turn:r.e.turn,outcome:r.e.action})))}),
    baseline:prior?.baseline ?? session.trace_id, traceId:session.trace_id, runId, sliceId:scope.sliceId,
    status:verified?'verified':'open',
    evidence:verified ? `Ready handoff with successful write to ${file.path} (${file.toolCallId}).` :
      `${draftRequest ? supplied.length+' supplied excerpts, ' : ''}${reads.length} ${draftRequest ? 'worker reads' : 'reads'}${repeatedSummary}, ${writes.length} write/edit attempts, ${shortened} admitted compacted requests. ${gateEvidence} ${run.error?.slice(0,400) ?? 'Expected write and ready handoff still missing.'}`,
    ...(packet.artifactContract ? {attemptedChange:packet.artifactContract} : packet.finding?.change === documenterExperiment && {attemptedChange:documenterExperiment}),
    change:packet.artifactContract ?? documenterExperiment, verify:`Successful write to ${target ?? 'the assigned document'} and a ready handoff. Tester and reviewer evaluate the deliverable separately.`,
    ...(target && {target}),
  };
  db.prepare("INSERT INTO trace_spans(span_id,trace_id,parent_id,operation,status,started_at,duration_ms,input) VALUES (?,?,?,'rsi.finding','completed',?,0,?)").run(randomUUID(),session.trace_id,session.span_id,new Date().toISOString(),JSON.stringify(finding));
  return finding;
}

export interface VerificationObservation {
  baselines: string[];
  role: string;
  sliceId: string;
  runId: string;
  decision: string;
  summary: string;
  checks: {id:string; passed:boolean}[];
}

export function traceVerification(db:Db, traceId:string): VerificationObservation[] {
  const rows = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='rsi.verification' ORDER BY rowid").all(traceId) as {input:string}[];
  return rows.map(({input}) => {
    const observation:VerificationObservation = JSON.parse(input);
    if (observation.role !== 'tester' || observation.decision !== 'blocked' || observation.checks.length) return observation;
    // Old blocked summaries omitted receipts. Replay only this attempt's observed checks.
    const receipts = db.prepare(`SELECT c.input FROM trace_spans c JOIN trace_spans s ON c.parent_id=s.span_id
      WHERE s.trace_id=? AND s.operation='pi.session' AND json_extract(s.input,'$.instanceId')=?
      AND c.operation='check.result' ORDER BY c.rowid`).all(traceId,observation.runId) as {input:string}[];
    const latest = new Map(receipts.map(row => {const check = JSON.parse(row.input); return [check.id,check] as const;}));
    return {...observation,checks:[...latest.values()]};
  });
}
