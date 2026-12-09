import { resolve } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const ROOT = resolve(__dirname, '..');

export interface RuntimeConfig {
  dbPath: string;
  defaultProvider: string;
  defaultModel: string | undefined;
}

export function loadConfig(): RuntimeConfig {
  return {
    dbPath: process.env.FACTORY_DB ?? resolve(ROOT, 'data', 'factory.db'),
    defaultProvider: process.env.FACTORY_PROVIDER ?? 'omlx',
    defaultModel: process.env.FACTORY_MODEL,
  };
}

export const LOCAL_MODEL = 'Inkling-2-Mini-4bit';

export function resolveModel(provider: string, override?: string) {
  return override ?? process.env.FACTORY_MODEL ?? (provider === 'omlx' ? LOCAL_MODEL : undefined);
}
