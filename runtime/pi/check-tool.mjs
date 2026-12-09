import { Type } from 'typebox';

/** @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi */
export default function registerChecks(pi) {
  /** @type {Array<{id:string, argv:string[]}>} */
  const checks = JSON.parse(process.env.FACTORY_PI_CHECKS ?? '[]');
  pi.registerTool({
    name: 'run_check',
    label: 'Run assigned acceptance check',
    description: 'Run the configured command for one assigned check ID and return its exit code and output.',
    parameters: Type.Object({ id: Type.String() }, {additionalProperties: false}),
    executionMode: 'sequential',
    async execute(_callId, {id}, signal, _update, ctx) {
      const argv = checks.find(check => check.id === id)?.argv;
      if (!argv?.[0]) throw new Error(`Unknown assigned check: ${id}`);
      const result = await pi.exec(argv[0], argv.slice(1), {cwd: ctx.cwd, maxBuffer: 1024 * 1024, ...(signal && {signal})});
      const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n');
      const summary = output.slice(-600);
      return {content: [{type: 'text', text: `${id}: exit ${result.code}\n${summary}`}],
        details: {id, exitCode: result.code, summary, killed: result.killed, truncated: result.truncated}};
    },
  });
}
