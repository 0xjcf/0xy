import { resolve } from 'node:path';
import type { Db } from './index.js';

export type ProjectStatus = 'planning' | 'in_progress' | 'review' | 'done' | 'archived';
export type TaskStatus = 'pending' | 'assigned' | 'in_progress' | 'review' | 'done' | 'blocked';
export type SliceStatus = 'pending' | 'in_progress' | 'review' | 'done' | 'blocked';
export type AgentName = 'planner' | 'builder' | 'tester' | 'reviewer' | 'documenter';
export type RunStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface Project {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: string;
  project_id: string;
  title: string;
  description: string;
  team: string;
  status: TaskStatus;
  created_at: string;
  updated_at: string;
}

export interface Slice {
  id: string;
  task_id: string;
  agent: AgentName;
  title: string;
  description: string;
  status: SliceStatus;
  created_at: string;
  updated_at: string;
}

export interface Run {
  id: string;
  slice_id: string | null;
  agent: string;
  provider: string;
  model: string | null;
  status: RunStatus;
  input: string | null;
  output: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

const uid = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;

function inserted<T>(row: T | undefined, id: string): T {
  if (!row) throw new Error(`Missing row after insert: ${id}`);
  return row;
}

function touch(db: Db, table: string, id: string): void {
  db.prepare(`UPDATE ${table} SET updated_at = datetime('now') WHERE id = ?`).run(id);
}

// --- projects ---

export function createProject(db: Db, input: { name: string; description?: string; workspace?: string }): Project {
  const id = uid('prj');
  return db.transaction(() => {
    db.prepare('INSERT INTO projects (id, name, description) VALUES (?, ?, ?)')
      .run(id, input.name, input.description ?? '');
    db.prepare('INSERT INTO project_workspaces(project_id,path) VALUES (?,?)')
      .run(id, resolve(input.workspace ?? process.cwd()));
    return inserted(getProject(db, id), id);
  }).immediate();
}

export function getProject(db: Db, id: string): Project | undefined {
  return db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Project | undefined;
}

export function listProjects(db: Db): Project[] {
  return db.prepare(`SELECT * FROM projects ORDER BY created_at DESC`).all() as Project[];
}

export function updateProjectStatus(db: Db, id: string, status: ProjectStatus): void {
  db.prepare(`UPDATE projects SET status = ? WHERE id = ?`).run(status, id);
  touch(db, 'projects', id);
}

// --- tasks ---

export function createTask(db: Db, input: {
  projectId: string;
  title: string;
  description?: string;
  team?: string;
}): Task {
  const id = uid('tsk');
  db.prepare(
    `INSERT INTO tasks (id, project_id, title, description, team) VALUES (?, ?, ?, ?, ?)`
  ).run(id, input.projectId, input.title, input.description ?? '', input.team ?? 'planner,builder,tester,reviewer,documenter');
  return inserted(getTask(db, id), id);
}

export function getTask(db: Db, id: string): Task | undefined {
  return db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as Task | undefined;
}

export function listTasks(db: Db, projectId: string): Task[] {
  return db.prepare(`SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at ASC`).all(projectId) as Task[];
}

export function updateTaskStatus(db: Db, id: string, status: TaskStatus): void {
  db.prepare(`UPDATE tasks SET status = ? WHERE id = ?`).run(status, id);
  touch(db, 'tasks', id);
}

// --- slices ---

export function createSlice(db: Db, input: {
  taskId: string;
  agent: AgentName;
  title: string;
  description?: string;
  dependsOn?: string[];
}): Slice {
  const id = uid('slc');
  return db.transaction(() => {
    db.prepare('INSERT INTO slices (id, task_id, agent, title, description) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.taskId, input.agent, input.title, input.description ?? '');
    for (const upstream of new Set(input.dependsOn)) {
      if (getSlice(db, upstream)?.task_id !== input.taskId) throw new Error('Handoffs must come from the same task');
      db.prepare('INSERT INTO slice_dependencies VALUES (?, ?)').run(id, upstream);
    }
    return inserted(getSlice(db, id), id);
  }).immediate();
}

export function getSlice(db: Db, id: string): Slice | undefined {
  return db.prepare(`SELECT * FROM slices WHERE id = ?`).get(id) as Slice | undefined;
}

export function listSlices(db: Db, taskId: string): Slice[] {
  return db.prepare(`SELECT * FROM slices WHERE task_id = ? ORDER BY created_at ASC, rowid ASC`).all(taskId) as Slice[];
}

export function updateSliceStatus(db: Db, id: string, status: SliceStatus): void {
  db.prepare(`UPDATE slices SET status = ? WHERE id = ?`).run(status, id);
  touch(db, 'slices', id);
}

// --- runs ---

export function createRun(db: Db, input: {
  sliceId?: string | null | undefined;
  agent: string;
  provider: string;
  model?: string | null | undefined;
  input?: string | null | undefined;
}): Run {
  const id = uid('run');
  db.prepare(
    `INSERT INTO runs (id, slice_id, agent, provider, model, input) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, input.sliceId ?? null, input.agent, input.provider, input.model ?? null, input.input ?? null);
  return inserted(getRun(db, id), id);
}

export function getRun(db: Db, id: string): Run | undefined {
  return db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as Run | undefined;
}

export function listRuns(db: Db, sliceId?: string): Run[] {
  if (sliceId) {
    return db.prepare(`SELECT * FROM runs WHERE slice_id = ? ORDER BY started_at DESC`).all(sliceId) as Run[];
  }
  return db.prepare(`SELECT * FROM runs ORDER BY started_at DESC`).all() as Run[];
}

export function finishRun(db: Db, id: string, outcome: { status: 'completed' | 'failed'; output?: string; error?: string }): void {
  db.prepare(
    `UPDATE runs SET status = ?, output = ?, error = ?, finished_at = datetime('now') WHERE id = ?`
  ).run(outcome.status, outcome.output ?? null, outcome.error ?? null, id);
}
