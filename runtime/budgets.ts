/** Per-invocation output token and wall-clock limits. The orchestrator routes in code. */
const defaults: Record<string, readonly [number, number]> = {
  orchestrator: [1024, 90_000],
  planner: [2048, 180_000],
  builder: [4096, 300_000],
  tester: [1536, 120_000],
  reviewer: [3072, 120_000],
  documenter: [1024, 90_000],
};

function limit(value: string | number, label: string) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 2_147_483_647) {
    throw new Error(`${label} must be a positive 32-bit integer`);
  }
  return n;
}

export function budgetFor(agent: string, timeoutMs?: number) {
  const [tokens, ms] = defaults[agent] ?? [1024, 90_000];
  const prefix = `FACTORY_${agent.toUpperCase()}_`;
  return {
    maxTokens: limit(process.env[`${prefix}MAX_TOKENS`] ?? tokens, `${prefix}MAX_TOKENS`),
    timeoutMs: limit(timeoutMs ?? process.env[`${prefix}TIMEOUT_MS`] ?? process.env.FACTORY_TIMEOUT_MS ?? ms, `${prefix}TIMEOUT_MS`),
  };
}
