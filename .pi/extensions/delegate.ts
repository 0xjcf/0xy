import { textToolRequests } from '../../runtime/pi/turns.js';
import { authorizeTool, inspectionTools } from '../../runtime/pi/permissions.mjs';
import { Text, truncateToWidth } from '@earendil-works/pi-tui';
import { cleanLine, displayTurnLine, turnLine, resultLines, traceLines, liveWorker, workerDisplay, type FactoryOutcome, type WorkerDisplay } from '../../runtime/pi/presentation.js';
import { Type } from 'typebox';
import { tsImport } from 'tsx/esm/api';
import type { ExtensionAPI, ExtensionContext, AgentToolUpdateCallback, Theme } from '@earendil-works/pi-coding-agent';

import type { ProgressListener, WorkerProgress } from '../../runtime/pi/progress.js';

const statusKey = '0xy-worker';

async function showWorker<T extends FactoryOutcome>(ctx: ExtensionContext, update: AgentToolUpdateCallback<unknown> | undefined, work: (listener: ProgressListener) => Promise<T>) {
  const workers = new Map<string, WorkerProgress>();
  let latest: WorkerProgress | undefined;
  let started = 0;
  const snapshots = () => [...workers.values()].map(worker => workerDisplay(worker,ctx.cwd));
  function footer() {
    if (!ctx.hasUI || !latest) return;
    const elapsed = Math.floor((Date.now()-started)/1000);
    const p = latest;
    const turn = p.turns.at(-1);
    const action = turn ? turnLine(turn, ctx.cwd, 1, ctx.ui.theme) : p.activity;
    ctx.ui.setStatus(statusKey, `${p.agent} ${action} · context ${p.lastTurnTokens ?? '—'}/${p.contextWindow ?? '—'} · ${elapsed}/${Math.ceil(p.timeoutMs/1000)}s`);
  }
  const tick = ctx.hasUI ? setInterval(footer,1000) : undefined;
  try {
    const result = await work(progress => {
      if (progress !== latest) started = Date.now();
      workers.set(progress.instanceId, progress);
      latest = progress;
      footer();
      if (ctx.hasUI && update) {
        const live = liveWorker(progress, ctx.cwd);
        update({content:[{type:'text',text:live.activity}],details:{live}});
      }
    });
    return {content:[{type:'text' as const,text:JSON.stringify(result)}],
      details:{...result, workers:snapshots()}};
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    const traceId = failure.match(/\btrace ([a-f0-9-]{36})\b/i)?.[1];
    const attempts = snapshots();
    const last = attempts.at(-1);
    const finalTurn = last?.turns.at(-1);
    const lastTurn = finalTurn && displayTurnLine(finalTurn,ctx.cwd);
    const text = failure.startsWith('Planning failed') ? `${failure}\nNo tasks were saved by this call.`
      : lastTurn ? `${failure}\n${lastTurn}` : failure;
    let route:FactoryOutcome['route'];
    let report:ReturnType<typeof import('../../runtime/pi/inspect.js').taskRunReport> | undefined;
    if (traceId && (last?.slice || failure.startsWith('Task '))) {
      const api = await taskReviewApi();
      const db = api.openTraceReader();
      try { route = api.inspectTurns(db,traceId).route; report = api.taskRunReport(db,traceId); } finally { db.close(); }
    }
    return {isError:true as const, content:[{type:'text' as const,text:report ? JSON.stringify({failure,traceId,route,report}) : text}],
      details:{failure, traceId, route, report, workers:attempts}};
  } finally {
    clearInterval(tick);
    if (ctx.hasUI) ctx.ui.setStatus(statusKey, undefined);
  }
}

// Keep the call summary on one terminal line, including while arguments stream in.
function callHeading(label: string, detail: string | undefined, theme: Theme) {
  const heading = theme.fg('toolTitle',label);
  const preview = detail ? theme.fg('muted', `  ${cleanLine(detail)}`) : '';
  return {render:(width: number) => [truncateToWidth(heading + preview, width)], invalidate() {}};
}

