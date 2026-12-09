#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runAgent } from '../../runtime/agent-runner.js';

/**
 * Documenter runtime.
 * Usage: tsx agents/documenter/runtime.ts "<prompt>" [--provider <name>] [--model <model>]
 */
async function main() {
  const { values, positionals } = parseArgs({
    options: { provider: { type: 'string' }, model: { type: 'string' } }, allowPositionals: true,
  });
  const { provider: providerName, model } = values;
  const prompt = positionals.join(' ');
  if (!prompt) {
    console.error('usage: tsx agents/documenter/runtime.ts "<prompt>" [--provider <name>] [--model <model>]');
    process.exit(1);
  }
  const result = await runAgent({ agent: 'documenter', prompt, providerName, model });
  console.log(result.text);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
