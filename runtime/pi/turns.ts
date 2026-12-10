import { printedTools } from './tool-text.mjs';
/** Observable worker activity shared by the terminal and historical traces. */
export interface SourceReference {path:string; start:number; end:number; kind:string; text?:string}
export interface WorkerTurn {
  turn: number;
  phase: string;
  workerPhase?: string;
  requestBudget?: {originalBytes:number; bytes:number; shortenedResults:number; admitted:boolean; requestedThinkingBudget?:number; sources?:SourceReference[]};
  requestBytes: number | null;
  outputTokens: number | null;
  reasoningTokens?: number;
  contextTokens: number | null;
  finalization?: boolean;
  correction?: string;
  stopReason: string | null;
  answerPreview?: string;
  tools: { id: string; name: string; target: string; detail?: string; status: string; observation?: string }[];
}

export function workerTurn(turns: WorkerTurn[], number: number) {
  const existing = turns.find((turn) => turn.turn === number);
  if (existing) return existing;
  const turn: WorkerTurn = {
    turn: number,
    phase: 'Waiting for model',
    requestBytes: null,
    outputTokens: null,
    contextTokens: null,
    stopReason: null,
    tools: [],
  };
  turns.push(turn);
  return turn;
}

export function textToolRequests(text: string) {
  return printedTools(text).length;
}

/** Some model replies imitate a tool invocation in the ordinary answer channel. */
export function plannerToolAnswer(text: string) {
  if (!text.trimStart().startsWith('{')) return undefined;
  try {
    const value = JSON.parse(text);
    if (
      typeof value.tool === 'string' &&
      'arguments' in value &&
      !('tasks' in value) &&
      !('question' in value)
    ) {
      return value.tool.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'unknown';
    }
  } catch {
    /* Incomplete JSON is diagnosed by the plan parser. */
  }
  return undefined;
}

export function recordResponse(
  turn: WorkerTurn,
  reason: string,
  text: string,
  usage?: { output?: number; totalTokens?: number; reasoning?:number },
  role?: string,
) {
  turn.outputTokens = usage?.output ?? null;
  turn.contextTokens = usage?.totalTokens ?? null;
  turn.stopReason = reason;
  if (typeof usage?.reasoning === 'number') turn.reasoningTokens = usage.reasoning;
  if (reason === 'length' && !text.trim()) {
    turn.phase = 'Output limit reached before answer text';
    return;
  }
  const count = textToolRequests(text);
  const tool = role === 'planner' && reason === 'stop' ? plannerToolAnswer(text) : undefined;
  if (tool) {
    turn.phase = `Returned an unexecuted ${tool} request as the answer`;
    return;
  }
  if (role === 'planner' && reason === 'stop' && !count) {
    try {
      const plan = JSON.parse(text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi, ''));
      if (typeof plan?.question === 'string' || Array.isArray(plan?.tasks)) {
        turn.phase = typeof plan.question === 'string' ? 'Drafted a clarification question' : 'Returned a plan for validation';
        turn.answerPreview = text.slice(0, 240);
        return;
      }
    } catch { /* The plan parser handles malformed replies. */ }
  }
  if (text && !count) turn.answerPreview = text.slice(0, 240);
  turn.phase = count
    ? `Returned ${count} tool request${count === 1 ? '' : 's'} as text`
    : reason === 'toolUse'
      ? 'Requested tools'
      : reason === 'stop'
        ? 'Returned answer'
        : `Model stopped (${reason})`;
}

export function recordTool(
  turn: WorkerTurn,
  id: string,
  name: string,
  args: Record<string, unknown> | undefined,
  status: string,
  observation?: string,
) {
  const existing = turn.tools.find((call) => call.id === id);
  if (existing) {
    existing.status = status;
    if (observation) existing.observation = observation.slice(0, 140);
    return;
  }
  const search = name === 'grep' || name === 'find';
  const target = args?.path ?? args?.id ?? (search ? '.' : args?.pattern);
  const start = typeof args?.offset === 'number' && args.offset > 0 ? args.offset : 1;
  let detail: string | undefined;
  if (name === 'read' && (args?.offset || args?.limit)) {
    detail = typeof args.limit === 'number' ? `lines ${start}–${start + args.limit - 1}` : `from line ${start}`;
  }
  if (search && typeof args?.pattern === 'string') detail = args.pattern.slice(0, 80);
  turn.tools.push({
    id,
    name,
    target: typeof target === 'string' ? target.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(-100) : '',
    ...(detail && {detail}),
    status,
  });
}
