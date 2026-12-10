import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Value } from "typebox/value";
import { ownedEvidence } from "../runtime/pi/lifecycle-evidence.mjs";
import {
	reviewHandoff,
	reviewResponseFormat,
} from "../runtime/pi/workflow-review.mjs";

test("the foreground Splash observer isolates concurrent requests and preserves unobserved streams", (t) => {
	const run = spawnSync("python3", ["-B", "tests/splash-budget-probe.py"], {
		encoding: "utf8",
	});
	if (run.error?.code === "ENOENT") return t.skip("Python 3 unavailable");
	assert.equal(run.status, 0, run.stderr);
});

test("the lifecycle response schema requires one finding and accepts an explicit missing verdict", () => {
	const lifecycle = reviewResponseFormat([]).json_schema.schema;
	const missing = {
		id: "workflow-lifecycle",
		outcome: "missing",
		missingFact: "Which routing action saves the slice for review?",
	};
	assert.equal(Value.Check(lifecycle, { findings: [] }), false);
	assert.equal(Value.Check(lifecycle, { findings: [missing] }), true);
	assert.equal(Value.Check(lifecycle, { findings: [missing, missing] }), false);

	const generic = reviewResponseFormat().json_schema.schema;
	const findings = ["first", "second"].map((id) => ({
		id,
		outcome: "missing",
		detail: "Missing evidence.",
		sources: [],
		artifactLine: "",
	}));
	assert.ok(Value.Check(generic, { findings }));
});

test("disposable reviewer eval reports cited success and reasoning-only truncation through Pi", {
	skip: spawnSync("pi", ["--version"]).status !== 0 && "Pi CLI unavailable",
}, (t) => {
	const profile = mkdtempSync(join(tmpdir(), "0xy-verdict-fixture-"));
	t.after(() => rmSync(profile, { force: true, recursive: true }));
	writeFileSync(
		join(profile, "models.json"),
		JSON.stringify({
			providers: {
				omlx: {
					api: "openai-completions",
					baseUrl: "http://pi-fixture.invalid/v1",
					apiKey: "fixture",
					models: [
						{
							id: "Inkling-2-Mini-4bit",
							contextWindow: 64000,
							maxTokens: 32768,
						},
					],
				},
			},
		}),
	);
	const untouched = join(profile, "factory.db");
	let saved;
	for (const length of [false, true]) {
		const cap = length ? 1536 : 3072;
		const args = ["--import", "tsx", "runtime/eval.ts", "--reviewer"];
		if (saved) args.push(`--replay=${saved.traceId}`);
		const env = {
			...process.env,
			FACTORY_DB: saved?.database ?? untouched,
			PI_CODING_AGENT_DIR: profile,
			NODE_OPTIONS: `--import=${import.meta.resolve("./pi-http-fixture.mjs")}`,
			FIXTURE_REVIEW_LENGTH: length ? "1" : "0",
		};
		if (length) env.FACTORY_REVIEWER_MAX_TOKENS = String(cap);
		else delete env.FACTORY_REVIEWER_MAX_TOKENS;
		const run = spawnSync(process.execPath, args, {
			encoding: "utf8",
			timeout: 30000,
			env,
		});
		assert.equal(run.status, length ? 1 : 0, run.stderr + run.stdout);
		const report = JSON.parse(run.stdout);
		t.after(() =>
			rmSync(dirname(report.database), { force: true, recursive: true }),
		);
		assert.equal(existsSync(untouched), false);
		assert.equal(existsSync(report.database), true);
		assert.equal(report.phase, "verdict");
		assert.deepEqual(report.tools, []);
		assert.equal(report.outputCap, cap);
		assert.equal(report.requestedCap, cap);
		if (saved) {
			assert.equal(report.packetSha256, saved.packetSha256);
			assert.equal(report.promptSha256, saved.promptSha256);
			assert.deepEqual(report.parserReceipt, saved.parserReceipt);
			assert.notEqual(report.database, saved.database);
		}
		saved = report;
		assert.match(report.parserReceipt.summary, /Parsed 1 Mermaid block/);
		assert.equal(report.stopReason, length ? "length" : "stop");
		assert.equal(report.passed, !length);
		assert.equal(report.inputTokens, 80);
		if (length) {
			assert.equal(report.outputTokens, 1536);
			assert.equal(report.reasoningTokens, 1534);
			assert.equal(report.visibleAnswerChars, 0);
			assert.equal(report.verdict, null);
			assert.equal(report.citationsValid, null);
		} else {
			assert.equal(report.verdict, "ready");
			assert.equal(report.citationsValid, true);
			assert.ok(report.visibleAnswerChars > 0);
			assert.equal(
				report.findings[0].citations[0].toolCallId,
				report.parserReceipt.toolCallId,
			);
			assert.deepEqual(
				report.findings[1].citations.map((c) => c.path),
				["docs/workflow.md", "policy.md"],
			);
		}
	}
	// Drop the receipt only in the disposable replay fixture. The worker must stop
	// before it tries to read a provider profile or requests a model verdict.
	const db = new Database(saved.database);
	try {
		db.prepare(
			"UPDATE trace_spans SET input=json_set(input,'$.receipts',json('[]')) WHERE operation='pi.session'",
		).run();
	} finally {
		db.close();
	}
	const missing = spawnSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"runtime/eval.ts",
			"--reviewer",
			`--replay=${saved.traceId}`,
		],
		{
			encoding: "utf8",
			timeout: 30000,
			env: {
				...process.env,
				FACTORY_DB: saved.database,
				PI_CODING_AGENT_DIR: join(profile, "no-provider"),
			},
		},
	);
	assert.equal(missing.status, 1, missing.stderr);
	const report = JSON.parse(missing.stdout);
	t.after(() =>
		rmSync(dirname(report.database), { force: true, recursive: true }),
	);
	assert.match(report.error, /Missing tester receipt for mermaid-source/);
	assert.equal(report.requestBytes, null);
	assert.equal(report.verdict, null);
	assert.equal(report.parserReceipt, null);
});

