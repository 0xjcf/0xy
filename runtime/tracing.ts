import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { migrate, openDb, type Db } from '../db/index.js';
import { loadConfig } from './config.js';

const active = new AsyncLocalStorage<{ db: Db; traceId: string; spanId: string }>();

export function currentTraceId(): string {
  const context = active.getStore();
  if (!context) throw new Error('No active trace');
  return context.traceId;
}

export async function span<T>(
  operation: string, input: object, work: () => Promise<T>,
  outcome: (result: T) => unknown = () => ({}), database?: Db,
): Promise<T> {
  const parent = active.getStore();
  const db = parent?.db ?? database ?? openDb(loadConfig().dbPath);
  const ownsDb = !parent && !database;
  const id = randomUUID();
  const traceId = parent?.traceId ?? id;
  const start = performance.now();
  try {
    if (ownsDb) migrate(db);
    db.prepare('INSERT INTO trace_spans (span_id,trace_id,parent_id,operation,started_at,status,input) VALUES (?,?,?,?,?,?,?)')
      .run(id, traceId, parent?.spanId ?? null, operation, new Date().toISOString(), 'running', JSON.stringify(input));
    const finish = db.prepare('UPDATE trace_spans SET duration_ms=?, status=?, outcome=? WHERE span_id=?');
    try {
      const result = await active.run({ db, traceId, spanId: id }, work);
      finish.run(performance.now() - start, 'completed', JSON.stringify(outcome(result)), id);
      return result;
    } catch (err) {
      finish.run(performance.now() - start, 'failed', JSON.stringify({ error: err instanceof Error ? err.message : String(err) }), id);
      throw err;
    }
  } finally {
    if (ownsDb) db.close();
  }
}

/** Store a timestamped event while a model subprocess is still running. */
export function traceEvent(operation: string, input: object) {
  const parent = active.getStore();
  if (!parent) throw new Error('trace event requires a parent span');
  parent.db.prepare(`INSERT INTO trace_spans
    (span_id,trace_id,parent_id,operation,started_at,duration_ms,status,input)
    VALUES (?,?,?,?,?,0,'completed',?)`)
    .run(randomUUID(), parent.traceId, parent.spanId, operation, new Date().toISOString(), JSON.stringify(input));
}
