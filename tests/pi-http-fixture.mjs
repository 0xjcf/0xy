// The real Pi CLI and built-in tools run. Only the oMLX streaming transport is simulated.
const fixtureFetch = async (url, init) => {
  if (!String(url.url ?? url).startsWith('http://pi-fixture.invalid/')) throw Error('Unexpected fixture endpoint');
  const body = JSON.parse(init.body);
  const user = body.messages.find(m => m.role === 'user').content;
  const packet = JSON.parse(typeof user === 'string' ? user : user.find(p => p.type === 'text').text);
  const toolResult = body.messages.find(m => m.role === 'tool');
  const results = body.messages.filter(m => m.role === 'tool');
  const tools = {
    'Repair CSV importer': ['write', {path: 'import.mjs', content: 'export function duplicateRow(rows) { const i = rows.findIndex((sku, i) => rows.indexOf(sku) < i); return i < 0 ? null : i + 1; }'}],
    'Partial verification': ['run_check', {id:'first'}],
    'Check CSV importer': ['run_check', {id:'duplicate-sku-row'}],
    'build A': ['read', { path:'marker.txt' }],
    'test A': ['bash', { command:'cat marker.txt' }],
    'Update the label': ['write', { path:'label.txt', content:'published\n' }],
    'Verify the label': ['bash', { command:'cat label.txt' }],
  };
  if (packet.slice === 'build A' && toolResult && !JSON.stringify(toolResult.content).includes('Narrow the path')) {
    throw Error('Oversized read reached the model without a narrowing hint');
  }
  const parent = Boolean(packet.delegateArgs);
  if (parent && process.env.FACTORY_PI_MODE !== 'general') {
    const allowed = ['plan_project','delegate_slice','run_task','task_status','inspect_trace'].sort();
    if (JSON.stringify(body.tools.map(t => t.function.name).sort()) !== JSON.stringify(allowed)) throw Error('Unexpected factory parent tools');
  }
  if (parent && process.env.FACTORY_PI_MODE === 'general' && !body.tools.some(t => t.function.name === 'read')) throw Error('General mode needs read');
  const parentTool = packet.toolName ?? 'delegate_slice';
  if (parent && !body.tools?.some(t => t.function.name === parentTool)) throw Error('Pi did not discover delegate_slice');
  if (!parent && body.tools?.some(t => t.function.name === 'delegate_slice')) throw Error('Worker inherited delegation');
  let tool = !toolResult && (parent ? [parentTool, packet.delegateArgs] : tools[packet.slice]);
  if (packet.slice === 'Check CSV importer' && !packet.changedFiles?.some(f => f.path === 'import.mjs' && f.runId && f.toolCallId)) {
    throw Error('Tester missing observed builder edit');
  }
  if (packet.slice === 'Check CSV importer' && results.length === 1 && JSON.stringify(toolResult.content).includes('exit 1')) {
    tool = ['bash', {command:'pwd'}];
  }
  if (packet.goal === 'bounded exploration fixture' && body.tools?.length) {
    tool = ['ls', {path:'.'}];
  }
  if (packet.goal === 'backlog lookup fixture') {
    if ('brief' in packet.existingTasks[0] || packet.existingTasks.length > 10) throw Error('Unbounded backlog packet');
    if (!toolResult) tool = ['read',{path:`${packet.inputDirectory}/${packet.existingTasks[0].file}`}];
    else if (!JSON.stringify(toolResult.content).includes('Import accepts duplicates.')) throw Error('Planner could not retrieve full brief');
  }
  let result = { status: 'ready', summary: packet.slice };
  if (packet.slice === 'build A') result.summary = packet.feedback ? 'fixed marker A' : 'first marker A';
  if (packet.slice === 'test A' && (packet.upstream[0].summary === 'first marker A' || packet.assignment === 'always revise')) {
    result = { status: 'revise', summary: 'A needs repair', builderRunId: packet.upstream[0].runId };
  }
  if (packet.goal) {
    const task = {title:'Import inventory', brief:{outcome:'Report duplicate SKUs.',currentState:'Import accepts duplicates.',scope:'CSV import.',constraints:'Preserve successful imports.'}, acceptance:[{id:'duplicate-sku-row',criterion:'Duplicate SKUs produce a validation error.',argv:['node','verify.mjs']}],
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
      task.slices[0].title = 'Repair CSV importer';
      task.slices[0].readFirst = ['import.mjs'];
      task.slices[1].title = 'Check CSV importer';
      task.slices[1].role = 'tester';
    }
    result = {tasks: [task]};
    if (packet.goal === 'partial evidence fixture') {
      task.acceptance = ['first', 'second'].map(id => ({id, criterion: id, argv:['node','--version']}));
      task.slices = [{key:'verify', role:'tester', title:'Partial verification', assignment:'Verify both IDs.', checkIds:['first','second']}];
    }
    if (packet.goal === 'unassigned fixture') task.slices[0].checkIds = ['missing'];
    if (packet.goal === 'missing file fixture') task.slices[0].readFirst = ['missing-input.txt'];
    if (packet.goal === 'invalid fixture') result.tasks.push({...task,slices:[{...task.slices[1],dependsOn:['absent']}]});
    if (packet.goal === 'ambiguous fixture') result = { question:'Which field identifies an inventory item?' };
  }
  if (parent && toolResult) result = { workerResult: toolResult.content };
  if (body.model !== 'Inkling-2-Mini-4bit' || (!parent && !Number.isInteger(body.max_tokens))) throw Error('Unexpected request limits or model');
  if (!parent && toolResult && body.max_tokens !== (packet.goal ? 2048 : ['test A','Verify the label','Check CSV importer','Partial verification'].includes(packet.slice) ? 1536 : 4096) - 15 * results.length) throw Error('Missing cumulative output cap');
  const delta = tool ? { tool_calls: [{ index: 0, id: `call${results.length + 1}`, type: 'function', function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }] } : { content: JSON.stringify(result) };
  const base = { id:'fixture-id', object:'chat.completion.chunk', model:body.model, created:0 };
  const chunks = [
    { choices:[{ index:0, delta:{role:'assistant', ...delta}, finish_reason:null }] },
    { choices:[{ index:0, delta:{}, finish_reason:tool ? 'tool_calls' : 'stop' }], usage:{ prompt_tokens:80, completion_tokens:15,total_tokens:95 } },
  ];
  const stream = `${chunks.map(chunk => `data: ${JSON.stringify({...base,...chunk})}\n\n`).join('')}data: [DONE]\n\n`;
  return new Response(stream, {headers:{'content-type':'text/event-stream'}});
};
// Pi installs its own undici globals during boot. Keep the fixture transport
// installed across that initialization in this test subprocess.
Object.defineProperty(globalThis, 'fetch', { get: () => fixtureFetch, set() {} });
