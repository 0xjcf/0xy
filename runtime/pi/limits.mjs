import { reviewResponseFormat } from './workflow-review.mjs';
import { diagramFormat,diagramPolicy } from './workflow-diagram.mjs';
import { workflowSources,assignedExamples,prepareWrite,readNeeds,sourceExcerpts } from './document-evidence.mjs';
import { printedTools,documenterExperiment } from './tool-text.mjs';
import { authorizeTool } from './permissions.mjs';
import { planResponseFormat } from './plan-format.mjs';
import { writeSync } from 'node:fs';

export const maxRequestBytes = 24 * 1024;
export const maxRequests = 12;

/** Reserve at least a third of smaller output caps for the specialist verdict.
 * @param {number} outputCap */
export function reviewThinkingBudget(outputCap) {
  return Math.min(2048, Math.floor(outputCap * 2 / 3));
}

const caps = new Map([['read', 3072], ['grep', 2048], ['find', 1024], ['ls', 1024]]);

/** @param {unknown} content */
function messageText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';
}

/** Keep source locations and read ranges without replaying tool invocation syntax.
 * @param {{name?:string,arguments?:string} | undefined} call
 */
function observationSource(call) {
  const name = call?.name ?? 'workspace tool';
  /** @type {{path?:string,pattern?:string,offset?:number,limit?:number}} */
  let args;
  try { args = JSON.parse(call?.arguments ?? '{}'); } catch { return name; }
  if (!args || typeof args !== 'object') return name;
  const parts = [name, args.path, args.pattern];
  if (Number.isInteger(args.offset)) parts.push(`from line ${args.offset}`);
  if (Number.isInteger(args.limit)) parts.push(`limit ${args.limit}`);
  return parts.filter(part => typeof part === 'string' && part).join(' · ').slice(0, 512);
}

// Only fixed strategies can be carried forward from a validated plan.
const recoveryHints = {
  length: 'Fit a complete plan in the remaining output. Use short brief fields and only the slices needed for the requested deliverable.',
  format: 'Write a complete plan object matching the output schema, using the workspace evidence already supplied.',
  clarification: 'Before asking a question, check the explicit project brief and user decisions. Plan the supported scope when specified. If a material choice remains open, return the question.',
};

/** @param {string} reason @param {string} answer @param {boolean} hasBrief */
function recoveryReason(reason, answer, hasBrief) {
  if (reason === 'length') return 'length';
  if (reason !== 'stop') return null;
  try {
    const obj = JSON.parse(answer.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi,''));
    if (Array.isArray(obj?.tasks)) return null;
    if (typeof obj?.question === 'string' && obj.question.trim()) return hasBrief ? 'clarification' : null;
  } catch { /* A malformed answer can be regenerated once. */ }
  return 'format';
}

/**
 * Build a separate answer request. Prior tool calls are conversation syntax to
 * Inkling; pass their observations as data alongside the assignment instead.
 * @param {Record<string, unknown>} payload
 * @param {number} originalBytes
 * @param {number} request
 * @param {string} finalPrompt
 * @param {keyof typeof recoveryHints | null} [correction]
 */
