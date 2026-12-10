import { latestFinding } from './findings.js';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { Db } from '../../db/index.js';
import { getProject, getTask, listSlices } from '../../db/queries.js';
import { renderPart } from '../prompts.js';
import { currentTraceId, span, traceEvent } from '../tracing.js';
import { checkRecipe } from './check-policy.mjs';
import { loadSliceInputs, readFirstFiles, validateVerification, type AcceptanceCheck } from './inputs.js';
import { profiles } from './roles.js';

export interface ReviewCaller {
  cwd: string;
  sessionId: string;
  toolCallId: string;
  onTrace?: (id: string) => void;
}
export interface Brief {
  outcome: string;
  currentState: string;
  scope: string;
  constraints: string;
}

export function renderBrief(design: Brief | string, checks: AcceptanceCheck[]) {
  const brief =
    typeof design === 'string'
      ? design
      : renderPart('brief-spec', {
          outcome: design.outcome,
          current_state: design.currentState,
          scope: design.scope,
          constraints: design.constraints,
        });
  return renderPart('task-brief', {
    brief,
    acceptance_checks: checks.map((c) => `- [${c.id}] ${c.criterion}`).join('\n'),
  });
}

function taskInWorkspace(db: Db, taskId: string, cwd: string) {
  const task = getTask(db, taskId);
  const workspace =
    task &&
    (db.prepare('SELECT path FROM project_workspaces WHERE project_id=?').get(task.project_id) as
      | { path: string }
      | undefined);
  if (!task || (workspace && resolve(workspace.path) !== resolve(cwd)))
    throw new Error(`Unknown task ${taskId} in this workspace`);
  return task;
}

function savedSlices(db: Db, taskId: string) {
  const edges = db.prepare('SELECT upstream_id FROM slice_dependencies WHERE slice_id=? ORDER BY upstream_id');
  return listSlices(db, taskId).map((slice) => ({
    ...(slice.agent === 'documenter' && {finding:latestFinding(db,slice.id)}),
    sliceId: slice.id,
    title: slice.title,
    role: slice.agent,
    status: slice.status,
    assignment: slice.description,
    dependsOn: (edges.all(slice.id) as { upstream_id: string }[]).map((row) => row.upstream_id),
  }));
}

function review(db: Db, taskId: string, cwd: string) {
  const task = taskInWorkspace(db, taskId, cwd);
  const project = getProject(db, task.project_id);
  if (!project) throw new Error('Missing project for task.');
  const context = db
    .prepare('SELECT scope,constraints_text AS constraints FROM task_context WHERE task_id=?')
    .get(taskId) as { scope: string; constraints: string } | undefined;
  const rows = db
    .prepare('SELECT check_id AS id,criterion,argv FROM task_checks WHERE task_id=? ORDER BY rowid')
    .all(taskId) as { id: string; criterion: string; argv: string | null }[];
  const acceptance: AcceptanceCheck[] = rows.map((c) => ({
    id: c.id,
    criterion: c.criterion,
    ...(c.argv && { argv: JSON.parse(c.argv) }),
  }));
  const slices = savedSlices(db, taskId).map((slice) => {
    const inputs = loadSliceInputs(db, taskId, slice.sliceId);
    const checkIds = inputs?.checks.map((check) => check.id) ?? [];
    const tools = slice.role === 'tester' && checkIds.length ? ['run_check'] : profiles[slice.role].tools.split(',');
    return { ...slice, checkIds, readFirst: inputs?.readFirst ?? [], tools };
  });
  const saved = {
    taskId,
    title: task.title,
    status: task.status,
    project: { id: project.id, brief: project.description },
    brief: task.description,
    context: context ?? null,
    acceptance,
    slices,
  };
  return { ...saved, revision: createHash('sha256').update(JSON.stringify(saved)).digest('hex') };
}

export function taskStatus(db: Db, cwd: string, taskId?: string, includeBrief = false) {
  if (includeBrief && !taskId) throw new Error('Supply a taskId to read its saved brief.');
  if (!taskId)
    return {
      tasks: db
        .prepare(`SELECT t.id,t.project_id,t.title,t.status FROM tasks t
    JOIN project_workspaces w ON w.project_id=t.project_id WHERE w.path=? ORDER BY t.rowid DESC LIMIT 50`)
        .all(resolve(cwd)),
    };
  return db.transaction(() => {
    if (includeBrief) return review(db, taskId, cwd);
    const task = taskInWorkspace(db, taskId, cwd);
    return {
      taskId,
      title: task.title,
      status: task.status,
      slices: savedSlices(db, taskId).map(({ assignment: _assignment, ...status }) => status),
    };
  })();
}

