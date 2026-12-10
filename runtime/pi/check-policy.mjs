import { realpathSync, statSync } from 'node:fs';
import { relative } from 'node:path';
import { workspacePath } from './permissions.mjs';

/** @param {unknown} value @param {string} cwd
 * @returns {{kind:'node', path:string} | {kind:'file-contains'|'file-equals',path:string,expected:string}} */
export function checkRecipe(value, cwd) {
  if (!Array.isArray(value) || !value.every((x) => typeof x === 'string'))
    throw new Error('Invalid acceptance check recipe.');
  const [kind, file, expected] = value;
  if (kind === 'node' && file && value.length === 2 && /^\.pi\/checks\/[a-zA-Z0-9_-]+\.mjs$/.test(file)) {
    const path = workspacePath(cwd, file);
    if (relative(realpathSync(cwd), path) === file && statSync(path).isFile()) return { kind: 'node', path };
  }
  if (
    (kind === 'file-equals' || kind === 'file-contains') &&
    expected !== undefined &&
    value.length === 3 &&
    file &&
    !file.startsWith('/') &&
    !file.split('/').includes('..') &&
    (kind === 'file-equals' || expected.length > 0)
  ) {
    return { kind, path: workspacePath(cwd, file), expected };
  }
  throw new Error(
    'Unsupported check recipe. Use file-equals, file-contains or an existing owner-provided node .pi/checks/<name>.mjs verifier.',
  );
}
