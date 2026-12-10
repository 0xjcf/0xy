import { Value } from "typebox/value";

// The real Pi CLI and built-in tools run. Only the oMLX streaming transport is simulated.
const fixtureFetch = async (url, init) => {
  if (!String(url.url ?? url).startsWith('http://pi-fixture.invalid/')) throw Error('Unexpected fixture endpoint');
  const body = JSON.parse(init.body);
  const correction = body.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('previous answer printed a tool request'));
  const active = body.messages.slice(body.messages.findLastIndex(m => m.role === 'user' && !JSON.stringify(m.content).includes('previous answer printed a tool request')));
  const user = active[0].content;
  const packet = JSON.parse(typeof user === 'string' ? user : user.find(p => p.type === 'text').text);
  const results = active.filter(m => m.role === 'tool');
  const toolResult = results[0];
  const tools = {
    'Repair CSV importer': ['write', {path: 'import.mjs', content: 'export function duplicateRow(rows) { const i = rows.findIndex((sku, i) => rows.indexOf(sku) < i); return i < 0 ? null : i + 1; }'}],
    'Document the workflow': ['write',{path:'app.ts', content:'wrong target'}],
    'Verify diagram': ['run_check',{id:'diagram'}],
    'Partial verification': ['run_check', {id:'first'}],
    'Check CSV importer': ['run_check', {id:'duplicate-sku-row'}],
    'build A': ['read', { path:'marker.txt' }],
    'test A': ['run_check', {id:'marker'}],
    'Update the label': ['write', { path:'label.txt', content:'published\n' }],
    'Verify the label': ['run_check', {id:'published-label'}],
  };
  if (packet.slice === 'build A' && results.length === 1 && !JSON.stringify(toolResult.content).includes('Narrow the path')) {
    throw Error('Oversized read reached the model without a narrowing hint');
  }
  if (body.tools?.some(t => t.function.name === 'bash')) throw Error('Agent received bash');
  const parent = Boolean(packet.delegateArgs);
  if (parent && process.env.FACTORY_PI_MODE !== 'general') {
    const allowed = ['plan_project','delegate_slice','run_task','task_status','amend_task','inspect_trace'].sort();
    if (JSON.stringify(body.tools.map(t => t.function.name).sort()) !== JSON.stringify(allowed)) throw Error('Unexpected factory parent tools');
  }
  if (parent && process.env.FACTORY_PI_MODE === 'general' && !body.tools.some(t => t.function.name === 'read')) throw Error('General mode needs read');
  const parentTool = packet.toolName ?? 'delegate_slice';
  if (parent && !body.tools?.some(t => t.function.name === parentTool)) throw Error('Pi did not discover delegate_slice');
  if (!parent && body.tools?.some(t => t.function.name === 'delegate_slice')) throw Error('Worker inherited delegation');
  let tool = !toolResult && (parent ? [parentTool, packet.delegateArgs] : tools[packet.slice]);
  const coordinatorMistake = parent && !correction && !toolResult && packet.delegateArgs.goal === 'coordinator recovery fixture';
  if (coordinatorMistake) tool = undefined;
  if (packet.slice === 'build A' && packet.feedback && results.length === 1) tool = ['write',{path:'repair-marker.txt',content:'fixed'}];
  if (packet.slice === 'Document the workflow' && results.length === 1) tool = ['write',{path:'docs/workflow.mmd', content:'flowchart TD'}];
  if (packet.slice === 'Check CSV importer' && !packet.changedFiles?.some(f => f.path === 'import.mjs' && f.runId && f.toolCallId)) {
    throw Error('Tester missing observed builder edit');
  }
  if (packet.slice === 'Check CSV importer' && results.length === 1 && JSON.stringify(toolResult.content).includes('exit 1')) {
    tool = ['ls', {path:'.'}];
  }
  if (parent && results.length === 1 && packet.delegateArgs.goal === 'text tool fixture') {
    tool = [parentTool, {...packet.delegateArgs, goal:'rephrased retry'}];
  }
  if (['bounded exploration fixture','text tool fixture','tool-shaped answer fixture','length recovery fixture'].includes(packet.goal) && body.tools?.length) {
    tool = packet.goal === 'tool-shaped answer fixture' && !toolResult ? ['read', {path:'projectBrief'}] : ['ls', {path:'.'}];
  }
  if (packet.goal === 'backlog lookup fixture') {
    if ('brief' in packet.existingTasks[0] || packet.existingTasks.length > 10) throw Error('Unbounded backlog packet');
    if (!toolResult) tool = ['read',{path:`${packet.inputDirectory}/${packet.existingTasks[0].file}`}];
    else if (!JSON.stringify(toolResult.content).includes('Import accepts duplicates.')) throw Error('Planner could not retrieve full brief');
  }
  let result = { status: 'ready', summary: packet.slice };
  if (body.response_format?.json_schema?.name === 'workflow_review') {
    if (body.tools?.length || !packet.sources.some(s => s.kind === 'artifact')) throw Error('Missing isolated reviewer evidence');
    if (packet.receipts || packet.checks.some(c => c.id === 'mermaid-source' || c.argv)) throw Error('Executable checks leaked into the reviewer prompt');
    const artifact = packet.sources.find(s => s.kind === 'artifact');
    const wrongEdge = 'n_repair -->|"Limit exceeded"| n_reset';
    const lifecycle = packet.specialty === 'workflow-lifecycle';
    const budgeted = lifecycle || (packet.specialty === 'workflow-repair-acceptance' && process.env.FACTORY_PI_REPAIR_THINKING_BUDGET === '1');
    if (budgeted ? body.thinking_budget !== Math.min(2048, Math.floor(body.max_tokens * 2 / 3)) : 'thinking_budget' in body) throw Error('Incorrect oMLX thinking budget on reviewer request');
    if (packet.specialty && (packet.checks.length !== 1 || packet.checks[0].id !== packet.specialty)) throw Error('Invalid specialist assignment');
    if (lifecycle && packet.sources.some(s=>s.path === 'runtime/pi/route-policy.ts')) throw Error('Repair evidence leaked into lifecycle packet');
    if (packet.specialty === 'workflow-repair-acceptance' && packet.sources.some(s=>s.path === 'runtime/pi/plan.ts')) throw Error('Planning evidence leaked into repair packet');
    if (packet.specialty) {
      const group = packet.ownedEvidence.find(g => g.transition === (lifecycle ? 'handoff' : 'repair'));
      const statement = group.statements.find(s => lifecycle ? s.text.startsWith('n_test -->') : s.text.startsWith('n_repair -->|"Limit exceeded"|'));
      const reference = packet.sources.find(s => lifecycle ? s.text.includes("traceEvent('handoff'") : s.path === 'runtime/pi/route-policy.ts');
      const broken = lifecycle ? statement.text.endsWith('n_ready') : statement.text === wrongEdge;
      const detail = lifecycle
        ? (broken ? 'Tester evidence bypasses the handoff decision recorded by the router.' : 'Tester evidence reaches the recorded handoff decision.')
        : (broken ? 'Exhausting the repair limit returns the writer to work.' : 'The exhausted branch blocks the task at the repair limit.');
      result = {findings:[{id:packet.checks[0].id,outcome:broken ? 'defect' : 'met',statementLine:statement.line,implementationRef:reference.ref,detail}]};
      if (!Value.Check(body.response_format.json_schema.schema,result)) throw Error('Provider schema rejected the owned witness');
    } else {
      const reference = packet.sources.find(s => s.kind === 'acceptance policy');
      result = {findings:packet.checks.map(check => ({
        id:check.id,outcome:'met',artifactLine:'',
        detail:'The diagram separates readiness and user acceptance.',sources:[artifact.ref,reference.ref]
      }))};
    }
  }
  if (packet.artifactContract === 'workflow-diagram-draft-v2') {
    if (body.tools || body.response_format?.json_schema?.name !== 'workflow_diagram_draft' || !packet.sources.some(s=>s.kind==='mermaid example'))
      throw Error('Diagram draft requires tool-free schema and source excerpts');
    if (!packet.sources.some(s=>s.kind==='acceptance policy' && s.text==='Final acceptance remains with the user.')) {
      result = {blocked:{source:'README.md',fact:'Who owns acceptance after review?'}};
    } else if (!packet.feedback && packet.finding?.missingEvidence?.fact !== 'Who owns acceptance after review?') {
      throw Error('Lost the exact prior source blocker');
    } else result = {nodes:[{id:'goal',kind:'input',label:'Goal'},{id:'plan',kind:'task',label:'Plan'},{id:'check',kind:'decision',label:'Ready?'},{id:'review',kind:'output',label:'Await user acceptance'}],
      edges:[{from:'goal',to:'plan',label:''},{from:'plan',to:'check',label:''},{from:'check',to:'review',label:'Yes'}]};
  }
  if (packet.slice === 'Review rendered graph' && (!packet.receipts?.some(r=>r.passed && r.id==='diagram') || !packet.changedFiles?.some(f=>f.path==='docs/workflow.md'))) throw Error('Reviewer missing renderer or tester receipt');
  if (packet.slice === 'build A') result.summary = packet.feedback ? 'fixed marker A' : 'first marker A';
  if (packet.slice === 'test A' && (packet.upstream[0].summary === 'first marker A' || packet.assignment === 'always revise')) {
    result = { status: 'revise', summary: 'A needs repair', builderRunId: packet.upstream[0].runId };
  }
  if (packet.goal) {
    const task = {title:'Import inventory', brief:{outcome:'Report duplicate SKUs.',currentState:'Import accepts duplicates.',scope:'CSV import.',constraints:'Preserve successful imports.'}, acceptance:[{id:'duplicate-sku-row',criterion:'Duplicate SKUs produce a validation error.',argv:['file-contains','import.mjs','duplicateRow']}],
      slices:[{key:'build',checkIds:['duplicate-sku-row'],role:'builder',title:'Detect duplicates',assignment:'Implement duplicate detection.'},
        {key:'review',checkIds:['duplicate-sku-row'],role:'reviewer',title:'Review detection',assignment:'Check duplicate handling.',dependsOn:['build']}]};
    if (packet.goal === 'disconnected tester fixture') {
      task.slices[1].role = 'tester';
      task.slices[1].dependsOn = [];
    } else if (packet.goal === 'unverified executable fixture') {
      // Deliberately keep the builder/reviewer pair without a tester.
    } else if (!packet.goal.startsWith('Fix duplicateRow')) {
      delete task.acceptance[0].argv;
    }
    if (packet.goal.startsWith('Fix duplicateRow')) {
      task.acceptance[0].argv = ['node','.pi/checks/verify.mjs'];
      task.slices[0].title = 'Repair CSV importer';
      task.slices[0].readFirst = ['import.mjs'];
      task.slices[1].title = 'Check CSV importer';
      task.slices[1].role = 'tester';
    }
    result = {tasks: [task]};
    if (packet.goal === 'unapproved recipe fixture') task.acceptance[0].argv = ['node','-e','process.exit(0)'];
    if (packet.goal === 'partial evidence fixture') {
      task.acceptance = ['first', 'second'].map(id => ({id, criterion: id, argv:['file-contains','README.md','0xy']}));
      task.slices = [{key:'verify', role:'tester', title:'Partial verification', assignment:'Verify both IDs.', checkIds:['first','second']}];
    }
    if (packet.goal === 'unassigned fixture') task.slices[0].checkIds = ['missing'];
    if (packet.goal === 'missing file fixture') task.slices[0].readFirst = ['missing-input.txt'];
    if (packet.goal === 'invalid fixture') result.tasks.push({...task,slices:[{...task.slices[1],dependsOn:['absent']}]});
    if (packet.goal === 'grounded clarification fixture' && !packet.correction) result = {question:'Which workflow?'};
    if (packet.goal === 'grounded clarification fixture' && packet.correction && (!packet.questionToCheck?.includes('Which workflow?') || !packet.projectBrief))
      throw Error('Missing question or project evidence on clarification review');
    if (packet.goal === 'ambiguous fixture') result = { question:'Which field identifies an inventory item?' };
  }
  if (parent && toolResult) result = { workerResult: toolResult.content };
  if (body.model !== 'Inkling-2-Mini-4bit' || (!parent && !Number.isInteger(body.max_tokens))) throw Error('Unexpected request limits or model');
  const replayUsage = [76,190,61];
  const priorOutput = packet.goal === 'length recovery fixture' ? replayUsage.slice(0,results.length).reduce((a,b)=>a+b,0) : packet.slice === 'Budget recovery' ? 15 * active.filter(m => m.role === 'assistant').length : 15 * results.length;
  if (packet.slice !== 'RSI document' && !parent && toolResult && body.max_tokens !== (packet.goal ? 2048-512 : ['Budget recovery','Document the workflow'].includes(packet.slice) ? 1024 : ['test A','Verify diagram','Verify the label','Check CSV importer','Partial verification'].includes(packet.slice) ? 1536 : 4096) - priorOutput) throw Error('Missing cumulative output cap');
  if (packet.observations && (body.response_format?.type !== 'json_schema' || body.response_format.json_schema.strict !== true || body.tools ||
      body.messages.some(m => !['system','user'].includes(m.role)) ||
      !packet.observations.every(o => o.source && Object.hasOwn(o, 'excerpt') && !Object.hasOwn(o, 'arguments')) ||
      body.reasoning_effort !== 'none' || body.chat_template_kwargs?.enable_thinking !== false ||
      (!packet.correction && body.max_tokens !== 2048 - (packet.goal === 'length recovery fixture' ? 327 : packet.observations.length * 15) - 512))) throw Error('Invalid planning finalization');
  const unbudgetedRepair = process.env.FIXTURE_REPAIR_COMPARISON === '1' && packet.specialty === 'workflow-repair-acceptance' &&
    !('thinking_budget' in body) && packet.sources.some(s => s.kind === 'artifact' && s.text.includes('n_test -->|"Check evidence"| n_ready'));
  const reviewLength = unbudgetedRepair || body.response_format?.json_schema?.name === 'workflow_review' && (process.env.FIXTURE_REVIEW_LENGTH === '1' || (packet.specialty && process.env.FIXTURE_REVIEW_LENGTH === packet.specialty));
  const truncated = reviewLength || (packet.slice === 'RSI document' && !packet.finding && results.length > 0) || packet.goal === 'length recovery fixture' && packet.observations && !packet.correction;
  if (packet.goal === 'length recovery fixture' && packet.correction && (packet.correction !== 'length' ||
      body.max_tokens !== 512 || packet.observations.length !== 3)) throw Error('Incorrect recovery budget or evidence');
  let answer = coordinatorMistake ? '<|message_model|>bash<|content_invoke_tool_json|>{"command":"ls"}' : truncated ? '' : packet.goal === 'text tool fixture' ? '<|message_model|>read<|content_invoke_tool_json|>{"path":"README.md"}' : packet.goal === 'tool-shaped answer fixture' ? JSON.stringify({tool:'read', arguments:'{'}) : JSON.stringify(result);
  if (packet.slice === 'RSI document') {
    if (!packet.finding && !results.length) tool = ['read',{path:'README.md'}];
    if (packet.finding && !packet.finding.attemptedChange) tool = undefined; // Premature ready without a write.
    else if (packet.finding && !packet.sources && results.length < 2) {
      if (body.max_tokens !== 384 - 15 * results.length) throw Error('Exploration reserve missing');
      tool = ['read',{path:results.length ? 'route.ts':'README.md'}];
    }
    if (packet.finding && packet.sources) {
      if (body.max_tokens !== (correction ? 851 : 866) || body.tools.some(t => !['write','edit'].includes(t.function.name))) throw Error('Wrong write phase');
      if (body.messages.some(m=>m.role === 'tool' || m.role === 'assistant') || !packet.sources.some(s=>s.kind==='mermaid example') || !packet.sources.some(s=>s.path==='route.ts')) throw Error('Missing fresh write evidence');
      const printedReads = '<|message_model|>read<|content_invoke_tool_json|>'+JSON.stringify({name:'read',args:{path:'README.md',start_line:55,end_line:correction?110:115}})+'<|end_message|>';
      if (!correction || packet.finding.evidence.endsWith('Need the slice statuses from db/schema.sql.')) {
        tool = undefined;
        answer = printedReads;
      } else if (packet.finding.evidence.includes('correction exhausted')) {
        tool = ['write',{path:'docs/result.md',content:'Documented'}];
      } else {
        tool = undefined;
        answer = JSON.stringify({status:'blocked',summary:'Need the slice statuses from db/schema.sql.'});
      }
    }
    if (packet.finding && results.length === 3 && (body.tools || body.max_tokens !== 964)) throw Error('Missing handoff phase');
  }
  let batch;
  if (packet.slice === 'Budget recovery') {
    if (results.length === 0) batch = ['README.md','plan.ts','route.ts'].map(path => ['read',{path}]);
    else if (results.length === 3) batch = ['plan.ts','route.ts'].map(path => ['read',{path,offset:60}]);
    else if (results.length === 5) {
      if (!results.some(m => m.content.includes('Earlier excerpt shortened'))) throw Error('Missing read recovery');
      batch = [['write',{path:'docs/recovered.md',content:'Recovered'}]];
    }
    tool = batch?.[0];
  }
  const delta = batch ? {tool_calls:batch.map(([name,args],index) => ({index,id:`call${results.length+index+1}`,type:'function',function:{name,arguments:JSON.stringify(args)}}))} : tool ? { tool_calls: [{ index: 0, id: `call${results.length + 1}`, type: 'function', function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }] } : { content: answer };
  const mode = new Headers(init.headers).get('x-0xy-budget-probe');
  const diagnostic = mode === '1' || mode === 'job' || mode === 'job-stock';
  if (diagnostic && !['workflow-lifecycle','workflow-repair-acceptance'].includes(packet.specialty)) throw Error('Diagnostic escaped the reviewer requests');
  const requestId = crypto.randomUUID();
  const estimateOverrun = packet.specialty === 'workflow-lifecycle' && process.env.FIXTURE_THINKING_OVERRUN === '1';
  const nativeOverrun = process.env.FIXTURE_REPAIR_COMPARISON === '1' && packet.specialty === 'workflow-repair-acceptance' &&
    'thinking_budget' in body && packet.sources.some(s => s.kind === 'artifact' && s.text.includes('n_repair -->|"Limit exceeded"| n_reset'));
  const stockOverrun = mode === 'job-stock' && packet.specialty === 'workflow-lifecycle' &&
    packet.sources.some(s => s.kind === 'artifact' && s.text.includes('n_repair -->|"Limit exceeded"| n_reset'));
  const overBudget = estimateOverrun || nativeOverrun || stockOverrun;
  const reasoningTokens = overBudget ? body.thinking_budget + 1 : reviewLength ? body.max_tokens - 2 : 0;
  const completionTokens = overBudget ? body.thinking_budget + 16 : truncated ? body.max_tokens : (packet.goal === 'length recovery fixture' && tool ? replayUsage[results.length] : 15);
  const base = { id:'fixture-id', object:'chat.completion.chunk', model:body.model, created:0 };
  const chunks = [
    { choices:[{ index:0, delta:{role:'assistant', ...delta}, finish_reason:null }] },
    { choices:[{ index:0, delta:{}, finish_reason:tool ? 'tool_calls' : truncated ? 'length' : 'stop' }], usage:{ prompt_tokens:80, completion_tokens:completionTokens,total_tokens:80+completionTokens, completion_tokens_details:{reasoning_tokens:reasoningTokens} } },
  ];
  if (diagnostic && process.env.FIXTURE_PROBE_MISSING !== '1') {
    chunks.at(-1).splash_budget_probe = {requestId,forwardedThinkingBudget:body.thinking_budget ?? null,
      ...(mode === 'job-stock' && {job:{prefixVariant:'stock',renderedThinking:false,jobThinkingBudget:null,engineThinkingBudget:null}}),
      ...(mode === 'job' && process.env.FIXTURE_JOB_OBSERVATION !== 'missing' && {job:{
        renderedThinking:process.env.FIXTURE_JOB_OBSERVATION === 'retained',
        ...(process.env.FIXTURE_JOB_OBSERVATION === 'retained' && {prefixVariant:'inkling-explicit'}),
        jobThinkingBudget:process.env.FIXTURE_JOB_OBSERVATION === 'retained' ? body.thinking_budget : null,
        engineThinkingBudget:process.env.FIXTURE_JOB_OBSERVATION === 'retained' ? body.thinking_budget : null}}),
      nativeReasoningTokens:estimateOverrun ? body.thinking_budget : reasoningTokens,nativeOutputTokens:completionTokens};
  }
  const stream = `${chunks.map(chunk => `data: ${JSON.stringify({...base,...chunk})}\n\n`).join('')}data: [DONE]\n\n`;
  return new Response(stream, {headers:{'content-type':'text/event-stream',...(diagnostic && {'x-omlx-request-id':requestId})}});
};
// Pi installs its own undici globals during boot. Keep the fixture transport
// installed across that initialization in this test subprocess.
Object.defineProperty(globalThis, 'fetch', { get: () => fixtureFetch, set() {} });
