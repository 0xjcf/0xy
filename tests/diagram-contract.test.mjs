import test from "node:test";
import assert from "node:assert/strict";
import {
	mkdtempSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
	renderDiagram,
	writeDiagram,
} from "../runtime/pi/workflow-diagram.mjs";
import { prepareWrite, readNeeds, workflowSources } from "../runtime/pi/document-evidence.mjs";

test("retain the cited owner and router outcome when the diagram request is shortened", () => {
	const assignment = { readFirst: ["README.md", "runtime/pi/route.ts"], scope: "db/schema.sql" };
	const observed = workflowSources(process.cwd(), assignment);
	const payload = { messages: [{ role: "user", content: JSON.stringify(assignment) }] };
	const admitted = prepareWrite(payload, observed, "", [], 1800);
	assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 1800);
	assert.ok(admitted.length < observed.length);
	assert.deepEqual(JSON.parse(payload.messages.at(-1).content).sources, admitted);
	const owner = admitted.find(s => s.kind === "acceptance policy" && s.text.includes("with the user"));
	assert.ok(readFileSync(owner.path, "utf8").split("\n")[owner.start - 1].includes(owner.text));
	assert.match(admitted.find(s => s.kind === "router outcome").text, /pending \? 'in_progress' : 'review'/);
});

test("live and captured lifecycle reviews select identical cited evidence", async () => {
	const { reviewSources } = await import("../runtime/pi/workflow-review.mjs");
	const assignment = {readFirst:["README.md","runtime/pi/route.ts","db/schema.sql"]};
	const checks = [{id:"stages",criterion:"Trace lifecycle transitions, repair and final acceptance."}];
	const full = reviewSources(process.cwd(), assignment);
	const live = reviewSources(process.cwd(), assignment, checks);
	// Legacy traces contain the full packet, already numbered and ordered for the old prompt.
	const replay = reviewSources("/unavailable-workspace", assignment, checks, [...full].reverse());
	assert.deepEqual(replay, live);
	assert.deepEqual(reviewSources("/unavailable-workspace", assignment, checks, replay), live);
	assert.ok(live.length < full.length);
	assert.deepEqual(live.map(s => s.ref), live.map((_, i) => `S${i + 1}`));
	assert.equal(live[0].text, readFileSync("docs/workflow.md", "utf8"));
	const evidence = live.map(s => s.text).join("\n");
	for (const anchor of ["createTask(db", "createSlice(db", "createRun(db", "traceEvent('handoff'",
		"state.accepted.push(handoff)", "count > revisionLimit", "revisionLimit =", "updateTaskStatus(db, taskId, 'blocked')",
		"const taskStatus =", "Final acceptance remains with the user", "CHECK (status IN"]) assert.ok(evidence.includes(anchor),anchor);
	assert.doesNotMatch(evidence, /Previous Pi route interrupted|CREATE TABLE IF NOT EXISTS/);
	for (const s of live.filter(s => s.kind !== "artifact")) {
		const lines = readFileSync(s.path,"utf8").split("\n");
		assert.ok(lines.slice(s.start-1,s.end).join("\n").includes(s.text));
	}
});

test("normalize the four printed reads from the v3 session", () => {
	const sources = [
		{ path: "README.md", start: 1, end: 35 },
		{ path: "README.md", start: 62, end: 81 },
		{ path: "runtime/pi/route.ts", start: 1, end: 52 },
		{ path: "runtime/pi/plan.ts", start: 1, end: 52 },
	];
	for (const [path, start, end, coverage] of [
		["README.md", 50, 115, "partial"],
		["runtime/pi/route.ts", 50, 220, "partial"],
		["README.md", 55, 115, "partial"],
		["runtime/pi/plan.ts", 1, 52, "full"],
	]) {
		const [need] = readNeeds(
			`<|message_model|>read<|content_invoke_tool_json|>${JSON.stringify({ name: "read", args: { path, start, end } })}<|end_message|>`,
			sources,
		);
		assert.deepEqual(
			[need.path, need.start, need.end, need.coverage],
			[path, start, end, coverage],
		);
	}
});

