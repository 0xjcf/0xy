import { openDb, migrate } from '../../db/index.js';
import { loadConfig } from '../../runtime/config.js';
import { listProjects, listTasks, listSlices } from '../../db/queries.js';

/** Read-only planning-store access for the documenter agent. */
export function createDocumenterTools() {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  migrate(db);
  return {
    listProjects: () => listProjects(db),
    listTasks: (projectId: string) => listTasks(db, projectId),
    listSlices: (taskId: string) => listSlices(db, taskId),
    close: () => db.close(),
  };
}
