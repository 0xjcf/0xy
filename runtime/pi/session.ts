import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { maxRequestBytes, maxRequests } from './limits.mjs';
import type { WorkerProgress, ProgressListener } from './progress.js';
import { createHash } from 'node:crypto';
import { localInferenceConfig, promptTemplateHash } from './metadata.js';
import type { AcceptanceCheck } from './inputs.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { LOCAL_MODEL, ROOT } from '../config.js';
import { budgetFor } from '../budgets.js';
import { loadSystemPrompt, renderPart } from '../prompts.js';
import { span, traceEvent } from '../tracing.js';
import type { AgentName, Slice } from '../../db/queries.js';
import { profiles } from './roles.js';

export interface CheckEvidence {
  id: string;
  toolCallId: string;
  exitCode: number | null;
  passed: boolean;
  summary: string;
}

export async function runPi(slice: Slice, runId: string, prompt: string, cwd: string, signal?: AbortSignal, checks: AcceptanceCheck[] = [], onProgress?: ProgressListener) {
  return runPiSession(slice.agent, { sliceId: slice.id, sliceTitle: slice.title, taskId: slice.task_id, instanceId: runId }, prompt, cwd, signal, checks, onProgress);
}

type SessionScope = { instanceId: string } & (
  { sliceId: string; sliceTitle: string; taskId: string } | { projectId: string }
);

export const maxSummaryChars = 800;

export async function runPiSession(agent: AgentName, scope: SessionScope, prompt: string, cwd: string, signal?: AbortSignal, checks: AcceptanceCheck[] = [], onProgress?: ProgressListener) {
  const budget = budgetFor(agent);
  const profile = profiles[agent];
  const namedChecks = agent === 'tester' && checks.length > 0;
  const tools = namedChecks ? `${profile.tools},run_check` : profile.tools;
  const slice = 'sliceId' in scope;
  const values = {
    ...(slice ? { slice_id: scope.sliceId, slice_title: JSON.stringify(scope.sliceTitle), task_id: scope.taskId } : { project_id: scope.projectId }),
    role: agent, tools, model: LOCAL_MODEL, provider: 'omlx', instance_id: scope.instanceId,
    max_summary_chars: maxSummaryChars,
    revision_rule: ['tester', 'reviewer'].includes(agent)
      ? 'For a repairable implementation defect use "revise" and include "builderRunId" from the upstream builder references.'
      : '',
  };
  const systemPrompt = loadSystemPrompt(agent, {
    ...values,
    scope: renderPart(slice ? 'slice-context' : 'project-context', values),
    output_contract: renderPart(slice ? 'slice-output' : 'plan-output', values),
  });
  return span('pi.session', { agent, ...scope, provider: 'omlx', model: LOCAL_MODEL, tools, cwd,
    prompt, systemPrompt, ...budget, maxRequestBytes, maxRequests }, async () => {
    const dir = mkdtempSync(join(tmpdir(), '0xy-pi-'));
    try {
      // Carry over just the known local provider. Skip personal prompts, history,
      // packages, tools, and cloud credentials in the interactive profile.
      const configDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi/agent');
      const config = JSON.parse(readFileSync(join(configDir, 'models.json'), 'utf8'));
      const provider = config.providers?.omlx;
      const model = provider?.models?.find((m: {id: string}) => m.id === LOCAL_MODEL);
      if (!model || provider.api !== 'openai-completions') throw new Error('Configure the Pi omlx provider and Inkling-2-Mini-4bit first');
      const outputCap = Math.min(model.maxTokens ?? budget.maxTokens, budget.maxTokens);
      traceEvent('pi.config', {model: model.id, contextWindow: model.contextWindow ?? null, outputCap,
        roleBudget: budget.maxTokens, promptTemplateHash:promptTemplateHash(agent), localSettings: localInferenceConfig(provider.baseUrl),
        promptSha256: createHash('sha256').update(systemPrompt).digest('hex')});
      writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { omlx: {
        ...provider, models: [{ ...model, maxTokens: outputCap }],
      } } }), { mode: 0o600 });
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));
      const args = ['--agent-dir', dir, '--mode', 'json', '--offline', '--no-session', '--no-approve',
        '--no-context-files', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes',
        '-e', join(ROOT, 'runtime/pi/limits.mjs'), ...(namedChecks ? ['-e', join(ROOT, 'runtime/pi/check-tool.mjs')] : []), '--provider', 'omlx', '--model', LOCAL_MODEL,
        '--tools', tools, '--system-prompt', systemPrompt, prompt];
      const progress: WorkerProgress = {agent, assignment: slice ? scope.sliceTitle : scope.projectId,
        model: model.id, tools, contextWindow: model.contextWindow ?? null, lastTurnTokens: null,
        outputTokens: 0, outputBudget: budget.maxTokens, requestBytes: null, maxRequestBytes,
        requests: 0, maxRequests, timeoutMs: budget.timeoutMs, activity: 'Starting'};
      onProgress?.(progress);
      return await collect(args, cwd, budget, outputCap, namedChecks ? checks : [], progress, onProgress, signal);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, result => result);
}

