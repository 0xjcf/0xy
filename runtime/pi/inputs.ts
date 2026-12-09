import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Db } from '../../db/index.js';

export interface AcceptanceCheck {
  id: string;
  criterion: string;
  argv?: string[];
}

export interface SliceInputs {
  checks: AcceptanceCheck[];
  readFirst: string[];
}

export function readFirstFiles(value: unknown, cwd: string): string[] {
  if (!Array.isArray(value) || value.length > 3) throw new Error('readFirst takes up to three existing workspace files');
  const root = realpathSync(cwd);
  return value.map(path => {
    if (typeof path !== 'string' || isAbsolute(path) || path.split(/[\\/]/).includes('..')) throw new Error('Invalid readFirst path');
    const file = realpathSync(resolve(root, path));
    const rel = relative(root, file);
    if (rel.startsWith(`..${sep}`) || rel === '..' || !statSync(file).isFile()) throw new Error(`Invalid readFirst file: ${path}`);
    return path;
  });
}

export function loadSliceInputs(db: Db, taskId: string, sliceId: string): SliceInputs | undefined {
  const row = db.prepare('SELECT check_ids,read_first FROM slice_inputs WHERE slice_id=?').get(sliceId) as
    {check_ids: string; read_first: string} | undefined;
  if (!row) return undefined;
  const get = db.prepare('SELECT criterion,argv FROM task_checks WHERE task_id=? AND check_id=?');
  const checks = (JSON.parse(row.check_ids) as string[]).map(id => {
    const check = get.get(taskId, id) as {criterion: string; argv: string | null} | undefined;
    if (!check) throw new Error(`Missing assigned acceptance check ${id}`);
    return {id, criterion: check.criterion, ...(check.argv ? {argv: JSON.parse(check.argv) as string[]} : {})};
  });
  return {checks, readFirst: JSON.parse(row.read_first)};
}

/** An executable criterion needs a tester that sees every contributing writer's handoff. */
export function validateVerification(db: Db, taskId: string) {
  const checks = db.prepare('SELECT check_id FROM task_checks WHERE task_id=? AND argv IS NOT NULL').all(taskId) as {check_id:string}[];
  if (!checks.length) return;
  const owners = db.prepare(`SELECT s.id, s.agent, j.value AS checkId FROM slices s
    JOIN slice_inputs i ON i.slice_id=s.id JOIN json_each(i.check_ids) j WHERE s.task_id=?`).all(taskId) as
    {id:string; agent:string; checkId:string}[];
  const ancestors = db.prepare(`WITH RECURSIVE deps(id) AS (
    SELECT upstream_id FROM slice_dependencies WHERE slice_id=?
    UNION SELECT upstream_id FROM slice_dependencies JOIN deps ON slice_id=deps.id
  ) SELECT id FROM deps`);
  for (const {check_id: id} of checks) {
    const members = owners.filter(owner => owner.checkId === id);
    const writers = members.filter(owner => owner.agent === 'builder' || owner.agent === 'documenter');
    const covered = members.filter(owner => owner.agent === 'tester').some(tester => {
      const upstream = new Set((ancestors.all(tester.id) as {id:string}[]).map(row => row.id));
      return writers.every(writer => upstream.has(writer.id));
    });
    if (!covered) throw new Error(`Executable check ${id} needs an assigned tester downstream of its contributing writers`);
  }
}
