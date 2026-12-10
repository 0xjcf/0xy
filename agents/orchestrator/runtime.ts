#!/usr/bin/env node
import { openDb, migrate } from '../../db/index.js';
import { routeTask as routePiTask } from '../../runtime/pi/route.js';
import { inspectTrace, inspectTurns } from '../../runtime/pi/inspect.js';
import { span } from '../../runtime/tracing.js';
import { loadConfig, resolveModel } from '../../runtime/config.js';
import { createOrchestratorTools } from './tools.js';

/**
 * Orchestrator entry point.
 *
 * Usage:
 *   tsx agents/orchestrator/runtime.ts <command> [args...]
 *
 * Commands:
 *   init                         create/migrate the planning DB
 *   list-projects                list projects
 *   run-slice <sliceId>          execute one slice via its assigned agent
 *   route <taskId>               run every pending slice of a task (in order)
 */
async function main() {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  migrate(db);
  const tools = createOrchestratorTools(db);
  const [, , command, ...rest] = process.argv;

  const executor = process.env.FACTORY_EXECUTOR ?? (config.defaultProvider === 'omlx' ? 'pi' : 'direct');
  if (!['direct', 'pi'].includes(executor)) throw new Error('FACTORY_EXECUTOR must be pi or direct');
  try {
    switch (command) {
      case 'init':
        console.log(`planning store ready at ${config.dbPath}`);
        break;
      case 'list-projects':
        for (const p of tools.listProjects()) {
          console.log(`${p.id}  [${p.status}]  ${p.name}`);
        }
        break;
      case 'run-slice': {
        const sliceId = rest[0];
        if (!sliceId) throw new Error('run-slice <sliceId>');
        const slice = tools.getSlice(sliceId);
        if (!slice) throw new Error(`slice ${sliceId} not found`);
        await span('run-slice', { sliceId, executor }, async () => {
          if (executor === 'pi') await routePiTask(db, slice.task_id, sliceId);
          else await runSlice(tools, sliceId);
        }, undefined, db);
        break;
      }
      case 'route': {
        const taskId = rest[0];
        if (!taskId) throw new Error('route <taskId>');
        const outcome = await span('route', { taskId, executor }, () => executor === 'pi'
          ? routePiTask(db, taskId) : routeTask(tools, taskId), result => result, db);
        console.log(outcome);
        break;
      }
      case 'trace': {
        const id = rest[0];
        if (id && rest[1] === '--turns') {
          console.log(JSON.stringify(inspectTurns(db, id, rest[2]), null, 2));
          break;
        }
        if (id && rest[1]) {
          console.log(JSON.stringify(inspectTrace(db, rest[1], id), null, 2));
          break;
        }
        const rows = id
          ? db.prepare('SELECT * FROM trace_spans WHERE trace_id=? ORDER BY rowid').all(id)
          : db.prepare('SELECT trace_id,operation,started_at,status,duration_ms FROM trace_spans WHERE parent_id IS NULL ORDER BY rowid DESC LIMIT 50').all();
        console.log(JSON.stringify(rows.map(row => {
          const r = row as Record<string, unknown>;
          return { ...r, input: typeof r.input === 'string' ? JSON.parse(r.input) : undefined,
            outcome: typeof r.outcome === 'string' ? JSON.parse(r.outcome) : undefined };
        }), null, 2));
        break;
      }
      default:
        console.error(`unknown command "${command}". Try: init | list-projects | run-slice | route | trace`);
        process.exit(1);
    }
  } finally {
    db.close();
  }
}

async function runSlice(
  tools: ReturnType<typeof createOrchestratorTools>,
  sliceId: string,
) {
  const slice = tools.getSlice(sliceId);
  if (!slice) throw new Error(`slice ${sliceId} not found`);
  const task = tools.getTask(slice.task_id);
  const project = task ? tools.getProject(task.project_id) : undefined;

  tools.setSliceStatus(sliceId, 'in_progress');
  const provider = loadConfig().defaultProvider;
  const model = resolveModel(provider);
  const run = tools.createRun({ sliceId, agent: slice.agent, provider, model: model ?? null, input: slice.description });
  console.log(`▶ ${slice.agent} (${run.id}) ${slice.title}`);

  const prompt = [
    `Project: ${project?.name ?? 'unknown'}`,
    `Task: ${task?.title ?? 'unknown'}`,
    task?.description ? `Task description: ${task.description}` : '',
    `Your slice (${slice.agent}): ${slice.title}`,
    slice.description ? `Slice description: ${slice.description}` : '',
    '',
    'Produce the work for this slice. Return a concise summary of what was done and any blockers.',
  ].filter(Boolean).join('\n');

  return span('slice', { projectId: project?.id, taskId: slice.task_id, sliceId, runId: run.id, agent: slice.agent }, async () => {
    try {
      const result = await tools.runAgent({ agent: slice.agent, prompt, providerName: provider, model });
      tools.finishRun(run.id, { status: 'completed', output: result.text });
      tools.setSliceStatus(sliceId, 'review');
      console.log(`✓ ${slice.agent} completed (${run.id})`);
      console.log(result.text);
      return result;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      tools.finishRun(run.id, { status: 'failed', error });
      tools.setSliceStatus(sliceId, 'blocked');
      console.error(`✗ ${slice.agent} failed (${run.id}): ${error}`);
      throw err;
    }
  }, () => ({ sliceStatus: 'review' }));
}

async function routeTask(
  tools: ReturnType<typeof createOrchestratorTools>,
  taskId: string,
) {
  const task = tools.getTask(taskId);
  if (!task) throw new Error(`task ${taskId} not found`);
  const slices = tools.listSlices(taskId).filter((s) => s.status === 'pending');
  if (slices.length === 0) {
    console.log(`no pending slices for task ${taskId}`);
    return { dispatched: 0, taskStatus: task.status };
  }
  tools.setTaskStatus(taskId, 'in_progress');
  let failures = 0;
  for (const slice of slices) {
    try {
      await runSlice(tools, slice.id);
    } catch {
      failures++;
      // Slice already marked blocked; record and continue to surface all failures.
      console.error(`continuing after blocked slice ${slice.id}`);
    }
  }
  const remaining = tools.listSlices(taskId).filter((s) => s.status !== 'done');
  if (remaining.some(slice => slice.status === 'blocked')) {
    tools.setTaskStatus(taskId, 'blocked');
    throw new Error(`task ${taskId} has blocked slices (${failures} failed in this route)`);
  }
  const taskStatus = remaining.length === 0 ? 'done' : 'review';
  tools.setTaskStatus(taskId, taskStatus);
  return { dispatched: slices.length, taskStatus };
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