export function finishPlannerExploration(payload, originalBytes, request, finalPrompt, correction = null) {
  if (!Array.isArray(payload.messages)) return null;
  if (!correction && (!payload.messages.some(m => m.role === 'tool') ||
      (request < 4 && originalBytes < 0.75 * maxRequestBytes))) return null;

  const history = payload.messages;
  const assignment = messageText(history.find(m => m.role === 'user')?.content);
  const calls = new Map(history.flatMap(m => (m.tool_calls ?? []).map(
    /** @param {{id:string,function?:{name:string,arguments:string}}} call */ call => [call.id, call.function])));
  const observations = history.filter(m => m.role === 'tool').map(message => {
    const call = calls.get(message.tool_call_id);
    return {source:observationSource(call), excerpt:messageText(message.content)};
  });
  // Put the request and project decisions immediately before generation, even
  // after a long batch of observations. Preserve both sources verbatim.
  const packet = { observations, ...JSON.parse(assignment) };
  if (correction) packet.correction = correction;
  if (correction === 'clarification') {
    const lastAnswer = history.filter(m => m.role === 'assistant').at(-1);
    packet.questionToCheck = messageText(lastAnswer?.content).slice(0,1500);
  }
  const prior = packet.priorRecovery;
  const strategy = correction ?? (prior && Object.hasOwn(recoveryHints, prior.reason) ? prior.reason : null);
  const instruction = strategy ? recoveryHints[/** @type {keyof typeof recoveryHints} */ (strategy)] : '';
  const answer = {role:'user', content:JSON.stringify(packet)};
  payload.messages = [{role:'system', content:[finalPrompt,instruction].filter(Boolean).join('\n\n')}, answer];
  delete payload.tools;
  delete payload.tool_choice;
  delete payload.parallel_tool_calls;
  payload.response_format = planResponseFormat;
  payload.reasoning_effort = 'none';
  payload.chat_template_kwargs = {...(typeof payload.chat_template_kwargs === 'object' ? payload.chat_template_kwargs : {}), enable_thinking:false};
  let shortenedResults = 0;
  for (const item of observations) {
    if (Buffer.byteLength(JSON.stringify(payload)) <= maxRequestBytes) break;
    const notice = '[Earlier observation omitted to fit the planning request.]';
    if (item.excerpt.length <= notice.length) continue;
    item.excerpt = notice;
    shortenedResults++;
    answer.content = JSON.stringify(packet);
  }
  return {originalBytes, shortenedResults, observations:observations.length, reasoningEffort:'none', correction,
    ...(prior && {priorTraceId:prior.traceId}), mode:planResponseFormat.type, schema:planResponseFormat.json_schema.name};
}

/** Compact older successful read results on a copy of the outgoing history.
 * @param {Record<string,unknown>} payload @param {Set<string>} reads
 * @param {number} originalBytes
 */
export function compactWorkerReads(payload, reads, originalBytes) {
  let bytes = originalBytes;
  let shortenedResults = 0;
  if (bytes > maxRequestBytes && Array.isArray(payload.messages)) {
    const messages = payload.messages.slice();
    payload.messages = messages;
    const calls = new Map(messages.flatMap(m => (m.tool_calls ?? []).map(
      /** @param {{id:string,function:{name:string,arguments:string}}} c */ c => [c.id,c.function])));
    // Keep all observations from the latest tool-call batch intact.
    const latest = messages.map(m => m.role).lastIndexOf('assistant');
    for (let index = 0; index < latest && bytes > maxRequestBytes; index++) {
      const m = messages[index];
      const call = calls.get(m.tool_call_id);
      if (m.role !== 'tool' || call?.name !== 'read' || !reads.has(m.tool_call_id) || typeof m.content !== 'string') continue;
      const notice = '[Earlier excerpt shortened: ' + observationSource(call) + ']';
      const excess = bytes - maxRequestBytes;
      const prefix = Buffer.from(m.content).subarray(0,Math.max(0,Buffer.byteLength(m.content)-excess-Buffer.byteLength(notice)-8)).toString('utf8');
      const candidate = prefix + '\n' + notice;
      if (Buffer.byteLength(candidate) >= Buffer.byteLength(m.content)) continue;
      messages[index] = {...m,content:candidate};
      bytes = Buffer.byteLength(JSON.stringify(payload));
      shortenedResults++;
    }
  }
  return {bytes, shortenedResults};
}