const workerRenderer = {
  renderResult(result, {expanded, isPartial}, theme, ctx) {
    const fallback = result.content.find(block => block.type === 'text')?.text ?? '';
    if (isPartial && typeof result.details === 'object' && result.details && 'live' in result.details) {
      const p = result.details.live as ReturnType<typeof liveWorker>;
      const role = p.role.charAt(0).toUpperCase() + p.role.slice(1);
      const current = p.turns.at(-1);
      const action = current ? turnLine(current,ctx.cwd,expanded ? current.tools.length : 2,theme) : p.activity;
      const lines = [`${theme.fg('toolTitle', role)}  ${current?.tools.length ? action : theme.fg(p.attention, action)}`];
      if (p.assignment) lines.push(cleanLine(p.assignment));
      const budgets = (expanded ? p.budgets : p.budgets.filter(b => b.warning)).map(b =>
        theme.fg(b.warning ? 'warning' : 'muted', `${b.label} ${b.text}${b.notice ? ` · ${b.notice}` : ''}`));
      if (expanded) {
        if (p.turns.length > 1) lines.push('', theme.fg('dim','Earlier turns'), ...p.turns.slice(0,-1).map(t => `  ${turnLine(t,ctx.cwd,t.tools.length,theme)}`));
        lines.push('', theme.fg('muted', `${p.model} · instance ${p.instance}`), theme.fg('muted', p.context));
        if (p.scope) lines.push(theme.fg('muted',p.scope));
      }
      if (budgets.length) lines.push(budgets.join('   '));
      lines.push(expanded ? theme.fg('muted', (p.tools ? `Tools  ${p.tools}` : 'Tools  none')) : ctx.keyHint('app.tools.expand','for turns and budgets'));
      return new Text(lines.join('\n'),0,0);
    }
    if (isPartial || !result.details || (ctx.isError && !(typeof result.details === 'object' && 'failure' in result.details))) return new Text(cleanLine(fallback), 0, 0);
    const data = result.details as FactoryOutcome & {workers?:WorkerDisplay[]};
    const [heading, ...lines] = resultLines(data, data.workers ?? [], expanded, ctx.cwd, theme);
    const status = data.failure || data.decision === 'blocked' || data.taskStatus === 'blocked' ? 'error' : data.question || data.decision === 'revise' ? 'warning' : 'accent';
    const hint = expanded ? '' : ctx.keyHint('app.tools.expand','to expand');
    return new Text([theme.fg(status, heading ?? ''), ...lines, hint].filter(Boolean).join('\n'), 0, 0);
  },
} satisfies Pick<import('@earendil-works/pi-coding-agent').ToolDefinition, 'renderResult'>;

const factoryTools = ['plan_project','delegate_slice','run_task','task_status','amend_task','inspect_trace'];

const taskReviewApi = () => tsImport('../../runtime/pi/inspect.ts', import.meta.url) as Promise<typeof import('../../runtime/pi/inspect.js')>;
const objectOptions = {additionalProperties:false} as const;
const phrase = Type.String({minLength:1});
const strings = Type.Array(phrase);
const amendmentSchema = Type.Object({
  taskId:phrase,revision:phrase,
  brief:Type.Optional(Type.Object({outcome:phrase,currentState:phrase,scope:phrase,constraints:phrase},objectOptions)),
  checks:Type.Optional(Type.Array(Type.Object({id:phrase,criterion:phrase,argv:Type.Optional(Type.Union([Type.Array(Type.String()),Type.Null()]))},objectOptions))),
  slices:Type.Optional(Type.Array(Type.Object({sliceId:phrase,assignment:Type.Optional(phrase),checkIds:Type.Optional(strings),
    readFirst:Type.Optional(strings),dependsOn:Type.Optional(strings)},objectOptions))),
},objectOptions);

