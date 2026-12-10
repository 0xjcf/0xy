import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDb } from "../../db/index.js";
import Database from "better-sqlite3";
import { loadSliceInputs, type AcceptanceCheck } from "./inputs.js";
import { reviewsWorkflow, type reviewSources } from "./workflow-review.mjs";
import { budgetFor } from "../budgets.js";
import { ROOT, loadConfig, LOCAL_MODEL } from "../config.js";
import { currentTraceId, span, traceEvent } from "../tracing.js";
import { reviewThinkingBudget } from "./limits.mjs";
import {
	diagnoseUsage,
	matchesPrefixJob,
	observesSpecialist,
	specialties,
	type ReviewDiagnostic,
} from "./review-specialists.js";
import { runPiSession } from "./session.js";

const baseline = "831575c2-a9ad-4207-863f-9f9175f0d764";
const parser = {
	id: "mermaid-source",
	criterion: "The diagram passes the Mermaid parser.",
	argv: ["node", ".pi/checks/workflow-diagram.mjs"],
};
const judgment = {
	id: "labeled-stages",
	criterion:
		"The diagram requires the user to accept the work before it becomes accepted.",
};
const diagram = [
	"# Workflow",
	"",
	"```mermaid",
	"flowchart LR",
	'  ready(("Ready for review")) --> user{"Does the user accept?"}',
	'  user -->|Yes| accepted(("Accepted"))',
	"  user -->|No| ready",
	"```",
	"",
].join("\n");

// The owner runs the repository's real verifier against the isolated artifact.
// Only its observed receipt and the two source files enter the reviewer's context.
function checkDiagram(workspace: string) {
	const runId = randomUUID();
	const result = spawnSync(
		process.execPath,
		[
			"--experimental-permission",
			`--allow-fs-read=${ROOT}`,
			`--allow-fs-read=${workspace}`,
			join(ROOT, ".pi/checks/workflow-diagram.mjs"),
		],
		{ cwd: workspace, env: {}, encoding: "utf8", timeout: 30_000 },
	);
	const receipt = {
		id: parser.id,
		runId,
		toolCallId: randomUUID(),
		exitCode: result.status,
		passed: result.status === 0,
		summary: (
			result.stdout ||
			result.stderr ||
			result.error?.message ||
			"Verifier did not complete"
		)
			.trim()
			.slice(-600),
	};
	traceEvent("check.result", receipt);
	if (!receipt.passed)
		throw new Error(`Mermaid verification failed: ${receipt.summary}`);
	return receipt;
}

function minimalReviewer(workspace: string) {
	mkdirSync(join(workspace, "docs"), { recursive: true });
	writeFileSync(join(workspace, "docs/workflow.md"), diagram);
	writeFileSync(
		join(workspace, "policy.md"),
		"Final acceptance belongs to the user.\n",
	);
	const receipt = checkDiagram(workspace);
	const assignment = {
		task: "Review the acceptance diagram",
		slice: "Review the diagram",
		assignment:
			"Does the diagram require user acceptance? Cite the diagram and policy.",
		readFirst: ["policy.md"],
		checks: [{ id: parser.id, criterion: parser.criterion }, judgment],
		receipts: [receipt],
		writerSources: [],
	};
	return {
		prompt: JSON.stringify(assignment),
		checks: [parser, judgment],
		sources: undefined,
		scope: {
			taskId: "eval-task",
			sliceId: "eval-reviewer",
			sliceTitle: assignment.slice,
		},
	};
}

