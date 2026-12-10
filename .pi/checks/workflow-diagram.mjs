import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { marked } from 'marked';

// Supply Mermaid's sanitizer with a DOM. Parsing needs neither rendering nor script execution.
globalThis.window = new JSDOM('').window;
globalThis.document = window.document;
const { default: mermaid } = await import('mermaid');
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });

const markdown = await readFile('docs/workflow.md', 'utf8');
const blocks = [];
marked.walkTokens(marked.lexer(markdown), (token) => {
  if (token.type === 'code' && token.lang?.trim().toLowerCase() === 'mermaid') blocks.push(token);
});
if (!blocks.length) throw new Error('Expected a fenced Mermaid flowchart in docs/workflow.md.');
let flowcharts = 0;
for (const block of blocks) {
  const lines = block.raw.trimEnd().split(/\r?\n/);
  const opening = lines[0].trimStart().match(/^(\x60{3,}|~{3,})/)?.[1];
  const closing = lines.at(-1).trim();
  if (!opening || closing.length < opening.length || [...closing].some((ch) => ch !== opening[0]))
    throw new Error('Close the Mermaid code fence in docs/workflow.md.');
  const diagram = await mermaid.parse(block.text);
  if (diagram.diagramType.startsWith('flowchart')) flowcharts++;
}
if (!flowcharts) throw new Error('Expected a workflow flowchart in docs/workflow.md.');
console.log(`Parsed ${blocks.length} Mermaid block(s), including ${flowcharts} flowchart(s).`);
