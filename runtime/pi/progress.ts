import type { WorkerTurn } from './turns.js';

export interface WorkerProgress {
  agent: string;
  turns: WorkerTurn[];
  instanceId: string;
  assignment: string;
  slice?: {
    id: string;
    assignment: string;
    checkIds: string[];
    readFirst: string[];
    upstreamRuns: string[];
    feedbackRun: string | null;
  };
  model: string;
  tools: string;
  contextWindow: number | null;
  lastTurnTokens: number | null;
  receipts?: {id:string; passed:boolean; summary:string}[];
  inputTokens?: number;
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
