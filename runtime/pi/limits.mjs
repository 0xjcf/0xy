import { writeSync } from 'node:fs';

export const maxRequestBytes = 24 * 1024;
export const maxRequests = 12;

const caps = new Map([['read', 3072], ['grep', 2048], ['find', 1024], ['ls', 1024], ['bash', 2048]]);

/**
 * Reserve a final tool-free response for planning. Keep the goal, system prompt,
 * call IDs and recent evidence intact when a batch of reads crosses the byte cap.
 * @param {Record<string, unknown>} payload
 * @param {number} originalBytes
 * @param {number} request
 */
export function finishPlannerExploration(payload, originalBytes, request) {
  if (!Array.isArray(payload.messages) || !payload.messages.some(m => m.role === 'tool') ||
      (request < 4 && originalBytes < 0.75 * maxRequestBytes)) return null;

  const messages = [...payload.messages, {role: 'user', content:
    'Finish planning now using the evidence gathered. Return the requested plan JSON, or the clarification question JSON if a decision is missing.'}];
  payload.messages = messages;
  delete payload.tools;
  delete payload.tool_choice;
  delete payload.parallel_tool_calls;
  let shortenedResults = 0;
  for (const [index, message] of messages.entries()) {
    if (Buffer.byteLength(JSON.stringify(payload)) <= maxRequestBytes) break;
    if (message.role !== 'tool') continue;
    const notice = '[Earlier tool output omitted to fit the planning request.]';
    if (JSON.stringify(message.content ?? '').length <= notice.length) continue;
    messages[index] = {...message, content: notice};
    shortenedResults++;
  }
  return {originalBytes, shortenedResults};
}

// Loaded explicitly by a single ephemeral Pi process. Stop before sending an
// oversized request, including when tool output has grown the conversation.
/** @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi */
export default function limits(pi) {
  let remaining = Number(process.env.FACTORY_PI_OUTPUT_LIMIT);
  let turns = 0;
  /** @param {string} reason
   * @returns {never}
   */
  function stop(reason) {
    process.stderr.write(`Factory Pi budget: ${reason}\n`);
    process.exit(65);
  }
  pi.on('tool_result', event => {
    const cap = caps.get(event.toolName);
    if (!cap) return;
    const text = event.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
    const bytes = Buffer.from(text);
    if (bytes.length <= cap) return;
    const tail = event.toolName === 'bash';
    const notice = `[Showing ${tail ? 'end' : 'start'} of ${bytes.length} bytes. Narrow the path, pattern or range.]`;
    const available = cap - Buffer.byteLength(notice) - 8;
    const excerpt = (tail ? bytes.subarray(-available) : bytes.subarray(0, available)).toString('utf8');
    return {content: [...event.content.filter(part => part.type !== 'text'),
      {type: 'text', text: tail ? `${notice}\n${excerpt}` : `${excerpt}\n${notice}`}]};
  });
  pi.on('before_provider_request', event => {
    if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) {
      stop('expected an oMLX request object');
    }
    /** @type {Record<string, unknown>} */
    const payload = { ...event.payload };
    delete payload.max_completion_tokens;
    payload.max_tokens = Math.min(remaining, Number(process.env.FACTORY_PI_REQUEST_OUTPUT_CAP));
    turns++;
    const originalBytes = Buffer.byteLength(JSON.stringify(payload));
    const finalization = process.env.FACTORY_PI_ROLE === 'planner'
      ? finishPlannerExploration(payload, originalBytes, turns) : null;
    const bytes = finalization ? Buffer.byteLength(JSON.stringify(payload)) : originalBytes;
    // Private pipe to the factory parent. Flush even when this request is rejected.
    if (process.env.FACTORY_PI_METRICS_FD === '3') writeSync(3, `${JSON.stringify({request: turns, bytes, finalization})}\n`);
    if (turns > maxRequests) stop('12 model requests exhausted');
    if (remaining <= 0) stop('output tokens exhausted');
    if (bytes > maxRequestBytes) stop('24 KiB request limit exceeded');
    return payload;
  });
  pi.on('message_end', ({ message }) => {
    if (message.role !== 'assistant') return;
    const used = message.usage?.output;
    if (message.stopReason === 'toolUse' && !(used > 0)) stop('missing tool-turn usage');
    if (Number.isSafeInteger(used)) remaining -= used;
  });
}
