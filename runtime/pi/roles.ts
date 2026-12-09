import type { AgentName } from '../../db/queries.js';

export const profiles = {
  planner: { tools: 'read,find,grep,ls' },
  builder: { tools: 'read,find,grep,ls,edit,write' },
  tester: { tools: 'read,find,grep,ls,bash' },
  reviewer: { tools: 'read,find,grep,ls' },
  documenter: { tools: 'read,find,grep,ls,edit,write' },
} satisfies Record<AgentName, { tools: string }>;