function savedReviewer(
	traceId: string,
	workspace: string,
	variant?: RepairCase,
) {
	const sourceDb = new Database(loadConfig().dbPath, {
		readonly: true,
		fileMustExist: true,
	});
	try {
		const rows = sourceDb
			.prepare(`SELECT input FROM trace_spans WHERE trace_id=? AND operation IN ('pi.session','review.assignment')
      AND json_extract(input,'$.agent')='reviewer' AND json_extract(input,'$.specialty') IS NULL`)
			.all(traceId) as { input: string }[];
		const [row, other] = rows;
		if (!row || other)
			throw new Error(
				"Replay requires one saved workflow reviewer session in the source trace.",
			);
		const session = JSON.parse(row.input);
		const packet = JSON.parse(session.prompt);
		const checks: AcceptanceCheck[] =
			session.assignedChecks ??
			loadSliceInputs(sourceDb, session.taskId, session.sliceId)?.checks ??
			[];
		if (
			session.model !== LOCAL_MODEL ||
			session.provider !== "omlx" ||
			session.tools !== "" ||
			!Array.isArray(packet.sources) ||
			!reviewsWorkflow("reviewer", checks) ||
			JSON.stringify(
				checks
					.filter((check) => !session.receipts || !check.argv)
					.map(({ id, criterion }) => ({ id, criterion })),
			) !== JSON.stringify(packet.checks)
		) {
			throw new Error(
				"Saved model, tools, prompt, evidence or check assignments do not match this workflow reviewer.",
			);
		}
		const input = {
			prompt: JSON.stringify({
				...packet,
				receipts: session.receipts ?? packet.receipts,
				writerSources: session.writerSources ?? packet.writerSources,
			}),
			checks,
			sources: packet.sources as ReturnType<typeof reviewSources>,
			scope: {
				taskId: String(session.taskId),
				sliceId: String(session.sliceId),
				sliceTitle: String(session.sliceTitle),
			},
		};
		if (variant) prepareRepairCase(input, workspace, variant);
		return input;
	} finally {
		sourceDb.close();
	}
}

const correctEdge = 'n_repair -->|"Limit exceeded"| n_blocked';
const wrongEdge = 'n_repair -->|"Limit exceeded"| n_reset';
const testerHandoff = 'n_test -->|"Check evidence"| n_verdict';
const bypassHandoff = 'n_test -->|"Check evidence"| n_ready';
type RepairCase = "control" | "wrong-repair" | "wrong-lifecycle";

function prepareRepairCase(
	input: ReturnType<typeof savedReviewer>,
	workspace: string,
	variant: RepairCase,
) {
	const artifact = input.sources.find((source) => source.kind === "artifact");
	if (
		!artifact?.text.includes(correctEdge) ||
		artifact.text.includes(wrongEdge) ||
		!input.checks.some(
			(check) =>
				check.id === parser.id &&
				JSON.stringify(check.argv) === JSON.stringify(parser.argv),
		) ||
		!input.checks.some((check) => check.id === judgment.id && !check.argv)
	)
		throw Error(
			"Repair comparison requires the saved workflow diagram and its assigned parser and lifecycle checks.",
		);
	if (variant === "control") return;
	const [before, after] =
		variant === "wrong-repair"
			? [correctEdge, wrongEdge]
			: [testerHandoff, bypassHandoff];
	if (artifact.text.split(before).length !== 2 || artifact.text.includes(after))
		throw Error(`Expected one unmodified transition for ${variant}.`);
	artifact.text = artifact.text.replace(before, after);
	mkdirSync(join(workspace, "docs"), { recursive: true });
	writeFileSync(join(workspace, "docs/workflow.md"), artifact.text);
	const packet = JSON.parse(input.prompt);
	packet.receipts = [
		...packet.receipts.filter((r: { id: string }) => r.id !== parser.id),
		checkDiagram(workspace),
	];
	input.prompt = JSON.stringify({ ...packet, sources: input.sources });
}