async function collect(args: string[], cwd: string, budget: ReturnType<typeof budgetFor>, outputCap: number, checks: AcceptanceCheck[],
  progress: WorkerProgress, onProgress?: ProgressListener, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const child = spawn('pi', args, { cwd, stdio: ['ignore', 'pipe', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, FACTORY_PI_METRICS_FD: '3', FACTORY_PI_ROLE: progress.agent, FACTORY_PI_OUTPUT_LIMIT: String(budget.maxTokens), FACTORY_PI_REQUEST_OUTPUT_CAP: String(outputCap), FACTORY_PI_CHECKS: JSON.stringify(checks) } });
  const [ ,stdout,stderr,metricsPipe] = child.stdio;
  if (!stdout || !stderr || !(metricsPipe instanceof Readable)) {
    child.kill();
    throw new Error('Missing Pi worker pipes');
  }
  const metrics = createInterface({input: metricsPipe});
  metrics.on('line', line => {
    const reading = JSON.parse(line) as {request: number; bytes: number; finalization?: {originalBytes: number; shortenedResults: number}};
    progress.requests = reading.request;
    progress.requestBytes = reading.bytes;
    progress.activity = reading.bytes > maxRequestBytes ? 'Request size exceeded' : reading.finalization ? 'Writing plan' : 'Model request';
    traceEvent('pi.request', {request: reading.request, bytes: reading.bytes, maxRequestBytes, ...(reading.finalization && {finalization: reading.finalization})});
    onProgress?.(progress);
  });
  function kill() {
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
  }
  signal?.addEventListener('abort', kill, { once: true });
  let expired = false;
  const timer = setTimeout(() => { expired = true; kill(); }, budget.timeoutMs);
  let diagnostic = '';
  stderr.setEncoding('utf8').on('data', data => { diagnostic = (diagnostic + data).slice(-2000); });
  const closed = once(child, 'close');
  // Observe spawn errors immediately, even while draining stdout.
  void closed.catch(() => {});
  let text = '', reason = '', buffer = '', turns = 0, outputTokens = 0, inputTokens = 0;
  let settled = false;
  let modelError = '';
  const evidence = new Map<string, CheckEvidence>();
  const pendingWrites = new Map<string, string>();
  const changedFiles = new Map<string, {path:string; toolCallId:string}>();
  const shellCalls = new Map<string, string>();
  const failedShellCommands = new Set<string>();
  const pendingChecks = new Map<string, string>();
  const successfulTools = new Set<string>();
  try {
    for await (const data of stdout.setEncoding('utf8')) {
      buffer += data;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        const e = JSON.parse(line);
        if (e.type === 'session') traceEvent('pi.start', { sessionId: e.id });
        if (e.type === 'message_end' && e.message.role === 'assistant') {
          const m = e.message;
          turns++;
          inputTokens += m.usage?.input ?? 0;
          outputTokens += m.usage?.output ?? 0;
          progress.lastTurnTokens = m.usage?.totalTokens > 0 ? m.usage.totalTokens : null;
          progress.outputTokens = outputTokens;
          progress.activity = 'Model responded';
          onProgress?.(progress);
          reason = m.stopReason;
          modelError = m.errorMessage ?? '';
          text = m.content.filter((b: {type: string}) => b.type === 'text').map((b: {text: string}) => b.text).join('');
          traceEvent('pi.turn', { turn: turns, model: m.responseModel ?? m.model, usage: m.usage, stopReason: reason,
            text: text.slice(0, 4000), error: m.errorMessage });
        }
        if (e.type === 'tool_execution_start' || e.type === 'tool_execution_end') {
          progress.activity = `${e.toolName} · ${e.type === 'tool_execution_start' ? 'running' : e.isError ? 'failed' : 'finished'}`;
          onProgress?.(progress);
          if (e.type === 'tool_execution_start' && ['write', 'edit'].includes(e.toolName) && typeof e.args?.path === 'string') {
            pendingWrites.set(e.toolCallId, relative(cwd, resolve(cwd, e.args.path)));
          }
          if (e.type === 'tool_execution_end' && pendingWrites.has(e.toolCallId)) {
            const path = pendingWrites.get(e.toolCallId);
            if (path && !e.isError) changedFiles.set(path, {path, toolCallId:e.toolCallId});
            pendingWrites.delete(e.toolCallId);
          }
          if (e.toolName === 'bash' && e.type === 'tool_execution_start') shellCalls.set(e.toolCallId, e.args.command);
          if (e.toolName === 'bash' && e.type === 'tool_execution_end') {
            const command = shellCalls.get(e.toolCallId);
            if (command && e.isError) failedShellCommands.add(command);
            else if (command) failedShellCommands.delete(command);
          }
          if (e.toolName === 'run_check' && e.type === 'tool_execution_start' && checks.some(check => check.id === e.args?.id)) {
            pendingChecks.set(e.toolCallId, e.args.id);
          }
          const id = pendingChecks.get(e.toolCallId);
          if (e.type === 'tool_execution_end' && id) {
            pendingChecks.delete(e.toolCallId);
            const details = e.result?.details;
            const exitCode = details?.id === id && Number.isInteger(details.exitCode) ? details.exitCode as number : null;
            const receipt = {id, toolCallId: e.toolCallId, exitCode, passed: !e.isError && exitCode === 0 && !details.killed && !details.truncated,
              summary: String(details?.summary ?? e.result?.content?.[0]?.text ?? '').slice(-600)};
            evidence.set(id, receipt);
            traceEvent('check.result', receipt);
          }
          if (e.type === 'tool_execution_end' && !e.isError) successfulTools.add(e.toolName);
          const details = e.args ?? e.result?.content?.filter((b: {type: string}) => b.type === 'text');
          traceEvent(e.type, { turn: turns, id: e.toolCallId, tool: e.toolName, durationMs: e.durationMs,
            isError: e.isError, detail: JSON.stringify(details ?? '').slice(0, 1600) });
        }
        if (e.type === 'agent_settled') settled = !e.aborted;
      }
      if (buffer.length > 8_000_000) throw new Error('Pi JSONL record too large');
    }
    const [code] = await closed;
    signal?.throwIfAborted();
    if (expired) throw new Error(`Pi exceeded ${budget.timeoutMs} ms`);
    if (code !== 0) throw new Error(`Pi exited ${code}: ${diagnostic}`);
    if (buffer.trim() || !settled || reason !== 'stop' || !text.trim()) throw new Error(modelError || `Incomplete Pi session (stop reason: ${reason})`);
    if (outputTokens > budget.maxTokens) throw new Error('Pi exceeded the role output budget');
    return { text, turns, inputTokens, outputTokens, changedFiles:[...changedFiles.values()], successfulTools: [...successfulTools], evidence: [...evidence.values()], unresolvedShellFailures: failedShellCommands.size };
  } finally {
    signal?.removeEventListener('abort', kill);
    metrics.close();
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) kill();
    await closed.catch(() => {});
  }
}
