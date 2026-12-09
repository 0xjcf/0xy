import {
  createProject, getProject, listProjects, updateProjectStatus,
  createTask, getTask, listTasks, updateTaskStatus,
  createSlice, getSlice, listSlices, updateSliceStatus,
  createRun, listRuns, finishRun,
  type AgentName, type ProjectStatus, type SliceStatus, type TaskStatus,
} from '../../db/queries.js';
import type { Db } from '../../db/index.js';
import { runAgent } from '../../runtime/agent-runner.js';

export interface OrchestratorTools {
  listProjects(): ReturnType<typeof listProjects>;
  getProject(id: string): ReturnType<typeof getProject>;
  createProject(input: { name: string; description?: string; workspace?: string }): ReturnType<typeof createProject>;
  setProjectStatus(id: string, status: ProjectStatus): void;
  listTasks(projectId: string): ReturnType<typeof listTasks>;
  getTask(id: string): ReturnType<typeof getTask>;
  createTask(input: { projectId: string; title: string; description?: string; team?: string }): ReturnType<typeof createTask>;
  setTaskStatus(id: string, status: TaskStatus): void;
  listSlices(taskId: string): ReturnType<typeof listSlices>;
  getSlice(id: string): ReturnType<typeof getSlice>;
  createSlice(input: { taskId: string; agent: AgentName; title: string; description?: string; dependsOn?: string[] }): ReturnType<typeof createSlice>;
  setSliceStatus(id: string, status: SliceStatus): void;
  listRuns(sliceId?: string): ReturnType<typeof listRuns>;
  createRun(input: { sliceId?: string | null | undefined; agent: string; provider: string; model?: string | null | undefined; input?: string | null | undefined }): ReturnType<typeof createRun>;
  finishRun(id: string, outcome: { status: 'completed' | 'failed'; output?: string; error?: string }): void;
  runAgent: typeof runAgent;
}

export function createOrchestratorTools(db: Db): OrchestratorTools {
  return {
    listProjects: () => listProjects(db),
    getProject: (id) => getProject(db, id),
    createProject: (input) => createProject(db, input),
    setProjectStatus: (id, status) => updateProjectStatus(db, id, status),
    listTasks: (projectId) => listTasks(db, projectId),
    getTask: (id) => getTask(db, id),
    createTask: (input) => createTask(db, input),
    setTaskStatus: (id, status) => updateTaskStatus(db, id, status),
    listSlices: (taskId) => listSlices(db, taskId),
    getSlice: (id) => getSlice(db, id),
    createSlice: (input) => createSlice(db, input),
    setSliceStatus: (id, status) => updateSliceStatus(db, id, status),
    listRuns: (sliceId) => listRuns(db, sliceId),
    createRun: (input) => createRun(db, input),
    finishRun: (id, outcome) => finishRun(db, id, outcome),
    runAgent,
  };
}
