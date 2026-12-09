export interface WorkerProgress {
  agent: string;
  assignment: string;
  model: string;
  tools: string;
  contextWindow: number | null;
  lastTurnTokens: number | null;
  outputTokens: number;
  outputBudget: number;
  requestBytes: number | null;
  maxRequestBytes: number;
  requests: number;
  maxRequests: number;
  timeoutMs: number;
  activity: string;
}

export type ProgressListener = (progress: WorkerProgress) => void;