export async function evalReviewer(
	replayTraceId?: string,
	variant?: RepairCase,
	diagnostic?: ReviewDiagnostic,
	comparisonId?: string,
) {
	const requestedCap = budgetFor("reviewer").maxTokens;
	const directory = realpathSync(
		mkdtempSync(join(tmpdir(), "0xy-reviewer-eval-")),
	);
	const workspace = join(directory, "workspace");
	const database = join(directory, "trace.db");
	const db = openDb(database);
	let traceId = "";
	let error: string | undefined;
	try {
		migrate(db);
		try {
			await span(
				"eval.case",
				{
					caseId:
						replayTraceId === undefined
							? "minimal-workflow-review"
							: "replay-workflow-review",
					baseline: replayTraceId ?? baseline,
					variant,
					diagnostic,
					comparisonId,
					requestedCap,
				},
				async () => {
					traceId = currentTraceId();
					mkdirSync(workspace);
					const input =
						replayTraceId === undefined
							? minimalReviewer(workspace)
							: savedReviewer(replayTraceId, workspace, variant);
					const result = await runPiSession(
						"reviewer",
						{ ...input.scope, instanceId: randomUUID() },
						input.prompt,
						workspace,
						undefined,
						input.checks,
						undefined,
						input.sources,
						diagnostic,
					);
					const handoff = JSON.parse(result.text);
					if (diagnostic === "splash-job") {
						const [finding] = handoff.findings;
						if (
							handoff.status !== "ready" ||
							finding?.id !== "workflow-lifecycle" ||
							finding.outcome !== "met" ||
							!finding.artifactLine ||
							!finding.implementationRef
						)
							throw Error(
								"Expected a cited lifecycle pass on the repair-only mutation",
							);
					} else if (variant) {
						const parts =
							handoff.findings.find((f: { id: string }) => f.id === judgment.id)
								?.judgments ?? [];
						const [stages, repair] = parts;
						if (
							parts.length !== 2 ||
							stages.specialty !== "workflow-lifecycle" ||
							repair.specialty !== "workflow-repair-acceptance" ||
							stages.instanceId === repair.instanceId ||
							stages.outcome !==
								(variant === "wrong-lifecycle" ? "defect" : "met") ||
							!stages.transition ||
							!stages.artifactLine ||
							!stages.implementationRef
						)
							throw Error(
								`Expected two independent judgments and a cited lifecycle judgment: ${handoff.summary}`,
							);
						if (
							variant === "wrong-lifecycle" &&
							(handoff.status !== "revise" ||
								repair.outcome !== "met" ||
								stages.transition !== "handoff" ||
								stages.artifactLine !== bypassHandoff)
						)
							throw Error(
								`Expected only lifecycle to flag the bypassed handoff: ${handoff.summary}`,
							);
						if (
							variant === "wrong-repair" &&
							(handoff.status !== "revise" ||
								repair.outcome !== "defect" ||
								repair.artifactLine !== wrongEdge ||
								!repair.citations.some(
									(c: { path?: string }) =>
										c.path === "runtime/pi/route.ts" ||
										c.path === "runtime/pi/route-policy.ts",
								))
						)
							throw Error(
								`Expected the repair specialist to cite the altered transition: ${handoff.summary}`,
							);
					}
					if (
						(replayTraceId === undefined || variant === "control") &&
						handoff.status !== "ready"
					)
						throw new Error(`Expected both criteria met: ${handoff.summary}`);
				},
				undefined,
				db,
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
		// Retain diagnostics even when Pi stops before emitting parseable JSON.
		function event(operation: string) {
			const row = db
				.prepare(
					"SELECT input FROM trace_spans WHERE trace_id=? AND operation=? ORDER BY rowid DESC LIMIT 1",
				)
				.get(traceId, operation) as { input: string } | undefined;
			return row ? JSON.parse(row.input) : null;
		}
		const rows = db
			.prepare(
				"SELECT span_id,input,duration_ms,status,outcome FROM trace_spans WHERE trace_id=? AND operation='pi.session' ORDER BY rowid",
			)
			.all(traceId) as {
			span_id: string;
			input: string;
			duration_ms: number;
			status: string;
			outcome: string | null;
		}[];
		const children = db.prepare(
			"SELECT operation,input FROM trace_spans WHERE parent_id=? ORDER BY rowid",
		);
		const workers = rows.map((row) => {
			const scope = JSON.parse(row.input);
			const entries = children.all(row.span_id) as {
				operation: string;
				input: string;
			}[];
			const events = Object.fromEntries(
				entries.map((e) => [e.operation, JSON.parse(e.input)]),
			);
			const turn = events["pi.turn"];
			const request = events["pi.request"];
			const config = events["pi.config"];
			const usage = turn?.usage;
			const reported = usage?.input > 0 || usage?.output > 0;
			const requestedThinkingBudget = request?.requestedThinkingBudget ?? null;
			const reasoningTokens = reported ? (usage.reasoning ?? null) : null;
			const observe =
				Boolean(scope.specialty) &&
				observesSpecialist(diagnostic, scope.specialty);
			const probe = events["pi.splash_probe"] ?? null;
			const expectedBudget =
				scope.specialty === "workflow-lifecycle" ||
				(scope.specialty === "workflow-repair-acceptance" &&
					diagnostic === "budget-repair")
					? reviewThinkingBudget(requestedCap)
					: null;
			return {
				instanceId: scope.instanceId,
				specialty: scope.specialty ?? null,
				elapsedMs: Math.round(row.duration_ms),
				status: row.status,
				error: JSON.parse(row.outcome ?? "{}").error ?? null,
				verdict:
					events["review.judgment"]?.status ??
					events["review.result"]?.status ??
					null,
				model: config?.model ?? null,
				engine: config?.localSettings?.engine ?? null,
				packetSha256: createHash("sha256").update(scope.prompt).digest("hex"),
				promptSha256: config?.promptSha256 ?? null,
				suppliedExcerpts: JSON.parse(scope.prompt).sources?.length ?? null,
				tools: scope.tools === "" ? [] : scope.tools,
				phase: request?.phase ?? null,
				outputCap: request?.outputCap ?? null,
				requestBytes: request?.bytes ?? null,
				inputTokens: reported ? usage.input : null,
				outputTokens: reported ? usage.output : null,
				reasoningTokens,
				...(observe && {
					splashProbe: probe,
					diagnosis: diagnoseUsage(
						probe,
						requestedThinkingBudget,
						reasoningTokens,
						reported ? usage.output : null,
					),
				}),
				requestedThinkingBudget,
				withinThinkingBudget:
					requestedThinkingBudget !== null && reasoningTokens !== null
						? reasoningTokens <= requestedThinkingBudget
						: null,
				visibleAnswerChars: turn?.answerChars ?? null,
				stopReason: turn?.stopReason ?? null,
				comparable:
					scope.tools === "" &&
					scope.maxRequests === 1 &&
					request?.phase === "verdict" &&
					request.admitted &&
					request.outputCap === requestedCap &&
					requestedThinkingBudget === expectedBudget &&
					entries.filter((e) => e.operation === "pi.request").length === 1,
			};
		});
		const assignment = event("review.assignment");
		const session = assignment ?? event("pi.session");
		const isolatedJob = diagnostic === "splash-job";
		const handoff = event(isolatedJob ? "review.judgment" : "review.result");
		const receipt =
			event("check.result") ??
			(session &&
				(session.receipts ?? JSON.parse(session.prompt).receipts)?.find(
					(r: { id: string }) => r.id === parser.id,
				));
		const prefixComparison =
			diagnostic === "prefix-stock" || diagnostic === "prefix-candidate";
		const treatmentVerified = prefixComparison
			? workers.length === specialties.length &&
				specialties.every((specialty) => {
					const worker = workers.find((w) => w.specialty === specialty);
					const probe = worker?.splashProbe;
					const active =
						specialty === "workflow-lifecycle" &&
						diagnostic === "prefix-candidate";
					const requested =
						specialty === "workflow-lifecycle"
							? reviewThinkingBudget(requestedCap)
							: null;
					return (
						worker?.comparable === true &&
						matchesPrefixJob(probe, active, requested)
					);
				})
			: undefined;
		if (!error && treatmentVerified === false)
			error =
				"The observed specialist jobs did not match the assigned prefix and budget configuration.";
		if (!error && prefixComparison && receipt?.passed !== true)
			error = "Missing passing parser receipt.";
		if (
			!error &&
			(!workers.length ||
				workers.some((w) => !w.comparable) ||
				(isolatedJob &&
					(workers.length !== 1 ||
						workers[0]?.specialty !== "workflow-lifecycle")) ||
				(variant &&
					!isolatedJob &&
					!specialties.every((name) =>
						workers.some((w) => w.specialty === name),
					)))
		)
			error = "Reviewer did not use the requested specialist configuration.";
		if (!error && workers.some((w) => w.status === "failed"))
			error = "Incomplete reviewer session";
		const lifecycle = workers.find((w) => w.specialty === "workflow-lifecycle");
		const job = lifecycle?.splashProbe?.job;
		let jobDiagnosis: string | undefined;
		if (isolatedJob) {
			if (!job) jobDiagnosis = "generation job observation unavailable";
			else if (job.jobThinkingBudget === null)
				jobDiagnosis = "generation job has no thinking budget";
			else if (
				job.jobThinkingBudget !== lifecycle?.requestedThinkingBudget ||
				job.engineThinkingBudget !== job.jobThinkingBudget
			)
				jobDiagnosis = "engine request budget differs from requested budget";
			else jobDiagnosis = "requested budget present on engine request";
			if (
				!error &&
				jobDiagnosis !== "requested budget present on engine request"
			)
				error = jobDiagnosis;
		}
		if (!error && lifecycle && lifecycle.withinThinkingBudget !== true)
			error =
				lifecycle.reasoningTokens === null
					? "Missing lifecycle reasoning usage."
					: `Lifecycle used ${lifecycle.reasoningTokens} reasoning tokens against a requested budget of ${lifecycle.requestedThinkingBudget}.`;
		for (const worker of workers) {
			if (
				!error &&
				worker.diagnosis &&
				worker.diagnosis !== "both counts within requested budget" &&
				worker.diagnosis !== "usage observed without a requested budget"
			) {
				error = `${worker.specialty}: ${worker.diagnosis}`;
			}
		}
		const diagnosis =
			diagnostic === "lifecycle"
				? (lifecycle?.diagnosis ?? "adapter observation unavailable")
				: undefined;

		// The case span finishes dispatch before we grade measured provider usage.
		// Persist that final grade so reading its SQLite trace agrees with the CLI.
		db.prepare(
			"UPDATE trace_spans SET status=?, outcome=json_patch(outcome, ?) WHERE span_id=? AND operation='eval.case'",
		).run(
			error ? "failed" : "completed",
			JSON.stringify({
				passed: !error,
				error,
				jobDiagnosis,
				treatmentVerified,
			}),
			traceId,
		);

		const one = workers.length === 1 ? workers[0] : undefined;
		const total = (
			key:
				| "inputTokens"
				| "outputTokens"
				| "reasoningTokens"
				| "visibleAnswerChars",
		) =>
			workers.some((w) => typeof w[key] === "number")
				? workers.reduce((sum, w) => sum + (w[key] ?? 0), 0)
				: null;
		return {
			traceId,
			...(diagnostic && { diagnostic }),
			...(diagnosis && { diagnosis }),
			...(isolatedJob && { jobDiagnosis }),
			...(prefixComparison && { treatmentVerified }),
			variant,
			database,
			baseline: replayTraceId ?? baseline,
			requestedCap,
			specialists: workers.filter((w) => w.specialty),
			elapsedMs: workers.reduce((ms, w) => ms + w.elapsedMs, 0),
			maxOutputTokens: requestedCap * (assignment?.specialties.length ?? 1),
			suppliedExcerpts: session
				? (JSON.parse(session.prompt).sources?.length ?? null)
				: null,
			packetSha256: session
				? createHash("sha256").update(session.prompt).digest("hex")
				: null,
			promptSha256: one?.promptSha256 ?? null,
			passed: !error,
			error: error ?? null,
			model: workers[0]?.model ?? null,
			engine: workers[0]?.engine ?? null,
			phase: one?.phase ?? null,
			tools: workers[0]?.tools ?? null,
			outputCap: one?.outputCap ?? null,
			requestBytes: one?.requestBytes ?? null,
			inputTokens: total("inputTokens"),
			outputTokens: total("outputTokens"),
			reasoningTokens: total("reasoningTokens"),
			visibleAnswerChars: total("visibleAnswerChars"),
			stopReason: one?.stopReason ?? null,
			parserReceipt: receipt ?? null,
			verdict: handoff?.status ?? null,
			citationsValid:
				handoff && workers.every((w) => w.status === "completed")
					? true
					: one?.stopReason === "stop"
						? false
						: null,
			findings: handoff?.findings ?? [],
		};
	} finally {
		db.close();
		rmSync(workspace, { recursive: true, force: true });
	}
}