// Loaded explicitly by a single ephemeral Pi process. Stop before sending an
// oversized request, including when tool output has grown the conversation.
/** @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi */
export default function limits(pi) {
  const probeMode = process.env.FACTORY_PI_SPLASH_PROBE;
  if (probeMode === '1' || probeMode === 'job' || probeMode === 'job-stock') {
    /** @type {string | undefined} */
    let requestId;
    pi.on('before_provider_headers', event => { event.headers['x-0xy-budget-probe'] = probeMode; });
    pi.on('after_provider_response', event => {
      const id = event.headers['x-omlx-request-id'];
      requestId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id ?? '') ? id : undefined;
      if (requestId) writeSync(3, JSON.stringify({splashProbe:{requestId}})+'\n');
    });
    pi.on('provider_stream_event', event => {
      const chunk = /** @type {{splash_budget_probe?:Record<string,unknown>, usage?:{completion_tokens_details?:{reasoning_tokens?:number}}} | null} */ (event.data);
      const probe = chunk?.splash_budget_probe;
      if (!requestId || !probe || probe.requestId !== requestId) return;
      /** @param {unknown} value */
      const count = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
      const job = /** @type {{renderedThinking?:boolean,jobThinkingBudget?:number|null,engineThinkingBudget?:number|null,prefixVariant?:string} | undefined} */ (probe.job);
      const observedJob = job && typeof job.renderedThinking === 'boolean' &&
        (job.jobThinkingBudget === null || count(job.jobThinkingBudget) !== null) &&
        (job.engineThinkingBudget === null || count(job.engineThinkingBudget) !== null);
      writeSync(3, JSON.stringify({splashProbe:{requestId, adapterObserved:true,
        ...(observedJob && {job:{renderedThinking:job.renderedThinking,jobThinkingBudget:job.jobThinkingBudget,engineThinkingBudget:job.engineThinkingBudget,
          ...((job.prefixVariant === 'inkling-explicit' || job.prefixVariant === 'stock') && {prefixVariant:job.prefixVariant})}}),
        forwardedThinkingBudget:count(probe.forwardedThinkingBudget), nativeReasoningTokens:count(probe.nativeReasoningTokens),
        nativeOutputTokens:count(probe.nativeOutputTokens), omlxReasoningTokens:count(chunk?.usage?.completion_tokens_details?.reasoning_tokens)}})+'\n');
    });
  }
  let remaining = Number(process.env.FACTORY_PI_OUTPUT_LIMIT);
  const experiment = process.env.FACTORY_PI_ROLE === 'documenter' && process.env.FACTORY_PI_DOCUMENT_EXPERIMENT === documenterExperiment;
  const diagramDraft = process.env.FACTORY_PI_ROLE === 'documenter' && process.env.FACTORY_PI_DOCUMENT_EXPERIMENT === diagramPolicy;
  const initial = remaining;
  const explorationLimit = Math.floor(initial * 3 / 8);
  const handoffReserve = Math.min(128, Math.floor(initial / 8));
  /** @type {import('./document-evidence.mjs').Excerpt[]} */
  const observed = [];
  let supplied = observed;
  const correctionMessage = 'The previous answer printed a tool request. Use a real write or edit call using the supplied source excerpts, or return a blocked JSON handoff identifying the missing source and fact.';
  /** @type {string[]} */
  const toolErrors = [];
  let correctedWrite = false;
  let wrote = false;
  let phase = '';
  let endExploration = false;
  let turns = 0;
  const planner = process.env.FACTORY_PI_ROLE === 'planner';
  /** @type {keyof typeof recoveryHints | null} */
  let correction = null;
  let hasBrief = false;
  const reads = new Set();
  let findUnavailable = false;
  /** @param {string} reason
   * @returns {never}
   */
  function stop(reason) {
    process.stderr.write(`Factory Pi budget: ${reason}\n`);
    process.exit(65);
  }
  const allowed = (process.env.FACTORY_PI_TOOLS ?? '').split(',');
  pi.on('tool_call', (event, ctx) => {
    if (diagramDraft || phase === 'handoff' || (phase === 'write' && !['write','edit'].includes(event.toolName)))
      return {block:true, reason:`Documenter is in the ${phase} phase.`};
    try {
      authorizeTool(process.env.FACTORY_PI_ROLE ?? '', allowed, event.toolName, event.input, ctx.cwd, process.env.FACTORY_PI_INPUT_DIRECTORY);
    } catch (error) {
      return {block:true, reason:error instanceof Error ? error.message : 'Tool access denied.'};
    }
  });
  pi.on('tool_result', event => {
    if (event.toolName === 'read' && !event.isError) reads.add(event.toolCallId);
    if (['write','edit'].includes(event.toolName) && !event.isError) wrote = true;
    if (experiment && event.isError) toolErrors.push(messageText(event.content).slice(0,300));
    if (experiment && event.toolName === 'read' && !event.isError && typeof event.input.path === 'string') {
      for (const item of sourceExcerpts(event.input.path,event.input.offset,messageText(event.content))) {
        if (!observed.some(s=>s.path===item.path && s.start===item.start && s.kind===item.kind)) observed.push(item);
      }
    }
    const cap = caps.get(event.toolName);
    if (!cap) return;
    const text = event.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    if (planner && event.toolName === 'find' && event.isError && text.includes('fd is not available')) {
      findUnavailable = true;
      return {content:[{type:'text', text:`${text} Use ls for directory entries or grep for file content in this workspace.`}]};
    }
    const bytes = Buffer.from(text);
    if (bytes.length <= cap) return;
    const notice = `[Showing start of ${bytes.length} bytes. Narrow the path, pattern or range.]`;
    const available = cap - Buffer.byteLength(notice) - 8;
    const excerpt = bytes.subarray(0, available).toString('utf8');
    return {content: [...event.content.filter(part => part.type !== 'text'),
      {type: 'text', text: `${excerpt}\n${notice}`}]};
  });
  pi.on('before_provider_request', (event,ctx) => {
    if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
      stop('expected an oMLX request object');
    }
    /** @type {Record<string, unknown>} */
    const payload = { ...event.payload };
    delete payload.max_completion_tokens;
    // Keep one correction within the same role budget, including a premature
    // answer during exploration. A small custom budget reserves at most a third.
    const reserve = planner && !correction ? Math.min(512, Math.floor(remaining / 3)) : 0;
    payload.max_tokens = Math.min(remaining - reserve, Number(process.env.FACTORY_PI_REQUEST_OUTPUT_CAP));
    turns++;
    if (experiment && turns === 1 && Array.isArray(payload.messages)) {
      const assignment = JSON.parse(messageText(payload.messages.find(m => m.role === 'user')?.content));
      if (/mermaid/i.test(JSON.stringify(assignment))) observed.push(...assignedExamples(ctx.cwd,allowed,assignment.readFirst));
    }
    if (experiment) {
      const explorationLeft = explorationLimit - (initial - remaining);
      phase = wrote ? 'handoff' : !endExploration && turns <= 2 && explorationLeft > 0 ? 'explore' : 'write';
      const allowance = phase === 'explore' ? explorationLeft : phase === 'write' ? remaining - handoffReserve : remaining;
      if (allowance <= 0) stop('documenter write allowance exhausted before a successful write');
      payload.max_tokens = Math.min(allowance,Number(process.env.FACTORY_PI_REQUEST_OUTPUT_CAP));
      const instruction = phase === 'explore' ? 'Use targeted reads for the assigned document. You have at most two exploration requests. Prioritize the router and schema when tracing lifecycle transitions.' :
        phase === 'write' ? 'Write the assigned document now using the observed sources. If evidence is insufficient, report the specific blocker.' :
        'Return the required handoff with the observed changed path and outstanding verification.';
      if (Array.isArray(payload.messages)) payload.messages = payload.messages.map((m,i) =>
        i === 0 && ['system','developer'].includes(m.role) ? {...m,content:messageText(m.content)+'\n'+instruction} : m);
      if (phase === 'write' && Array.isArray(payload.tools)) payload.tools = payload.tools.filter(t => ['write','edit'].includes(t.function.name));
      if (phase === 'handoff') { delete payload.tools; delete payload.tool_choice; delete payload.parallel_tool_calls; }
      if (phase !== 'explore') {
        payload.reasoning_effort = 'none';
        payload.chat_template_kwargs = {...(typeof payload.chat_template_kwargs === 'object' ? payload.chat_template_kwargs : {}),enable_thinking:false};
      }
    }
    if (diagramDraft && Array.isArray(payload.messages)) {
      phase = 'draft';
      const assignment = JSON.parse(messageText(payload.messages.find(m=>m.role==='user')?.content));
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
      payload.response_format = diagramFormat;
      payload.reasoning_effort = 'none';
      payload.chat_template_kwargs = {...(typeof payload.chat_template_kwargs === 'object' ? payload.chat_template_kwargs : {}),enable_thinking:false};
      supplied = prepareWrite(payload,workflowSources(ctx.cwd,assignment),'',[],maxRequestBytes);
    }
    if (process.env.FACTORY_PI_ROLE === 'reviewer' && process.env.FACTORY_PI_WORKFLOW_REVIEW === '1') {
      if (turns > 1) stop('workflow review requires one verdict request');
      phase = 'verdict';
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
      if (!Array.isArray(payload.messages)) throw Error('Missing workflow review messages');
      const packet = JSON.parse(messageText(payload.messages.find(m => m.role === 'user')?.content));
      payload.response_format = reviewResponseFormat(packet.ownedEvidence);
      if (packet.specialty === 'workflow-lifecycle' || (packet.specialty === 'workflow-repair-acceptance' && process.env.FACTORY_PI_REPAIR_THINKING_BUDGET === '1')) {
        payload.thinking_budget = reviewThinkingBudget(Number(payload.max_tokens));
      }
      payload.reasoning_effort = 'none';
      payload.chat_template_kwargs = {...(typeof payload.chat_template_kwargs === 'object' ? payload.chat_template_kwargs : {}),enable_thinking:false};
    }
    if (turns === 1 && planner && Array.isArray(payload.messages)) {
      const packet = JSON.parse(messageText(payload.messages.find(m => m.role === 'user')?.content));
      hasBrief = Boolean(packet.projectBrief || packet.projectBriefFile);
    }
    if (findUnavailable && Array.isArray(payload.tools)) payload.tools = payload.tools.filter(t => t.function?.name !== 'find');
    const originalBytes = Buffer.byteLength(JSON.stringify(payload));
    const freshWrite = experiment && phase === 'write';
    if (freshWrite) supplied = prepareWrite(payload,observed,correctedWrite ? correctionMessage : '',toolErrors.slice(-2),maxRequestBytes);
    const finalization = planner
      ? finishPlannerExploration(payload, originalBytes, turns, process.env.FACTORY_PI_PLAN_FINAL_PROMPT ?? '', correction) : null;
    const compacted = planner || freshWrite ? null : compactWorkerReads(payload, reads, originalBytes);
    const bytes = compacted?.bytes ?? Buffer.byteLength(JSON.stringify(payload));
    const admitted = turns <= maxRequests && remaining > 0 && bytes <= maxRequestBytes;
    // Private pipe to the factory parent. Flush even when this request is rejected.
    if (process.env.FACTORY_PI_METRICS_FD === '3') writeSync(3, `${JSON.stringify({request: turns, phase:phase || undefined, sources:(freshWrite || diagramDraft) ? supplied.map(({text,...source})=>source.kind === 'acceptance policy' ? {...source,text} : source) : undefined, bytes, originalBytes, shortenedResults:compacted?.shortenedResults ?? finalization?.shortenedResults ?? 0, admitted, finalization, outputCap:payload.max_tokens, requestedThinkingBudget:payload.thinking_budget})}\n`);
    if (turns > maxRequests) stop('12 model requests exhausted');
    if (remaining <= 0) stop('output tokens exhausted');
    if (bytes > maxRequestBytes) stop('24 KiB request limit exceeded after retaining required context and latest observations');
    return payload;
  });
  pi.on('turn_end', event => {
    if (experiment && phase === 'write' && event.message.role === 'assistant' && event.message.stopReason === 'stop') {
      const requested = printedTools(messageText(event.message.content));
      if (requested.length) {
        const available = allowed.filter(tool => tool === 'write' || tool === 'edit');
        const canCorrect = !correctedWrite && turns + 1 < maxRequests && remaining > handoffReserve;
        const action = canCorrect ? 'correction requested' : correctedWrite ? 'correction exhausted' : 'budget exhausted';
        if (process.env.FACTORY_PI_METRICS_FD === '3') writeSync(3, JSON.stringify({gate:{
          turn:turns, requested, available, action, needs:readNeeds(messageText(event.message.content),supplied), remainingOutputTokens:remaining,
        }})+'\n');
        if (canCorrect) {
          correctedWrite = true;
          return {continue:true, entries:[...event.entries,{
            type:'custom_message',customType:'documenter-write-correction',display:false,
            content:'The previous answer printed a tool request. Those requests performed no action. Use a real write or edit call for the assigned document using observed evidence. If a source is missing, return a JSON handoff with status "blocked" and a summary naming the missing file or excerpt and the fact needed from it.',
          }]};
        }
      }
    }
    if (experiment && phase === 'explore' && event.message.role === 'assistant' && event.message.stopReason === 'length' && remaining > handoffReserve) {
      endExploration = true;
      return {continue:true, entries:[...event.entries,{type:'custom_message',customType:'documenter-write',display:false,content:'Exploration allowance used. Continue to the assigned document.'}]};
    }
    if (!planner || correction || turns >= maxRequests || remaining <= 0 || event.message.role !== 'assistant') return;
    const m = event.message;
    if (!(m.usage?.output > 0)) return;
    correction = recoveryReason(m.stopReason, messageText(m.content), hasBrief);
    if (correction) return {continue:true, entries:[...event.entries, {
      type:'custom_message', customType:'factory-plan-recovery', display:false, content:recoveryHints[correction],
    }]};
  });
  pi.on('message_end', ({ message }) => {
    if (message.role !== 'assistant') return;
    const used = message.usage?.output;
    if (message.stopReason === 'toolUse' && !(used > 0)) stop('missing tool-turn usage');
    if (Number.isSafeInteger(used)) remaining -= used;
  });
}