test("specialists grade separate boundaries and an incomplete worker blocks the combined slice", {
	skip: spawnSync("pi", ["--version"]).status !== 0 && "Pi CLI unavailable",
}, async (t) => {
	const { openDb, migrate } = await import("../db/index.ts");
	const { reviewSources } = await import("../runtime/pi/workflow-review.mjs");
	const { specialistAssignments } = await import(
		"../runtime/pi/review-specialists.ts"
	);
	const profile = mkdtempSync(join(tmpdir(), "0xy-specialists-"));
	t.after(() => rmSync(profile, { recursive: true, force: true }));
	const model = "Inkling-2-Mini-4bit";
	writeFileSync(
		join(profile, "models.json"),
		JSON.stringify({
			providers: {
				omlx: {
					api: "openai-completions",
					baseUrl: "http://pi-fixture.invalid/v1",
					apiKey: "fixture",
					models: [{ id: model, contextWindow: 64000, maxTokens: 32768 }],
				},
			},
		}),
	);
	const checks = [
		{
			id: "mermaid-source",
			criterion: "Parser passes",
			argv: ["node", ".pi/checks/workflow-diagram.mjs"],
		},
		{
			id: "labeled-stages",
			criterion:
				"The reviewer checks labeled inputs and outputs (circles), tasks (squares), and decisions (diamonds) against the project brief. Trace project, plan, task, slice and run transitions through verification, review, repair and blocked outcomes. Show final acceptance separately from a ready handoff.",
		},
	];
	const names = ["workflow-lifecycle", "workflow-repair-acceptance"];
	for (const id of names) {
		const check = { id, criterion: "The slice-specific criterion." };
		assert.deepEqual(specialistAssignments([check]), [
			{ specialty: id, assignedId: id, check },
		]);
	}
	const sources = reviewSources(process.cwd(), {
		readFirst: ["README.md", "runtime/pi/route.ts"],
	});
	const packet = {
		checks: checks.map(({ id, criterion }) => ({ id, criterion })),
		sources,
		receipts: [
			{
				id: "mermaid-source",
				passed: true,
				exitCode: 0,
				runId: "tester",
				toolCallId: "observed",
				summary: "Parser passed.",
			},
		],
		writerSources: [{ runId: "writer" }],
	};
	const path = join(profile, "source.db");
	const db = openDb(path);
	migrate(db);
	db.prepare(
		"INSERT INTO trace_spans(span_id,trace_id,operation,started_at,status,input) VALUES('baseline','baseline','pi.session',datetime('now'),'completed',?)",
	).run(
		JSON.stringify({
			agent: "reviewer",
			tools: "",
			model,
			provider: "omlx",
			assignedChecks: checks,
			prompt: JSON.stringify(packet),
			sliceId: "slice",
			taskId: "task",
			sliceTitle: "Review diagram",
		}),
	);
	db.close();
	const env = {
		...process.env,
		FACTORY_DB: path,
		PI_CODING_AGENT_DIR: profile,
		FACTORY_REVIEWER_MAX_TOKENS: "3072",
		NODE_OPTIONS: `--import=${import.meta.resolve("./pi-http-fixture.mjs")}`,
	};
	const run = (args, expected, environment) => {
		const result = spawnSync(
			process.execPath,
			["--import", "tsx", "runtime/eval.ts", "--reviewer", ...args],
			{ env: environment, encoding: "utf8", timeout: 60000 },
		);
		assert.equal(result.status, expected, result.stderr + result.stdout);
		return JSON.parse(result.stdout);
	};
	const { control, altered, lifecycle } = run(
		["--replay=baseline", "--repair-pair", "--include-lifecycle"],
		0,
		env,
	);
	for (const report of [control, altered, lifecycle]) {
		t.after(() =>
			rmSync(dirname(report.database), { recursive: true, force: true }),
		);
		assert.deepEqual(
			report.specialists.map((w) => w.specialty),
			names,
		);
		assert.equal(new Set(report.specialists.map((w) => w.instanceId)).size, 2);
		assert.equal(
			new Set(report.specialists.map((w) => w.promptSha256)).size,
			2,
		);
		assert.equal(report.maxOutputTokens, 6144);
		assert.deepEqual(
			report.specialists.map((w) => w.requestedThinkingBudget),
			[2048, null],
		);
		assert.deepEqual(
			report.specialists.map((w) => w.withinThinkingBudget),
			[true, null],
		);
		assert.ok(
			report.specialists.every(
				(w) => w.outputCap === 3072 && w.tools.length === 0 && w.comparable,
			),
		);
		assert.equal(
			report.outputTokens,
			report.specialists.reduce((sum, w) => sum + w.outputTokens, 0),
		);
		assert.equal(
			report.findings[0].citations[0].toolCallId,
			report.parserReceipt.toolCallId,
		);
		assert.deepEqual(
			report.findings[1].judgments.map((j) => j.outcome),
			[
				report === lifecycle ? "defect" : "met",
				report === altered ? "defect" : "met",
			],
		);
	}
	assert.equal(lifecycle.verdict, "revise");
	assert.equal(
		lifecycle.findings[1].judgments[0].artifactLine,
		'n_test -->|"Check evidence"| n_ready',
	);
	assert.equal(altered.verdict, "revise");
	assert.equal(control.verdict, "ready");
	const overrun = run([`--replay=${control.traceId}`], 1, {
		...env,
		FACTORY_DB: control.database,
		FIXTURE_THINKING_OVERRUN: "1",
	});
	t.after(() =>
		rmSync(dirname(overrun.database), { recursive: true, force: true }),
	);
	assert.equal(overrun.verdict, "ready");
	const overrunTrace = new Database(overrun.database, { readonly: true });
	try {
		const grade = overrunTrace
			.prepare("SELECT status,outcome FROM trace_spans WHERE span_id=?")
			.get(overrun.traceId);
		assert.equal(grade.status, "failed");
		assert.deepEqual(JSON.parse(grade.outcome), {
			passed: false,
			error: overrun.error,
		});
	} finally {
		overrunTrace.close();
	}
	assert.equal(overrun.specialists[0].withinThinkingBudget, false);
	assert.match(
		overrun.error,
		/2049 reasoning tokens against a requested budget of 2048/,
	);
	const diagnostic = run(["--replay=baseline", "--diagnose-lifecycle"], 1, {
		...env,
		FIXTURE_THINKING_OVERRUN: "1",
	});
	t.after(() =>
		rmSync(dirname(diagnostic.database), { recursive: true, force: true }),
	);
	assert.equal(diagnostic.variant, "wrong-lifecycle");
	assert.equal(
		diagnostic.diagnosis,
		"only oMLX estimate above requested budget",
	);
	assert.deepEqual(diagnostic.specialists[0].splashProbe, {
		requestId: diagnostic.specialists[0].splashProbe.requestId,
		adapterObserved: true,
		forwardedThinkingBudget: 2048,
		nativeReasoningTokens: 2048,
		nativeOutputTokens: 2064,
		omlxReasoningTokens: 2049,
	});
	assert.equal(diagnostic.verdict, "revise");
	assert.ok(!("splashProbe" in diagnostic.specialists[1]));
	const absent = run(["--replay=baseline", "--diagnose-lifecycle"], 1, {
		...env,
		FIXTURE_PROBE_MISSING: "1",
	});
	t.after(() =>
		rmSync(dirname(absent.database), { recursive: true, force: true }),
	);
	assert.equal(absent.diagnosis, "adapter observation unavailable");
	assert.notEqual(
		absent.specialists[0].splashProbe.requestId,
		diagnostic.specialists[0].splashProbe.requestId,
	);

	const { comparisonId, comparisons } = run(
		["--replay=baseline", "--compare-repair-budget"],
		1,
		{
			...env,
			FIXTURE_REPAIR_COMPARISON: "1",
		},
	);
	assert.deepEqual(
		comparisons.map((pair) => pair.variant),
		["control", "wrong-repair", "wrong-lifecycle"],
	);
	const observedRequests = new Set();
	assert.match(comparisonId, /^[0-9a-f-]{36}$/);
	for (const { variant, sameInputs, current, budgeted } of comparisons) {
		assert.equal(sameInputs, true);
		for (const report of [current, budgeted]) {
			const db = new Database(report.database, { readonly: true });
			try {
				const row = db
					.prepare("SELECT input,outcome FROM trace_spans WHERE span_id=?")
					.get(report.traceId);
				assert.equal(JSON.parse(row.input).comparisonId, comparisonId);
				assert.equal(JSON.parse(row.outcome).passed, report.passed);
			} finally {
				db.close();
			}
			t.after(() =>
				rmSync(dirname(report.database), { recursive: true, force: true }),
			);
			const repairBudget = report === budgeted ? 2048 : null;
			assert.deepEqual(
				report.specialists.map((w) => w.requestedThinkingBudget),
				[2048, repairBudget],
			);
			for (const w of report.specialists) {
				const observation = w.splashProbe;
				assert.equal(w.outputCap, 3072);
				assert.equal(observation.adapterObserved, true);
				assert.equal(
					observation.forwardedThinkingBudget,
					w.requestedThinkingBudget,
				);
				assert.equal(observation.nativeOutputTokens, w.outputTokens);
				assert.equal(observation.nativeReasoningTokens, w.reasoningTokens);
				assert.equal(observation.omlxReasoningTokens, w.reasoningTokens);
				observedRequests.add(observation.requestId);
			}
			assert.equal(
				report.specialists[1].diagnosis,
				!repairBudget
					? "usage observed without a requested budget"
					: variant === "wrong-repair"
						? "native reasoning above requested budget"
						: "both counts within requested budget",
			);
		}
		assert.equal(budgeted.passed, variant !== "wrong-repair");
		assert.equal(budgeted.verdict, variant === "control" ? "ready" : "revise");
		assert.equal(current.passed, variant !== "wrong-lifecycle");
		if (!current.passed) {
			assert.equal(current.specialists[1].stopReason, "length");
			assert.equal(current.specialists[1].visibleAnswerChars, 0);
			assert.equal(current.verdict, "blocked");
		}
	}
	assert.equal(observedRequests.size, 12);
	for (const [observation, qualified] of [
		["retained", true],
		["dropped", false],
	]) {
		const report = run(
			["--replay=baseline", "--compare-lifecycle-prefix"],
			qualified ? 0 : 1,
			{ ...env, FIXTURE_JOB_OBSERVATION: observation },
		);
		assert.equal(report.qualified, qualified);
		assert.equal(report.comparisons.length, 3);
		for (const pair of report.comparisons) {
			assert.equal(pair.sameInputs && pair.stockMeasured, true);
			assert.equal(pair.stock.treatmentVerified, true);
			assert.equal(pair.stock.passed, pair.variant !== "wrong-repair");
			assert.equal(pair.candidate.treatmentVerified, qualified);
			assert.equal(pair.qualified, qualified);
			for (const arm of [pair.stock, pair.candidate]) {
				t.after(() =>
					rmSync(dirname(arm.database), { recursive: true, force: true }),
				);
				assert.equal(arm.specialists[1].splashProbe.job.prefixVariant, "stock");
				assert.equal(arm.specialists[1].requestedThinkingBudget, null);
				assert.equal(
					arm.verdict,
					pair.variant === "control" ? "ready" : "revise",
				);
			}
		}
	}
	for (const [observation, expected] of [
		["dropped", "generation job has no thinking budget"],
		["retained", "requested budget present on engine request"],
		["missing", "generation job observation unavailable"],
	]) {
		const isolated = run(
			["--replay=baseline", "--diagnose-splash-job"],
			observation === "retained" ? 0 : 1,
			{
				...env,
				FIXTURE_JOB_OBSERVATION: observation,
			},
		);
		t.after(() =>
			rmSync(dirname(isolated.database), { recursive: true, force: true }),
		);
		assert.equal(isolated.variant, "wrong-repair");
		assert.equal(isolated.specialists.length, 1);
		const [worker] = isolated.specialists;
		assert.equal(worker.specialty, "workflow-lifecycle");
		assert.equal(worker.packetSha256, altered.specialists[0].packetSha256);
		assert.equal(worker.promptSha256, altered.specialists[0].promptSha256);
		assert.equal(worker.requestedThinkingBudget, 2048);
		assert.equal(worker.splashProbe.forwardedThinkingBudget, 2048);
		assert.equal(
			worker.splashProbe.job?.prefixVariant,
			observation === "retained" ? "inkling-explicit" : undefined,
		);
		assert.equal(isolated.verdict, "ready");
		assert.equal(isolated.jobDiagnosis, expected);
	}

	const incomplete = run([`--replay=${control.traceId}`], 1, {
		...env,
		FACTORY_DB: control.database,
		FIXTURE_REVIEW_LENGTH: names[0],
	});
	t.after(() =>
		rmSync(dirname(incomplete.database), { recursive: true, force: true }),
	);
	assert.equal(incomplete.verdict, "blocked");
	assert.equal(incomplete.specialists[0].stopReason, "length");
	assert.equal(incomplete.specialists[1].verdict, "ready");
	assert.deepEqual(
		incomplete.findings[1].judgments.map((j) => j.outcome),
		["missing", "met"],
	);
});

