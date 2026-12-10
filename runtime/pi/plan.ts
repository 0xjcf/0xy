import { checkRecipe } from './check-policy.mjs';
import { plannerToolAnswer, textToolRequests } from './turns.js';
import type { ProgressListener } from './progress.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { migrate, openDb, type Db } from '../../db/index.js';
import { createProject, createTask, createSlice, getProject, listSlices, listTasks, type AgentName } from '../../db/queries.js';
import { readFirstFiles, validateVerification, type AcceptanceCheck } from './inputs.js';
import { renderBrief } from './task-review.js';
import { loadConfig, LOCAL_MODEL } from '../config.js';
import { currentTraceId, span } from '../tracing.js';
import { promptTemplateHash } from './metadata.js';
import { runPiSession } from './session.js';

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Planner omitted ${field}`);
  return value.trim();
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a planner JSON object');
  return value as Record<string, unknown>;
}

function worker(value: unknown): Exclude<AgentName, 'planner'> {
  if (value === 'builder' || value === 'tester' || value === 'reviewer' || value === 'documenter') return value;
  throw new Error('Invalid worker role in planner output');
}

function saveTask(db: Db, projectId: string, value: unknown, cwd: string) {
  const spec = object(value);
  if (!Array.isArray(spec.acceptance) || !spec.acceptance.length) throw new Error('Task requires acceptance checks');
  if (!Array.isArray(spec.slices) || !spec.slices.length) throw new Error('Task requires assigned slices');
  const checks = new Map<string, AcceptanceCheck>();
  for (const entry of spec.acceptance) {
    const item = object(entry);
    const id = text(item.id, 'check id');
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || checks.has(id)) throw new Error(`Invalid or duplicate check ID ${id}`);
    const criterion = text(item.criterion, 'criterion');
    if (item.argv !== undefined) checkRecipe(item.argv, cwd);
    checks.set(id, {id, criterion, ...(item.argv ? {argv: item.argv as string[]} : {})});
  }
  const design = typeof spec.brief === 'string' ? text(spec.brief, 'brief') : object(spec.brief);
  const brief = renderBrief(typeof design === 'string' ? design : {
    outcome:text(design.outcome,'brief outcome'), currentState:text(design.currentState,'current behavior'),
    scope:text(design.scope,'brief scope'), constraints:text(design.constraints,'brief constraints'),
  }, [...checks.values()]);
  const task = createTask(db, { projectId, title: text(spec.title, 'task title'), description: brief,
    team: [...new Set(spec.slices.map(v => worker(object(v).role)))].join(',') });
  db.prepare('INSERT INTO task_context VALUES (?,?,?)').run(task.id,
    typeof design === 'string' ? design : design.scope, typeof design === 'string' ? '' : design.constraints);
  const insertCheck = db.prepare('INSERT INTO task_checks VALUES (?,?,?,?)');
  for (const check of checks.values()) insertCheck.run(task.id, check.id, check.criterion, check.argv ? JSON.stringify(check.argv) : null);
  const assigned = new Set<string>();
  const ids = new Map<string, string>();
  const slices = spec.slices.map(value => {
    const item = object(value);
    const key = text(item.key, 'slice key');
    if (ids.has(key)) throw new Error(`Duplicate slice key ${key}`);
    const refs = item.dependsOn ?? [];
    if (!Array.isArray(refs)) throw new Error('dependsOn must be an array of slice keys');
    const dependsOn = refs.map(ref => {
      const upstream = ids.get(text(ref, 'dependency'));
      if (!upstream) throw new Error(`Unknown or out-of-order dependency ${ref}`);
      return upstream;
    });
    const slice = createSlice(db, { taskId: task.id, agent: worker(item.role), title: text(item.title, 'slice title'),
      description: text(item.assignment, 'slice assignment'), dependsOn });
    if (!Array.isArray(item.checkIds) || !item.checkIds.length) throw new Error(`Missing assigned check IDs for ${key}`);
    const checkIds = item.checkIds.map(ref => text(ref, 'assigned check ID'));
    if (new Set(checkIds).size !== checkIds.length) throw new Error(`Duplicate assigned check for ${key}`);
    for (const id of checkIds) {
      const check = checks.get(id);
      if (!check || (slice.agent === 'tester' && !check.argv)) throw new Error(`Unknown or non-executable check ${id} for ${key}`);
      assigned.add(id);
    }
    const readFirst = readFirstFiles(item.readFirst ?? [], cwd);
    db.prepare('INSERT INTO slice_inputs VALUES (?,?,?)').run(slice.id, JSON.stringify(checkIds), JSON.stringify(readFirst));
    ids.set(key, slice.id);
    return {sliceId: slice.id, role: slice.agent, title: slice.title, assignment: slice.description, checkIds, readFirst, dependsOn};
  });
  if (assigned.size !== checks.size) throw new Error('Every acceptance check needs an assigned slice');
  validateVerification(db, task.id);
  return {taskId: task.id, title: task.title, brief, acceptance: [...checks.values()], slices};
}

// Reuse only a fixed strategy from a correction that produced a committed task.
function priorPlannerRecovery(db: Db, projectId: string) {
  return db.prepare(`SELECT p.trace_id AS traceId, json_extract(r.input,'$.finalization.correction') AS reason
    FROM trace_spans p JOIN trace_spans s ON s.parent_id=p.span_id AND s.operation='pi.session'
    JOIN trace_spans r ON r.parent_id=s.span_id AND r.operation='pi.request'
    JOIN trace_spans c ON c.parent_id=s.span_id AND c.operation='pi.config'
    WHERE p.operation='pi.plan' AND p.status='completed' AND json_extract(p.outcome,'$.tasks[0].taskId') IS NOT NULL
      AND json_extract(s.input,'$.projectId')=? AND json_extract(c.input,'$.model')=?
      AND json_extract(c.input,'$.promptTemplateHash')=?
      AND json_extract(r.input,'$.finalization.correction') IN ('length','format','clarification')
    ORDER BY p.rowid DESC LIMIT 1`).get(projectId,LOCAL_MODEL,promptTemplateHash('planner')) as
    {traceId:string; reason:string} | undefined;
}

export async function planProject(input: {goal: string; projectId?: string}, parent: {
  sessionId: string; toolCallId: string; cwd: string; userRequest?: string | undefined; signal?: AbortSignal | undefined; onProgress?: ProgressListener | undefined;
}, database?: Db) {
  parent.signal?.throwIfAborted();
  const goal = text(input.goal, 'project goal');
  const db = database ?? openDb(loadConfig().dbPath);
  try {
    migrate(db);
    let traceId: string | undefined;
    return await span('pi.plan', { parentSessionId: parent.sessionId, toolCallId: parent.toolCallId, goal }, async () => {
      traceId = currentTraceId();
      const project = db.transaction(() => {
        if (input.projectId !== undefined) {
          const existing = getProject(db, input.projectId);
          if (!existing) throw new Error(`Unknown project ${input.projectId}`);
          return existing;
        }
        const matches = db.prepare('SELECT project_id FROM project_workspaces WHERE path=?').all(resolve(parent.cwd)) as {project_id: string}[];
        if (matches.length > 1) throw new Error('Multiple projects use this workspace. Specify projectId.');
        const match = matches[0] && getProject(db, matches[0].project_id);
        return match ?? createProject(db, {name: basename(parent.cwd), description: goal, workspace: parent.cwd});
      }).immediate();
      const workspace = db.prepare('SELECT path FROM project_workspaces WHERE project_id=?').get(project.id) as {path: string} | undefined;
      const backlog = () => listTasks(db, project.id).map(t => ({id: t.id, title: t.title, status: t.status, brief: t.description,
        slices: listSlices(db, t.id).map(s => ({id: s.id, title: s.title, role: s.agent, assignment: s.description}))}));
      const existingTasks = backlog();
      const directory = mkdtempSync(join(tmpdir(), '0xy-plan-inputs-'));
      let result: Awaited<ReturnType<typeof runPiSession>>;
      try {
        const index = existingTasks.map((task, i) => {
          const file = `task-${i + 1}.md`;
          writeFileSync(join(directory, file), [task.title, `Saved task ${task.id} · ${task.status}`, task.brief, ...task.slices.map(slice =>
            `${slice.role} · ${slice.title}: ${slice.assignment}`)].join('\n\n'));
          return {id: task.id, title: task.title.slice(0, 100), status: task.status, file};
        });
        writeFileSync(join(directory, 'index.jsonl'), index.map(row => JSON.stringify(row)).join('\n'));
        const hasProjectBrief = Boolean(project.description && project.description !== goal);
        const externalBrief = hasProjectBrief && Buffer.byteLength(project.description) > 1500;
        if (externalBrief) writeFileSync(join(directory, 'project.md'), project.description);
        const longGoal = Buffer.byteLength(goal) > 3000;
        if (longGoal) writeFileSync(join(directory, 'goal.md'), goal);
        const userRequest = parent.userRequest?.trim();
        const separateRequest = Boolean(userRequest && userRequest !== goal);
        const requestFile = separateRequest && Buffer.byteLength(userRequest ?? '') > 3000;
        if (requestFile && userRequest) writeFileSync(join(directory, 'user-request.md'), userRequest);
        const priorRecovery = priorPlannerRecovery(db,project.id);
        const prompt = JSON.stringify({...(priorRecovery && {priorRecovery}), project: {id: project.id, name: project.name.slice(0, 160)},
          goal: longGoal ? 'Read goal.md in the input directory for the complete requested deliverable.' : goal,
          ...(separateRequest && (requestFile ? {userRequestFile:'user-request.md'} : {userRequest})),
          workspace: workspace?.path ?? parent.cwd,
          ...((requestFile || longGoal || externalBrief || index.length > 0) && {inputDirectory:directory}),
          ...(externalBrief ? {projectBriefFile:'project.md'} : hasProjectBrief && {projectBrief:project.description}), existingTasks: index.slice(0, 10), taskCount: index.length});
        result = await runPiSession('planner', {projectId: project.id, goalPreview:goal.slice(0,160), inputDirectory:directory, instanceId: randomUUID()},
          prompt, workspace?.path ?? parent.cwd, parent.signal, [], parent.onProgress);
      } finally {
        rmSync(directory, {recursive:true, force:true});
      }
      const leaked = textToolRequests(result.text);
      if (leaked) throw new Error(`Planner turn ${result.turns} returned ${leaked} tool request${leaked === 1 ? '' : 's'} as text instead of a plan. Those requests were never executed.`);
      const tool = plannerToolAnswer(result.text);
      if (tool) throw new Error(`Planner turn ${result.turns} returned an unexecuted ${tool} request as the answer. Expected a tasks array or a clarification question.`);
      const plan = object(JSON.parse(result.text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi, '')));
      if (plan.question !== undefined) return {projectId: project.id, traceId, question: text(plan.question, 'question'), tasks: []};
      const tasks = plan.tasks;
      if (!Array.isArray(tasks)) throw new Error('Expected a tasks array in the project plan');
      return db.transaction(() => {
        if (JSON.stringify(backlog()) !== JSON.stringify(existingTasks)) throw new Error('Project plan changed during planning. Retry against the updated backlog.');
        return { projectId: project.id, traceId, tasks: tasks.map(t => saveTask(db, project.id, t, workspace?.path ?? parent.cwd)) };
      }).immediate();
    }, result => result, db).catch(error => {
      throw new Error(`Planning failed${traceId ? ` (trace ${traceId})` : ''}: ${error instanceof Error ? error.message : String(error)}`, {cause: error});
    });
  } finally {
    if (!database) db.close();
  }
}