export default function register(pi: ExtensionAPI) {
  let pendingReviewTraces:string[] = [];
  let respondingTo:string[] = [];
  let responseStart = 0;
  pi.on('turn_start', () => {
    respondingTo = pendingReviewTraces;
    pendingReviewTraces = [];
    responseStart = Date.now();
  });
  pi.on('message_end',async ({message},ctx) => {
    if (!respondingTo.length || message.role !== 'assistant') return;
    const traces = respondingTo;
    respondingTo = [];
    const response = {startedAt:new Date(responseStart).toISOString(),durationMs:Date.now()-responseStart,
      model:message.model,stopReason:message.stopReason,inputTokens:message.usage.input,outputTokens:message.usage.output,
      cacheReadTokens:message.usage.cacheRead,cacheWriteTokens:message.usage.cacheWrite,totalTokens:message.usage.totalTokens};
    const api = await taskReviewApi();
    await api.withFactoryStore(db => {
      for (const trace of traces) api.recordReviewResponse(db,trace,ctx.sessionManager.getSessionId(),response);
    });
  });
  let correctedToolText = false;
  let planningFailure: Error | undefined;
  let userRequest: string | undefined;
  pi.on('before_agent_start', event => {
    pendingReviewTraces = [];
    respondingTo = [];
    correctedToolText = false;
    planningFailure = undefined;
    userRequest = event.messageType === 'user' ? event.prompt : undefined;
  });
  const general = process.env.FACTORY_PI_MODE === 'general';
  const allowed = general ? [...factoryTools, ...inspectionTools] : factoryTools;
  pi.on('session_start', () => pi.setActiveTools(allowed));
  pi.on('before_agent_start', event => {
    pi.setActiveTools(allowed);
    if (general) return;
    return {systemPrompt:`${event.systemPrompt}\nYou coordinate factory work. For a new planning request pass the user's request verbatim as the plan_project goal. Preserve the review point. For a follow-up choice, spell out the chosen option in the context of that request. Add a deliverable only if the user requested it. The planner has the project brief and workspace tools. For plan reviews read task_status with includeBrief. Use its project brief, role tools and assigned checks. Give concise proposed changes and distinguish evidence from assumptions. Use amend_task for approved edits to the same pending task. The reviewer inspects sources and receipts. Executable checks belong to the tester. Report execution from the run_task result: use its attempts, corrections, receipts, findings and slice states. For a template render, report its source, write receipt and model turn count from the attempt. For a model draft, distinguish supplied excerpts from worker reads. On retry cite the added policy from followUp, the renderer receipt if present, and the separate tester and reviewer outcomes. Use inspect_trace for a specific detail missing from that result. End a failed run report with its saved finding, baseline trace, tested or proposed change, and missing verification. For a verified finding report the observed write and handoff, then the separate tester and reviewer outcomes. Use the assigned slice on an authorized retry. Execute a slice or task only when requested. On a planning error, return its trace ID and wait for the user's direction.`};
  });
  pi.on('turn_end', event => {
    const message = event.message;
    if (correctedToolText || message.role !== 'assistant' || message.stopReason !== 'stop') return;
    const answer = message.content.filter(part => part.type === 'text').map(part => part.text).join('');
    if (!textToolRequests(answer)) return;
    correctedToolText = true;
    return {continue:true, entries:[...event.entries, {
      type:'custom_message', customType:'factory-unexecuted-tool', display:false,
      content:'The previous answer printed a tool request. It performed no action. Continue the original user request using only the available tools. Preserve any review point before execution. If work already completed, report its result.',
    }]};
  });
  pi.on('tool_call', (event, ctx) => {
    try { authorizeTool('coordinator', allowed, event.toolName, event.input, ctx.cwd); }
    catch (error) { return {block:true, reason:error instanceof Error ? error.message : 'Tool access denied.'}; }
  });
  pi.registerTool({
    name:'task_status', label:'Factory task status',
    description:'List workspace tasks or read a task by ID. Set includeBrief for its revision, project brief, constraints, check recipes, assignments and permitted tools.',
    parameters:Type.Object({taskId:Type.Optional(Type.String()), includeBrief:Type.Optional(Type.Boolean())}, objectOptions),
    async execute(toolCallId, params, _signal, _update, ctx) {
      const api = await taskReviewApi();
      const result = await api.withFactoryStore(db => api.readTaskStatus(db,{cwd:ctx.cwd,sessionId:ctx.sessionManager.getSessionId(),toolCallId,onTrace:id=>pendingReviewTraces.push(id)},params.taskId,params.includeBrief));
      return {content:[{type:'text', text:JSON.stringify(result)}], details:result};
    },
  });
  pi.registerTool({
    name:'amend_task', label:'Amend pending task',executionMode:'sequential',
    description:'Apply approved edits to a pending task on its saved revision. Use existing slice IDs. Omitted fields are preserved. For a check, null argv means reviewer judgment. The user confirms the exact edits before saving.',
    parameters:amendmentSchema,
    async execute(toolCallId,params,signal,_update,ctx) {
      const api = await taskReviewApi();
      const result = await api.withFactoryStore(db => api.amendTask(db,{cwd:ctx.cwd,sessionId:ctx.sessionManager.getSessionId(),toolCallId,onTrace:id=>pendingReviewTraces.push(id)},params,
        async ({taskId,brief,checks,slices}) => ctx.hasUI && ctx.ui.confirm(`Save amendment to ${taskId}?`,
          JSON.stringify({brief,checks,slices},null,2),signal ? {signal} : {}),signal));
      return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
    },
  });
  pi.registerTool({
    name:'inspect_trace', label:'Inspect factory traces',
    description:'Omit traceId to list recent trace IDs. Use a returned ID, or latest, to inspect a trace. Use view="turns" alone for the latest worker actions or supply an ID for a specific trace.',
    parameters:Type.Object({traceId:Type.Optional(Type.String()),baselineId:Type.Optional(Type.String()), view:Type.Optional(Type.Literal('turns')), instanceId:Type.Optional(Type.String())}, {additionalProperties:false}),
    renderResult(result, {expanded}, theme, ctx) {
      if (!result.details || typeof result.details !== 'object' || !('turns' in result.details)) {
        const fallback = result.content.find(block => block.type === 'text')?.text ?? '';
        return new Text(fallback, 0, 0);
      }
      const [title, ...body] = traceLines(result.details as ReturnType<typeof import('../../runtime/pi/inspect.js').inspectTurns>, ctx.cwd, expanded, theme);
      if (!expanded) body.push(ctx.keyHint('app.tools.expand', 'for turns and evidence'));
      return new Text([theme.fg('accent',title ?? ''), ...body].filter(Boolean).join('\n'),0,0);
    },
    async execute(_id, params) {
      const api: typeof import('../../runtime/pi/inspect.js') = await tsImport('../../runtime/pi/inspect.ts', import.meta.url);
      if (params.view && params.baselineId) throw new Error('The turns view shows one trace. Omit baselineId.');
      if (params.instanceId && !params.view) throw new Error('Use view="turns" to select a worker instance.');
      const result = await api.withFactoryStore(db => params.view
        ? api.inspectTurns(db, params.traceId, params.instanceId)
        : api.inspectTrace(db, params.traceId, params.baselineId));
      return {content:[{type:'text', text:JSON.stringify(result)}], details:result};
    },
  });
  pi.registerTool({
    name: 'plan_project',
    label: 'Plan project work',
    renderCall(args, theme) { return callHeading('Plan project',args.goal,theme); },
    promptGuidelines: ['Give the requested deliverable directly to plan_project before exploring the workspace. If planning fails, report its error and trace ID and wait for direction. Present the stored task brief, check IDs, slice owners and dependencies, or relay the planner’s clarification question.'],
    description: 'Give a project goal to the planner. It creates tasks, a brief with acceptance checks for each task, and assigned slices. Return the plan to the user.',
    parameters: Type.Object({ goal: Type.String({minLength: 1}), projectId: Type.Optional(Type.String()) }, {additionalProperties: false}),
    ...workerRenderer,
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { planProject }: typeof import('../../runtime/pi/plan.js') = await tsImport('../../runtime/pi/plan.ts', import.meta.url);
      if (planningFailure) throw new Error(`Planning already failed for this request. Report the original error and wait for user input. ${planningFailure.message}`);
      const result = await showWorker(ctx, onUpdate, onProgress => planProject(params, {
        sessionId: ctx.sessionManager.getSessionId(), toolCallId, cwd: ctx.cwd, userRequest, signal, onProgress,
      }));
      if ('isError' in result && result.isError) planningFailure = new Error(result.content[0]?.text);
      return result;
    },
  });
  pi.registerTool({
    name: 'delegate_slice',
    label: 'Delegate factory slice',
    renderCall(args, theme) { return callHeading('Delegate slice',args.sliceId,theme); },
    promptGuidelines: ['When asked to execute planned work, call delegate_slice with the eligible slice ID. Summarize the observed checks, repair target or blocker, and give the trace ID.'],
    description: 'Execute one existing slice by the ID returned by the planner. For new work, call plan_project first.',
    parameters: Type.Object({ sliceId: Type.String({minLength: 1}),
      lifecyclePrefixTrial: Type.Optional(Type.Boolean({description:'Opt in when requested for one workflow reviewer delegation. Uses the explicit Inkling prefix for lifecycle and verifies both specialist jobs.'})) }, { additionalProperties: false }),
    ...workerRenderer,
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { delegate }: typeof import('../../runtime/pi/delegate.js') = await tsImport('../../runtime/pi/delegate.ts', import.meta.url);
      return showWorker(ctx, onUpdate, onProgress => delegate(params, {
        sessionId: ctx.sessionManager.getSessionId(), toolCallId, cwd: ctx.cwd, signal, onProgress,
        started(sliceId: string) {
          onUpdate?.({ content: [{ type: 'text', text: `Delegating ${sliceId}` }], details: { sliceId } });
        },
      }));
    },
  });
  pi.registerTool({
    name: 'run_task',
    label: 'Run planned task',
    renderCall(args, theme) { return callHeading('Run task',args.taskId,theme); },
    description: 'Run the pending slices of one existing task in dependency order, including verification and repairs. Return the workflow status and trace ID.',
    promptGuidelines: ['When asked to execute a whole planned task, use run_task with its stored task ID. For one slice, use delegate_slice.'],
    parameters: Type.Object({taskId: Type.String({minLength: 1})}, {additionalProperties: false}),
    ...workerRenderer,
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { delegate }: typeof import('../../runtime/pi/delegate.js') = await tsImport('../../runtime/pi/delegate.ts', import.meta.url);
      return showWorker(ctx, onUpdate, onProgress => delegate(params, {
        sessionId: ctx.sessionManager.getSessionId(), toolCallId, cwd: ctx.cwd, signal, onProgress,
      }));
    },
  });
}