async function reviewSpan<T>(
  db: Db,
  operation: string,
  caller: ReviewCaller,
  input: object,
  work: () => Promise<T>,
  outcome: (result: T) => unknown,
) {
  let traceId: string | undefined;
  try {
    return await span(
      operation,
      { parentSessionId: caller.sessionId, toolCallId: caller.toolCallId, ...input },
      async () => {
        traceId = currentTraceId();
        caller.onTrace?.(traceId);
        return work();
      },
      outcome,
      db,
    );
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : error}${traceId ? ` (trace ${traceId})` : ''}`, {
      cause: error,
    });
  }
}

export async function readTaskStatus(db: Db, caller: ReviewCaller, taskId?: string, includeBrief = false) {
  return reviewSpan(
    db,
    'pi.task_status',
    caller,
    { taskId, includeBrief },
    async () => ({ ...taskStatus(db, caller.cwd, taskId, includeBrief), traceId: currentTraceId() }),
    (result) =>
      'tasks' in result
        ? { count: result.tasks.length }
        : {
            taskId,
            status: result.status,
            slices: result.slices.length,
            ...('revision' in result && { revision: result.revision }),
          },
  );
}

export interface Amendment {
  taskId: string;
  revision: string;
  brief?: Brief;
  checks?: { id: string; criterion: string; argv?: string[] | null }[];
  slices?: {
    sliceId: string;
    assignment?: string;
    checkIds?: string[];
    readFirst?: string[];
    dependsOn?: string[];
  }[];
}

function pendingReview(db: Db, input: Amendment, cwd: string) {
  const saved = review(db, input.taskId, cwd);
  if (!db.prepare('SELECT 1 FROM project_workspaces WHERE project_id=?').get(saved.project.id))
    throw new Error('The task needs a registered workspace before amendment.');
  if (
    saved.status !== 'pending' ||
    saved.slices.some((s) => s.status !== 'pending') ||
    db
      .prepare('SELECT 1 FROM runs JOIN slices ON slices.id=runs.slice_id WHERE slices.task_id=? LIMIT 1')
      .get(input.taskId) ||
    db.prepare('SELECT 1 FROM pi_chains WHERE task_id=? AND owner_pid IS NOT NULL').get(input.taskId)
  )
    throw new Error('Only a pending task with no dispatched runs can be amended.');
  if (saved.revision !== input.revision)
    throw new Error('The saved plan changed. Read the current brief before amending.');
  return saved;
}

function unique(ids: string[], what: string) {
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate ${what}`);
}

