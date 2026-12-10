import type { AgentName } from '../../db/queries.js';
import { inspectionTools } from './permissions.mjs';

const inspect = inspectionTools.join(',');
const modify = [...inspectionTools, 'edit', 'write'].join(',');

export const profiles = {
  planner: { tools: inspect },
  builder: { tools: modify },
  tester: { tools: inspect },
  reviewer: { tools: inspect },
  documenter: { tools: modify },
} satisfies Record<AgentName, { tools: string }>;