test("specialists can cite only an owned Mermaid statement and its supporting reference", () => {
	const testerEdge = 'n_test -->|"Check evidence"| n_ready';
	const repairEdge = 'n_repair -->|"Limit exceeded"| n_reset';
	const ready = 'n_verdict -->|"Ready"| n_save';
	const revise =
		'n_verdict -->|"Tester or reviewer requests revision"| n_repair';
	const accept = 'n_ready -->|"Human handoff"| n_accept';
	const text = [
		testerEdge,
		"```mermaid",
		"flowchart TD",
		testerEdge,
		repairEdge,
		ready,
		revise,
		accept,
		"```",
	].join("\n");
	const source = (ref, path, kind, text) => ({
		ref,
		path,
		kind,
		text,
		start: 1,
		end: text.split("\n").length,
	});
	const sources = [
		source("S1", "docs/workflow.md", "artifact", text),
		source(
			"S2",
			"runtime/pi/route.ts",
			"implementation",
			"traceEvent('handoff', {decision: verdict.status})",
		),
		source(
			"S3",
			"runtime/pi/route-policy.ts",
			"implementation",
			"export const revisionLimit = 2;",
		),
		source(
			"S4",
			"README.md",
			"acceptance policy",
			"Final acceptance remains with the user.",
		),
	];
	const lifecycle = ownedEvidence(sources, "workflow-lifecycle");
	const repair = ownedEvidence(sources, "workflow-repair-acceptance");
	const lines = (groups) =>
		groups.flatMap((g) => g.statements.map((s) => s.line)).sort();
	assert.deepEqual(lines(lifecycle), [4, 6]);
	assert.deepEqual(lines(repair), [5, 7, 8]);
	const check = {
		id: "assigned",
		criterion: "Compare the assigned statements.",
	};
	const review = (row, groups) =>
		reviewHandoff(
			JSON.stringify({ findings: [{ id: check.id, ...row }] }),
			[check],
			[],
			sources,
			[{ runId: "writer" }],
			groups,
		);
	const allows = (row, groups) =>
		Value.Check(reviewResponseFormat(groups).json_schema.schema, {
			findings: [{ id: check.id, ...row }],
		});
	const bypass = {
		outcome: "defect",
		statementLine: 4,
		implementationRef: "S2",
		detail:
			"Tester evidence jumps to task readiness before the router saves the handoff.",
	};
	assert.ok(allows(bypass, lifecycle));
	assert.equal(review(bypass, lifecycle).findings[0].artifactLine, testerEdge);
	assert.equal(review(bypass, lifecycle).status, "revise");
	// A real downstream consequence reported in the last replay still belongs to lifecycle.
	const duplicate = {
		...bypass,
		implementationRef: "S3",
		detail: "Tester evidence bypasses the repair decision.",
	};
	assert.equal(allows(duplicate, repair), false);
	assert.throws(() => review(duplicate, repair), /owned diagram statement/);
	const exhausted = {
		...bypass,
		statementLine: 5,
		implementationRef: "S3",
		detail: "Exhausted repair returns the writer to work.",
	};
	assert.ok(allows(exhausted, repair));
	assert.equal(review(exhausted, repair).findings[0].artifactLine, repairEdge);
	assert.equal(allows(exhausted, lifecycle), false);
	assert.throws(() => review(exhausted, lifecycle), /owned diagram statement/);
	for (const fields of [
		{ implementationRef: "S1" },
		{ implementationRef: "S4" },
		{ statementLine: 1 },
	]) {
		assert.equal(allows({ ...exhausted, ...fields }, repair), false);
		assert.throws(() => review({ ...exhausted, ...fields }, repair));
	}
	const missing = {
		outcome: "missing",
		missingFact: "Who accepts the diagram after the ready handoff?",
	};
	assert.ok(allows(missing, repair));
	assert.equal(review(missing, repair).status, "blocked");
	for (const row of [
		{
			outcome: "missing",
			detail: "placeholder",
			transition: "readiness",
			artifactLine: "",
			implementationRef: "",
		},
		{ outcome: "missing", missingFact: "placeholder" },
		{ ...missing, statementLine: 4 },
	]) {
		assert.equal(allows(row, lifecycle), false);
		assert.throws(() => review(row, lifecycle), /specific absent fact/);
	}
	const partial = ownedEvidence(
		[{ ...sources[0], kind: "partial artifact" }, ...sources.slice(1)],
		"workflow-lifecycle",
	);
	assert.equal(allows(bypass, partial), false);
	assert.equal(allows(missing, partial), true);
});
