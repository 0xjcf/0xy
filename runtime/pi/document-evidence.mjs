import { openSync, closeSync, readSync } from 'node:fs';
import { authorizeTool, workspacePath } from './permissions.mjs';
// Only successful, observed read results enter the source packet.
/** @typedef {{path:string,start:number,end:number,text:string,kind:string}} Excerpt */
/** @param {string} path @param {number} start @param {string} text @param {string} kind */
function excerpt(path,start,text,kind) {
  const lines = [];
  let bytes = 0;
  for (const line of text.split('\n')) {
    bytes += Buffer.byteLength(line)+1;
    if (bytes > 3072) break;
    lines.push(line);
  }
  return {path,start,end:start+lines.length-1,text:lines.join('\n'),kind};
}

/** @param {string} path @param {unknown} offset @param {string} text */
export function sourceExcerpts(path,offset,text) {
  const start = typeof offset === 'number' && offset > 0 ? offset : 1;
  const sources = [excerpt(path,start,text,'read')];
  if (/\.md$/i.test(path)) {
    const fence = /^([ \t]*`{3,})mermaid[^\n]*\n[\s\S]*?^\1[ \t]*$/im.exec(text);
    if (fence) sources.unshift(excerpt(path,start+text.slice(0,fence.index).split('\n').length-1,fence[0],'mermaid example'));
  }
  return sources.filter(s => s.text);
}

/** Read one bounded Markdown example from a planner-assigned starting file.
 * The path comes from the saved slice, independent of model-printed read requests.
 * @param {string} cwd @param {string[]} tools @param {unknown} paths */
export function assignedExamples(cwd,tools,paths) {
  if (!Array.isArray(paths)) return [];
  for (const path of paths.slice(0,3)) {
    if (typeof path !== 'string' || !/\.md$/i.test(path)) continue;
    authorizeTool('documenter',tools,'read',{path},cwd);
    const fd = openSync(workspacePath(cwd,path),'r');
    try {
      const buffer = Buffer.alloc(32*1024);
      const bytes = readSync(fd,buffer,0,buffer.length,0);
      const example = sourceExcerpts(path,1,buffer.toString('utf8',0,bytes)).find(s=>s.kind==='mermaid example');
      if (example) return [example];
    } finally { closeSync(fd); }
  }
  return [];
}

/** Printed arguments are diagnostic metadata only.
 * @param {string} text @param {Excerpt[]} sources */
export function readNeeds(text,sources) {
  const needs = [];
  for (const match of text.matchAll(/<\|message_model\|>read<\|content_invoke_tool_json\|>([^<]{1,2000})/g)) {
    try {
      const value = JSON.parse(match[1] ?? '');
      const args = value.args ?? value;
      if (typeof args.path !== 'string') continue;
      const path = args.path.slice(0,240);
      const start = args.start_line ?? args.start ?? args.offset;
      const end = args.end_line ?? args.end ?? (Number.isSafeInteger(start) && Number.isSafeInteger(args.limit) ? start+args.limit-1 : undefined);
      const valid = Number.isSafeInteger(start) && start > 0 && Number.isSafeInteger(end) && end >= start;
      const ranges = sources.filter(s=>s.path===path).map(s=>({start:s.start,end:s.end})).sort((a,b)=>a.start-b.start);
      let coveredThrough = start-1;
      for (const r of ranges) if (r.start <= coveredThrough+1) coveredThrough = Math.max(coveredThrough,r.end);
      needs.push({path,...(Number.isSafeInteger(start) && {start}),...(valid && {end}),suppliedRanges:ranges,
        coverage:valid ? coveredThrough>=end ? 'full' : ranges.some(r=>r.start<=end && r.end>=start) ? 'partial' : 'none' : 'unspecified range'});
      if (needs.length === 4) break;
    } catch { /* Incomplete printed arguments cannot establish a source request. */ }
  }
  return needs;
}

/** @param {Record<string,unknown>} payload @param {Excerpt[]} observed @param {string} correction @param {string[]} errors @param {number} limit */
export function prepareWrite(payload,observed,correction,errors,limit) {
  if (!Array.isArray(payload.messages)) throw Error('Missing documenter assignment');
  const system = payload.messages.filter(m=>m.role==='system'||m.role==='developer');
  const content = payload.messages.find(m=>m.role==='user')?.content;
  const assignment = JSON.parse(typeof content==='string' ? content : content.find(/** @param {{type:string}} p */ p=>p.type==='text').text);
  /** @param {Excerpt} item */
  const priority = item => item.kind === 'acceptance policy' ? 3 : item.kind === 'router outcome' ? 2 : Number(item.kind === 'mermaid example');
  const sources = [...observed].sort((a,b)=>priority(b)-priority(a));
  const packet = {...assignment,sources,...(correction && {correction}),...(errors.length && {toolErrors:errors})};
  const answer = {role:'user',content:JSON.stringify(packet)};
  payload.messages = [...system,answer];
  while (sources.length && Buffer.byteLength(JSON.stringify(payload)) > limit) {
    sources.pop();
    answer.content = JSON.stringify(packet);
  }
  return sources;
}

/** Select evidence from implementation statements; the model interprets their transitions.
 * @param {string} cwd @param {{readFirst?:string[];scope?:string}} assignment @param {string} [role] */
export function workflowSources(cwd,assignment,role='documenter') {
  const paths = new Set(assignment.readFirst ?? []);
  if (assignment.scope?.includes('db/schema.sql')) paths.add('db/schema.sql');
  /** @type {Excerpt[]} */
  const sources = [];
  for (const path of paths) {
    authorizeTool(role,['read'],'read',{path},cwd);
    const fd = openSync(workspacePath(cwd,path),'r');
    try {
      const buffer = Buffer.alloc(64*1024);
      const text = buffer.toString('utf8',0,readSync(fd,buffer,0,buffer.length,0));
      const lines = text.split('\n');
      if (/\.md$/i.test(path)) {
        if (!sources.some(s=>s.kind==='mermaid example')) {
          const example = sourceExcerpts(path,1,text).find(s=>s.kind==='mermaid example');
          if (example) sources.push(example);
        }
        // Take the ownership sentence, with its original citation, from assigned prose.
        let fence = '';
        let count = 0;
        for (const [index,line] of lines.entries()) {
          const delimiter = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
          if (delimiter) {
            if (!fence) fence = delimiter;
            else if (delimiter.startsWith(fence)) fence = '';
            continue;
          }
          if (fence) continue;
          const policy = line.match(/\bFinal acceptance (?:belongs to|remains with|requires|is (?:owned by|decided by))\b[^.!?]{1,200}[.!?]?/i);
          if (policy) {
            sources.push(excerpt(path,index+1,policy[0],'acceptance policy'));
            if (++count === 3) break;
          }
        }
        continue;
      }
      const anchors = /\b(?:createTask|createSlice|updateSliceStatus|updateTaskStatus)\(db,|const (?:revisionLimit|taskStatus) =|verdict\.status === '(?:revise|blocked)'|CREATE TABLE IF NOT EXISTS (?:projects|tasks|slices|runs)\b|CHECK \(status IN/i;
      let end = -1, size = 0;
      for (let i=0;i<lines.length;i++) {
        if (!anchors.test(lines[i] ?? '')) continue;
        const start = Math.max(end+1,i-1);
        if (start>i) continue;
        end = Math.min(lines.length-1,i+2);
        const kind = /const taskStatus =/.test(lines[i] ?? '') ? 'router outcome' : 'implementation';
        const item = excerpt(path,start+1,lines.slice(start,end+1).join('\n'),kind);
        size += Buffer.byteLength(item.text);
        if (size>3500) break;
        sources.push(item);
      }
      if (!sources.some(s=>s.path===path)) sources.push(excerpt(path,1,lines.slice(0,20).join('\n'),'source'));
    } finally {closeSync(fd);}
  }
  return sources;
}
