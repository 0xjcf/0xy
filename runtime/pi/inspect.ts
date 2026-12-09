import { loadConfig } from '../config.js';
import { migrate, openDb, type Db } from '../../db/index.js';
import { getTask, listSlices } from '../../db/queries.js';

export function withFactoryStore<T>(read: (db: Db) => T) {
  const db = openDb(loadConfig().dbPath);
  try {
    migrate(db);
    return read(db);
  } finally {
    db.close();
  }
}

export function taskStatus(db: Db, cwd: string, taskId?: string) {
  if (!taskId)
    return {
      tasks: db
        .prepare(`SELECT t.id,t.project_id,t.title,t.status FROM tasks t
    JOIN project_workspaces w ON w.project_id=t.project_id WHERE w.path=? ORDER BY t.rowid DESC LIMIT 50`)
        .all(cwd),
    };

  const task = getTask(db, taskId);
  if (!task) throw new Error(`Unknown task ${taskId}`);
  const edges = db.prepare('SELECT upstream_id FROM slice_dependencies WHERE slice_id=?');
  return {
    taskId,
    title: task.title,
    status: task.status,
    slices: listSlices(db, taskId).map((slice) => ({
      sliceId: slice.id,
      title: slice.title,
      role: slice.agent,
      status: slice.status,
      dependsOn: (edges.all(slice.id) as { upstream_id: string }[]).map((row) => row.upstream_id),
    })),
  };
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

function summarize(db: Db, traceId: string) {
  const rows = db.prepare('SELECT * FROM trace_spans WHERE trace_id=? ORDER BY rowid').all(traceId) as Row[];
  const root = rows.find((row) => !row.parent_id);
  if (!root) throw new Error(`Unknown trace ${traceId}`);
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
    const scope = { caseId: evalCase.caseId ?? null, repeat: evalCase.repeat ?? null, role: String(input.agent) };
    const key = JSON.stringify(scope);
    const group = groups.get(key) ?? newGroup(scope);
    groups.set(key, group);
    group.attempts++;
    group.elapsedMs += row.duration_ms ?? 0;
    const events = children.get(row.span_id) ?? [];
    const cfg = events.find((e) => e.operation === 'pi.config');
    const config = JSON.parse(cfg?.input ?? '{}');
    const settings = {
      model: config.model ?? input.model,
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
    const handoff = (children.get(row.parent_id ?? '') ?? []).find((e) => e.operation === 'handoff');
    const verdict = handoff ? JSON.parse(handoff.input).decision : undefined;
    if (verdict === 'revise') group.revisionsRequested++;
    const failure = outcome.error ?? parentOutcome.error;
    const sliceKey = JSON.stringify([scope, input.sliceId ?? row.span_id]);
    const firstPass = !repair && !seenSlices.has(sliceKey);
    if (firstPass)
      group.firstPassVerdicts.push(
        verdict ??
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
    return {
      recent: db
        .prepare(
          'SELECT trace_id,operation,status,started_at FROM trace_spans WHERE parent_id IS NULL ORDER BY rowid DESC LIMIT 20',
        )
        .all(),
    };
  }
  const current = summarize(db, traceId);
  if (!baselineId) return current;
  const baseline = summarize(db, baselineId);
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
