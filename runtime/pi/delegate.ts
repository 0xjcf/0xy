import { taskRunReport } from './inspect.js';
import type { ProgressListener } from './progress.js';
import { migrate, openDb } from '../../db/index.js';
import { getSlice } from '../../db/queries.js';
import { routeTask } from './route.js';
import { loadConfig } from '../config.js';
import { currentTraceId, span } from '../tracing.js';

interface PiCaller {
  sessionId: string;
  toolCallId: string;
  cwd: string;
  signal?: AbortSignal | undefined;
  onProgress?: ProgressListener | undefined;
  started?(sliceId: string): void;
}

export async function delegate(input: {sliceId: string; lifecyclePrefixTrial?: boolean} | {taskId: string}, parent: PiCaller) {
  parent.signal?.throwIfAborted();
  const db = openDb(loadConfig().dbPath);
  try {
    migrate(db);
    const operation = 'taskId' in input ? 'pi.route' : 'pi.delegate';
    return await span(operation, { parentSessionId: parent.sessionId, toolCallId: parent.toolCallId, request: input }, async () => {
      const traceId = currentTraceId();
      try {
        if ('taskId' in input) {
          const result = await routeTask(db, input.taskId, undefined, parent.signal, parent.onProgress);
          return {taskId: input.taskId, traceId, ...result, report:taskRunReport(db,traceId)};
        }
        const slice = getSlice(db, input.sliceId);
        if (!slice) throw new Error(`Unknown planned slice ${input.sliceId}`);
        parent.started?.(slice.id);
        await routeTask(db, slice.task_id, slice.id, parent.signal, parent.onProgress, input.lifecyclePrefixTrial);
        const event = db.prepare("SELECT input FROM trace_spans WHERE trace_id=? AND operation='handoff' ORDER BY rowid DESC LIMIT 1")
          .get(traceId) as {input: string} | undefined;
        if (!event) throw new Error('Worker finished without a handoff');
        return { taskId: slice.task_id, traceId, ...JSON.parse(event.input), ...(input.lifecyclePrefixTrial && {report:taskRunReport(db,traceId)}) };
      } catch (error) {
        throw new Error(`${'taskId' in input ? `Task ${input.taskId}` : `Slice ${input.sliceId}`}, trace ${traceId}: ${error instanceof Error ? error.message : error}`);
      }
    }, result => result, db);
  } finally {
    db.close();
  }
}
