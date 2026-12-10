// Extract names for diagnostics only. Printed tool arguments are never dispatched.
/** @param {string} text */
export function printedTools(text) {
  if (!text.trimStart().startsWith('<|message_model|>')) return [];
  return Array.from(text.matchAll(/<\|message_model\|>([A-Za-z0-9_-]{1,64})<\|content_invoke_tool_json\|>/g), match => match[1]);
}

export const documenterExperiment = 'bounded-documenter-write-v3';
