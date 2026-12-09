-- 0xy factory planning store.
-- Projects contain tasks (assigned to a team of agents); tasks contain slices
-- (assigned to an individual agent). Runs record headless invocations.

CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'planning'
              CHECK (status IN ('planning','in_progress','review','done','archived')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  team        TEXT NOT NULL DEFAULT 'planner,builder,tester,reviewer,documenter',
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending','assigned','in_progress','review','done','blocked')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);

CREATE TABLE IF NOT EXISTS slices (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent       TEXT NOT NULL CHECK (agent IN ('planner','builder','tester','reviewer','documenter')),
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending','in_progress','review','done','blocked')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_slices_task ON slices(task_id);

CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  slice_id    TEXT REFERENCES slices(id) ON DELETE SET NULL,
  agent       TEXT NOT NULL,
  provider    TEXT NOT NULL,
  model       TEXT,
  status      TEXT NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued','running','completed','failed')),
  input       TEXT,
  output      TEXT,
  error       TEXT,
  started_at  TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_slice ON runs(slice_id);

CREATE TABLE IF NOT EXISTS trace_spans (
  span_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  parent_id TEXT REFERENCES trace_spans(span_id),
  operation TEXT NOT NULL,
  started_at TEXT NOT NULL,
  duration_ms REAL,
  status TEXT NOT NULL,
  input TEXT NOT NULL,
  outcome TEXT
);
CREATE INDEX IF NOT EXISTS idx_trace_spans_trace ON trace_spans(trace_id);

CREATE TABLE IF NOT EXISTS pi_chains (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  owner_pid INTEGER,
  active_run TEXT REFERENCES runs(id)
);

CREATE TABLE IF NOT EXISTS slice_dependencies (
  slice_id TEXT NOT NULL REFERENCES slices(id) ON DELETE CASCADE,
  upstream_id TEXT NOT NULL REFERENCES slices(id) ON DELETE CASCADE,
  PRIMARY KEY (slice_id, upstream_id),
  CHECK (slice_id != upstream_id)
);

CREATE TABLE IF NOT EXISTS project_workspaces (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_checks (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  check_id TEXT NOT NULL,
  criterion TEXT NOT NULL,
  argv TEXT,
  PRIMARY KEY (task_id, check_id)
);

CREATE TABLE IF NOT EXISTS slice_inputs (
  slice_id TEXT PRIMARY KEY REFERENCES slices(id) ON DELETE CASCADE,
  check_ids TEXT NOT NULL,
  read_first TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_context (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  constraints_text TEXT NOT NULL
);
