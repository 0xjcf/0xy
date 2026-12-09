import { Type } from 'typebox';
import { tsImport } from 'tsx/esm/api';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

import type { ProgressListener, WorkerProgress } from '../../runtime/pi/progress.js';

const widgetKey = '0xy-worker';
const count = (value: number | null) => value == null ? '—' : value.toLocaleString('en-US');

async function showWorker<T>(ctx: ExtensionContext, work: (listener?: ProgressListener) => Promise<T>) {
  if (!ctx.hasUI) return work();
  let latest: WorkerProgress | undefined;
  let started = 0;
  let finalStatus = '';
  const render = () => {
    if (!latest) return;
    const p = latest;
    const elapsed = Math.floor((Date.now() - started) / 1000);
    const size = p.requestBytes === null ? '—' : (p.requestBytes / 1024).toFixed(1);
    const warning = p.requestBytes !== null && p.requestBytes >= p.maxRequestBytes * 0.85;
    const request = `Request ${size}/${p.maxRequestBytes / 1024} KiB`;
    const meter = warning ? ctx.ui.theme.fg('warning', request) : request;
    const title = p.assignment.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 80);
    ctx.ui.setWidget(widgetKey, [
      `${p.agent} · ${title} · ${finalStatus || p.activity}`,
      `omlx/${p.model} · Context (last turn) ${count(p.lastTurnTokens)}/${count(p.contextWindow)} tokens`,
      `${meter} · Output ${count(p.outputTokens)}/${count(p.outputBudget)} · Requests ${p.requests}/${p.maxRequests} · ${elapsed}/${Math.ceil(p.timeoutMs / 1000)}s`,
      `Tools  ${p.tools.split(',').join('  ')}`,
    ]);
  };
  ctx.ui.setWidget(widgetKey, undefined);
  const tick = setInterval(render, 1000);
  try {
    const result = await work(progress => {
      if (progress !== latest) started = Date.now();
      latest = progress;
      render();
    });
    finalStatus = 'Finished';
    return result;
  } catch (error) {
    finalStatus = latest?.requestBytes != null && latest.requestBytes > latest.maxRequestBytes ? 'Stopped · request size exceeded' : 'Stopped';
    throw error;
  } finally {
    clearInterval(tick);
    render();
  }
}

const factoryTools = ['plan_project','delegate_slice','run_task','task_status','inspect_trace'];

export default function register(pi: ExtensionAPI) {
  if (process.env.FACTORY_PI_MODE !== 'general') {
    pi.on('session_start', () => pi.setActiveTools(factoryTools));
    pi.on('before_agent_start', event => {
      pi.setActiveTools(factoryTools);
      return {systemPrompt:`${event.systemPrompt}\nYou coordinate factory work. Give new goals to plan_project. Use task_status and inspect_trace for observed state. Execute a slice or task only when requested. On a planning error, return its trace ID and wait for the user's direction.`};
    });
    pi.on('tool_call', event => {
      if (!factoryTools.includes(event.toolName)) return {block:true, reason:'The factory coordinator delegates workspace work to a role agent.'};
    });
  }
  pi.registerTool({
    name:'task_status', label:'Factory task status',
    description:'List recent tasks in this workspace, or inspect one task and its slice dependencies by ID.',
    parameters:Type.Object({taskId:Type.Optional(Type.String())}, {additionalProperties:false}),
    async execute(_id, params, _signal, _update, ctx) {
      const api: typeof import('../../runtime/pi/inspect.js') = await tsImport('../../runtime/pi/inspect.ts', import.meta.url);
      const result = api.withFactoryStore(db => api.taskStatus(db,ctx.cwd,params.taskId));
      return {content:[{type:'text', text:JSON.stringify(result)}], details:result};
    },
  });
  pi.registerTool({
    name:'inspect_trace', label:'Inspect factory traces',
    description:'List recent trace IDs, summarize a trace by role and eval case, or compare it to a baseline trace ID.',
    parameters:Type.Object({traceId:Type.Optional(Type.String()),baselineId:Type.Optional(Type.String())}, {additionalProperties:false}),
    async execute(_id, params) {
      const api: typeof import('../../runtime/pi/inspect.js') = await tsImport('../../runtime/pi/inspect.ts', import.meta.url);
      const result = api.withFactoryStore(db => api.inspectTrace(db,params.traceId,params.baselineId));
      return {content:[{type:'text', text:JSON.stringify(result)}], details:result};
    },
  });
  pi.registerTool({
    name: 'plan_project',
    label: 'Plan project work',
    promptGuidelines: ['Give the requested deliverable directly to plan_project before exploring the workspace. If planning fails, report its error and trace ID and wait for direction. Present the stored task brief, check IDs, slice owners and dependencies, or relay the planner’s clarification question.'],
    description: 'Give a project goal to the planner. It creates tasks, a brief with acceptance checks for each task, and assigned slices. Return the plan to the user.',
    parameters: Type.Object({ goal: Type.String({minLength: 1}), projectId: Type.Optional(Type.String()) }, {additionalProperties: false}),
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const { planProject }: typeof import('../../runtime/pi/plan.js') = await tsImport('../../runtime/pi/plan.ts', import.meta.url);
      const plan = await showWorker(ctx, onProgress => planProject(params, {sessionId: ctx.sessionManager.getSessionId(), toolCallId, cwd: ctx.cwd, signal, onProgress}));
      return { content: [{type: 'text', text: JSON.stringify(plan)}], details: plan };
    },
  });
  pi.registerTool({
    name: 'delegate_slice',
    label: 'Delegate factory slice',
    promptGuidelines: ['When asked to execute planned work, call delegate_slice with the eligible slice ID. Summarize the observed checks, repair target or blocker, and give the trace ID.'],
    description: 'Execute one existing slice by the ID returned by the planner. For new work, call plan_project first.',
    parameters: Type.Object({ sliceId: Type.String({minLength: 1}) }, { additionalProperties: false }),
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const { delegate }: typeof import('../../runtime/pi/delegate.js') = await tsImport('../../runtime/pi/delegate.ts', import.meta.url);
      const result = await showWorker(ctx, onProgress => delegate(params, {
        sessionId: ctx.sessionManager.getSessionId(), toolCallId, cwd: ctx.cwd, signal, onProgress,
        started(sliceId: string) {
          onUpdate?.({ content: [{ type: 'text', text: `Delegating ${sliceId}` }], details: { sliceId } });
        },
      }));
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
    },
  });
  pi.registerTool({
    name: 'run_task',
    label: 'Run planned task',
    description: 'Run the pending slices of one existing task in dependency order, including verification and repairs. Return the workflow status and trace ID.',
    promptGuidelines: ['When asked to execute a whole planned task, use run_task with its stored task ID. For one slice, use delegate_slice.'],
    parameters: Type.Object({taskId: Type.String({minLength: 1})}, {additionalProperties: false}),
    executionMode: 'sequential',
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const { delegate }: typeof import('../../runtime/pi/delegate.js') = await tsImport('../../runtime/pi/delegate.ts', import.meta.url);
      const result = await showWorker(ctx, onProgress => delegate(params, {
        sessionId: ctx.sessionManager.getSessionId(), toolCallId, cwd: ctx.cwd, signal, onProgress,
      }));
      return {content: [{type: 'text', text: JSON.stringify(result)}], details: result};
    },
  });
}
