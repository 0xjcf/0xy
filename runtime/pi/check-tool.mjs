import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Type } from 'typebox';
import { checkRecipe } from './check-policy.mjs';

/** @param {unknown} argv @param {string} cwd @param {AbortSignal | undefined} signal */
export async function executeCheck(argv, cwd, signal) {
  const recipe = checkRecipe(argv, cwd);
  if (recipe.kind !== 'node') {
    const info = await stat(recipe.path);
    if (!info.isFile() || info.size > 1024 * 1024)
      throw new Error('File checks require a regular file of at most 1 MiB.');
    const actual = await readFile(recipe.path, { encoding: 'utf8', signal });
    const passed = recipe.kind === 'file-equals' ? actual === recipe.expected : actual.includes(recipe.expected);
    return { exitCode: passed ? 0 : 1, summary: passed ? 'File matched.' : 'File did not match.' };
  }
  try {
    const result = await promisify(execFile)(
      process.execPath,
      ['--experimental-permission', `--allow-fs-read=${await realpath(cwd)}`, recipe.path],
      { cwd, env: {}, signal, timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
    );
    return { exitCode: 0, summary: [result.stdout, result.stderr].join('\n').trim().slice(-600) };
  } catch (error) {
    const e = /** @type {Error & {code?:number, stderr?:string, stdout?:string}} */ (error);
    if (typeof e.code !== 'number' || !Number.isInteger(e.code)) throw error;
    return { exitCode: e.code, summary: [e.stdout, e.stderr].filter(Boolean).join('\n').trim().slice(-600) };
  }
}

/** @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi */
export default function registerChecks(pi) {
  /** @type {Array<{id:string, argv:string[]}>} */
  const checks = JSON.parse(process.env.FACTORY_PI_CHECKS ?? '[]');
  pi.registerTool({
    name: 'run_check',
    label: 'Run assigned acceptance check',
    description: 'Verify one assigned acceptance check by ID and return its result.',
    parameters: Type.Object({ id: Type.String() }, { additionalProperties: false }),
    executionMode: 'sequential',
    async execute(_callId, { id }, signal, _update, ctx) {
      const check = checks.find((check) => check.id === id);
      if (!check) throw new Error(`Unknown assigned check: ${id}`);
      const result = await executeCheck(check.argv, ctx.cwd, signal);
      return {
        content: [{ type: 'text', text: `${id}: exit ${result.exitCode}\n${result.summary}` }],
        details: { id, ...result },
      };
    },
  });
}
