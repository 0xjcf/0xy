import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const inspectionTools = ['read', 'find', 'grep', 'ls'];
const factoryRoot = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const controlPaths = new Set([
  'agents',
  'runtime',
  'db',
  'data',
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
]);

/** @param {string} root @param {string} target */
function inside(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith(`..${sep}`);
}

/** Resolve missing leaves through their existing parent. Reject dangling links. @param {string} path @returns {string} */
function physicalPath(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  return join(physicalPath(dirname(path)), basename(path));
}

/** @param {string} cwd @param {string} path @param {string} [extraRoot] */
export function workspacePath(cwd, path, extraRoot) {
  if (!path || path.includes('\0') || /^(?:@|~|file:)|[\u00A0\u2000-\u200A\u202F\u205F\u3000]/u.test(path))
    throw new Error('Use a literal workspace path.');
  const target = physicalPath(resolve(cwd, path));
  if (!inside(realpathSync(cwd), target) && !(extraRoot && inside(realpathSync(extraRoot), target)))
    throw new Error('Path is outside the assigned workspace.');
  return target;
}

/** @param {string} role @param {string[]} allowed @param {string} name @param {Record<string,unknown>} input
 * @param {string} cwd @param {string} [inputDirectory] */
export function authorizeTool(role, allowed, name, input, cwd, inputDirectory) {
  if (!allowed.includes(name)) throw new Error(`${role} cannot call ${name}.`);
  const writing = name === 'edit' || name === 'write';
  if (!writing && !inspectionTools.includes(name)) return;
  const path = input.path ?? '.';
  if (typeof path !== 'string') throw new Error('Expected a workspace path.');
  const target = workspacePath(cwd, path, role === 'planner' && !writing ? inputDirectory : undefined);
  const info = statSync(target, { throwIfNoEntry: false });
  // Pi read also tries alternate spellings when the given path is missing.
  if (name === 'read' && !info?.isFile()) throw new Error(`File not found or not a regular file: ${path}`);
  if (!writing) return;
  const parts = relative(realpathSync(cwd), target).toLowerCase().split(sep);
  const file = parts.at(-1) ?? '';
  const guarded =
    parts.some((p) => p.startsWith('.') || p === 'node_modules') || /\.db(?:-(?:wal|shm|journal))?$/.test(file);
  if (
    guarded ||
    (inside(factoryRoot, target) &&
      controlPaths.has(relative(factoryRoot, target).toLowerCase().split(sep)[0] ?? '')) ||
    (info && (!info.isFile() || info.nlink > 1))
  )
    throw new Error('This path is protected from agent writes.');
  if (
    role === 'documenter' &&
    !(parts[0] === 'docs' && /\.(?:md|txt|rst|mmd|mermaid)$/.test(file)) &&
    !(parts.length === 1 && /^(?:readme|changelog|contributing)(?:\.md|\.rst|\.txt)?$/.test(file))
  )
    throw new Error(
      'Documenter writes are limited to documentation under docs/ and top-level README, CHANGELOG or CONTRIBUTING files.',
    );
}