function updatePlan(db: Db, input: Amendment, cwd: string) {
  const before = pendingReview(db, input, cwd);
  const { taskId, brief, checks = [], slices = [] } = input;
  if (!brief && !checks.length && !slices.length) throw new Error('No amendments supplied.');
  unique(
    checks.map((c) => c.id),
    'check ID',
  );
  unique(
    slices.map((s) => s.sliceId),
    'slice ID',
  );
  const acceptance = new Map(before.acceptance.map((c) => [c.id, c]));
  for (const check of checks) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(check.id) || !check.criterion.trim())
      throw new Error('Invalid check ID or criterion.');
    const argv = check.argv === undefined ? acceptance.get(check.id)?.argv : check.argv;
    if (argv != null) checkRecipe(argv, cwd);
    acceptance.set(check.id, { id: check.id, criterion: check.criterion, ...(argv && { argv }) });
    db.prepare(`INSERT INTO task_checks VALUES (?,?,?,?) ON CONFLICT(task_id,check_id)
      DO UPDATE SET criterion=excluded.criterion,argv=excluded.argv`).run(
      taskId,
      check.id,
      check.criterion,
      argv ? JSON.stringify(argv) : null,
    );
  }
  if (brief || checks.length) {
    // Legacy free-text briefs have no separately stored sections. Keep their body intact.
    const oldFooter = renderBrief('', before.acceptance).trimStart();
    const body = before.brief.endsWith(oldFooter)
      ? before.brief.slice(0, -oldFooter.length).trimEnd()
      : before.brief;
    if (brief && Object.values(brief).some((value) => !value.trim()))
      throw new Error('All four brief sections are required.');
    db.prepare("UPDATE tasks SET description=?,updated_at=datetime('now') WHERE id=?").run(
      renderBrief(brief ?? body, [...acceptance.values()]),
      taskId,
    );
    if (brief)
      db.prepare(`INSERT INTO task_context VALUES (?,?,?) ON CONFLICT(task_id)
      DO UPDATE SET scope=excluded.scope,constraints_text=excluded.constraints_text`).run(
        taskId,
        brief.scope,
        brief.constraints,
      );
  }
  for (const patch of slices) {
    const slice = before.slices.find((s) => s.sliceId === patch.sliceId);
    if (!slice) throw new Error(`Unknown slice in task: ${patch.sliceId}`);
    if (patch.assignment !== undefined) {
      if (!patch.assignment.trim()) throw new Error('Empty slice assignment.');
      db.prepare("UPDATE slices SET description=?,updated_at=datetime('now') WHERE id=?").run(
        patch.assignment,
        slice.sliceId,
      );
    }
    if (patch.checkIds || patch.readFirst) {
      const ids = patch.checkIds ?? slice.checkIds;
      unique(ids, 'assigned check ID');
      if (!ids.length || ids.some((id) => !acceptance.has(id)))
        throw new Error('Slice needs valid assigned checks.');
      const files = readFirstFiles(patch.readFirst ?? slice.readFirst, cwd);
      db.prepare(`INSERT INTO slice_inputs VALUES (?,?,?) ON CONFLICT(slice_id) DO UPDATE SET
        check_ids=excluded.check_ids,read_first=excluded.read_first`).run(
        slice.sliceId,
        JSON.stringify(ids),
        JSON.stringify(files),
      );
    }
    if (patch.dependsOn) {
      unique(patch.dependsOn, 'dependency');
      db.prepare('DELETE FROM slice_dependencies WHERE slice_id=?').run(slice.sliceId);
      for (const dep of patch.dependsOn) {
        if (dep === slice.sliceId || !before.slices.some((s) => s.sliceId === dep))
          throw new Error('Invalid dependency in task.');
        db.prepare('INSERT INTO slice_dependencies VALUES (?,?)').run(slice.sliceId, dep);
      }
    }
  }
  const cycle = db
    .prepare(`WITH RECURSIVE paths(source,id) AS (
    SELECT slice_id,upstream_id FROM slice_dependencies JOIN slices ON slices.id=slice_id WHERE task_id=?
    UNION SELECT p.source,d.upstream_id FROM paths p JOIN slice_dependencies d ON d.slice_id=p.id
  ) SELECT 1 FROM paths WHERE source=id LIMIT 1`)
    .get(taskId);
  if (cycle) throw new Error('Slice dependency cycle.');
  const after = review(db, taskId, cwd);
  for (const check of after.acceptance) {
    const owners = after.slices.filter((s) => s.checkIds.includes(check.id));
    if (!owners.length || (!check.argv && owners.some((s) => s.role === 'tester')))
      throw new Error(`Invalid ownership for ${check.id}`);
  }
  validateVerification(db, taskId);
  if (after.revision === before.revision) throw new Error('The amendment makes no change.');
  return { before, after };
}

export async function amendTask(
  db: Db,
  caller: ReviewCaller,
  input: Amendment,
  approve: (input: Amendment) => Promise<boolean>,
  signal?: AbortSignal,
) {
  return reviewSpan(
    db,
    'pi.amend_task',
    caller,
    { taskId: input.taskId, revision: input.revision },
    async () => {
      pendingReview(db, input, caller.cwd);
      signal?.throwIfAborted();
      if (!(await approve(input))) throw new Error('Amendment was not approved.');
      signal?.throwIfAborted();
      return db
        .transaction(() => {
          const { before, after } = updatePlan(db, input, caller.cwd);
          traceEvent('task.amended', { taskId: input.taskId, patch: input, before, revision: after.revision });
          return { ...after, traceId: currentTraceId() };
        })
        .immediate();
    },
    (result) => ({ taskId: result.taskId, revision: result.revision, status: result.status }),
  );
}

/** Link the following coordinator model response to the tool read or amendment that supplied its input. */
export function recordReviewResponse(
  db: Db,
  traceId: string,
  sessionId: string,
  response: {
    startedAt: string;
    durationMs: number;
    model: string;
    stopReason: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
  },
) {
  db.prepare(`INSERT INTO trace_spans(span_id,trace_id,parent_id,operation,started_at,duration_ms,status,input,outcome)
    SELECT ?,trace_id,span_id,'pi.coordinator_response',?,?,?,?,'{}' FROM trace_spans
    WHERE trace_id=? AND parent_id IS NULL AND json_extract(input,'$.parentSessionId')=?`).run(
    randomUUID(),
    response.startedAt,
    response.durationMs,
    ['aborted', 'error'].includes(response.stopReason) ? 'failed' : 'completed',
    JSON.stringify(response),
    traceId,
    sessionId,
  );
}