test("render a parser-valid diagram and enforce the documenter write boundary", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "0xy-graph-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const graph = {
		nodes: [
			{ id: "goal", kind: "input", label: "Project goal" },
			{ id: "plan", kind: "task", label: "Plan" },
			{ id: "ready", kind: "decision", label: "Ready?" },
			{ id: "done", kind: "output", label: "Done" },
		],
		edges: [
			{ from: "goal", to: "plan", label: "" },
			{ from: "plan", to: "ready", label: "" },
			{ from: "ready", to: "done", label: "Accepted" },
		],
	};
	const draft = renderDiagram(JSON.stringify(graph));
	writeDiagram(cwd, draft.markdown, ["write"]);
	const check = spawnSync(
		process.execPath,
		[
			"--experimental-permission",
			`--allow-fs-read=${process.cwd()}`,
			`--allow-fs-read=${realpathSync(cwd)}`,
			resolve(".pi/checks/workflow-diagram.mjs"),
		],
		{ cwd, env: {}, encoding: "utf8" },
	);
	assert.equal(check.status, 0, check.stderr);
	for (const bad of [
		"<|message_model|>read",
		JSON.stringify({ ...graph, path: "README.md" }),
		JSON.stringify({ ...graph, nodes: [...graph.nodes, graph.nodes[0]] }),
		JSON.stringify({
			...graph,
			edges: [{ from: "missing", to: "plan", label: "" }],
		}),
	])
		assert.throws(() => renderDiagram(bad), /Invalid diagram draft/);
	assert.match(
		renderDiagram(
			JSON.stringify({ blocked: { source: "route.ts", fact: "Repair limit" } }),
		).blocked,
		/Repair limit/,
	);
	rmSync(join(cwd, "docs"), { recursive: true });
	mkdirSync(join(cwd, "other"));
	writeFileSync(join(cwd, "other/workflow.md"), "original");
	symlinkSync(join(cwd, "other"), join(cwd, "docs"));
	assert.throws(() => writeDiagram(cwd, draft.markdown, ["write"]));
	assert.equal(
		readFileSync(join(cwd, "other/workflow.md"), "utf8"),
		"original",
	);
});

test('workflow review requires a receipt and independent cited judgment, and routes missing evidence or defects', async () => {
  const { executableFindings, reviewHandoff, reviewSources } = await import('../runtime/pi/workflow-review.mjs');
  const sources = reviewSources(process.cwd(),{readFirst:['README.md','runtime/pi/route.ts','db/schema.sql']});
  const artifact = sources.find(s => s.kind === 'artifact').ref;
  const router = sources.find(s => s.kind === 'router outcome').ref;
  const checks = [{id:'syntax',argv:['node','.pi/checks/workflow-diagram.mjs']},{id:'stages'}];
  const receipt = {id:'syntax',passed:true,exitCode:0,toolCallId:'parser-call',runId:'tester-run'};
  const stages = {artifactLine:'',id:'stages',outcome:'met',detail:'Task readiness is separate from user acceptance.',sources:[artifact,router]};
  const judge = (row, receipts=[receipt], writers=[{runId:'writer'}]) =>
    reviewHandoff(JSON.stringify({findings:[row]}), checks, executableFindings(checks,receipts), sources, writers);
  assert.equal(judge(stages).status,'ready');
  assert.throws(() => judge({...stages,sources:[artifact]}),/cited reference/);
  assert.throws(() => judge({...stages,sources:['syntax']}),/Unknown review citation/);
  assert.deepEqual(judge(stages).findings[0].citations,[{runId:'tester-run',toolCallId:'parser-call'}]);
  assert.throws(() => judge(stages,[]),/Missing tester receipt/);
  assert.throws(() => judge(stages,[{...receipt,id:'other'}]),/Missing tester receipt/);
  for (const change of [{passed:false},{exitCode:1},{toolCallId:''},{runId:''}])
    assert.throws(() => judge(stages,[receipt,{...receipt,...change}]),/Invalid or failed tester receipt/);
  assert.throws(() => judge({...stages,id:'syntax'}),/finding for stages/);
  const defect = {...stages,outcome:'defect',artifactLine:'n_run --> n_role',detail:'Add the missing repair edge.'};
  assert.throws(() => judge({...defect,artifactLine:'invented edge'}),/exact line/);
  assert.throws(() => judge({...defect,sources:[artifact]}),/cited reference/);
  assert.equal(judge(defect).writerRunId,'writer');
  assert.equal(judge(defect).status,'revise');
  assert.equal(judge(defect,[receipt],[]).status,'blocked');
  assert.equal(judge({...stages,outcome:'missing',detail:'Missing repair rule.',sources:[]}).status,'blocked');
});
