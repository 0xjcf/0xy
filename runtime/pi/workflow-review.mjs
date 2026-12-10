import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import {
	specialistFinding,
	specialistFindingSchema,
} from "./lifecycle-evidence.mjs";
import { workflowSources } from "./document-evidence.mjs";
import { authorizeTool, workspacePath } from "./permissions.mjs";
import { diagramPath } from "./workflow-diagram.mjs";

/** @typedef {{id:string; criterion:string; argv?:string[]}} Check */
/** @typedef {{id:string; passed:boolean; exitCode:number|null; toolCallId:string; runId:string; summary:string}} Receipt */
/** @param {string} agent @param {Check[]} checks */
export function reviewsWorkflow(agent, checks) {
	return (
		agent === "reviewer" &&
		checks.some(
			(check) =>
				JSON.stringify(check.argv) ===
				'["node",".pi/checks/workflow-diagram.mjs"]',
		)
	);
}

/** @param {string} cwd @param {{readFirst?:string[]; scope?:string}} assignment */
function readReviewSources(cwd, assignment) {
	const paths = new Set(assignment.readFirst);
	for (const path of ["runtime/pi/plan.ts", "runtime/pi/route-policy.ts"]) {
		if (existsSync(join(cwd, path))) paths.add(path);
	}
	const sources = workflowSources(
		cwd,
		{
			...assignment,
			readFirst: [...paths].filter((path) => path !== diagramPath),
		},
		"reviewer",
	).filter((source) => source.kind !== "mermaid example");
	if (existsSync(join(cwd, diagramPath))) {
		authorizeTool("reviewer", ["read"], "read", { path: diagramPath }, cwd);
		const fd = openSync(workspacePath(cwd, diagramPath), "r");
		try {
			const buffer = Buffer.alloc(8193);
			const size = readSync(fd, buffer, 0, buffer.length, 0);
			const text = buffer.toString("utf8", 0, Math.min(8192, size));
			sources.unshift({
				path: diagramPath,
				start: 1,
				end: text.trimEnd().split("\n").length,
				kind: size === buffer.length ? "partial artifact" : "artifact",
				text,
			});
		} finally {
			closeSync(fd);
		}
	}
	return sources;
}

/** Keep exact, citable statements from the factory's lifecycle implementation.
 * Other assigned files keep their existing excerpt representation.
 * @param {ReturnType<typeof readReviewSources>[number]} source */
function lifecycleExcerpt(source) {
	const { path, kind, text } = source;
	if (kind !== "implementation") return source;
	// The saved router outcome already covers task readiness and blocked status.
	// These anchors cover planning, dispatch, handoff, invalidation and the repair limit.
	switch (path) {
		case "runtime/pi/plan.ts":
			return /(?:createTask|createSlice)\(db,/.test(text) ? source : undefined;
		case "runtime/pi/route.ts": {
			const actions = [
				"createRun(db,",
				"traceEvent('handoff'",
				"state.accepted.push(handoff)",
				"updateTaskStatus(db, taskId, 'blocked')",
			];
			const repair =
				text.includes("revisionLimit") && text.includes("updateSliceStatus(");
			return repair || actions.some((action) => text.includes(action))
				? source
				: undefined;
		}
		case "db/schema.sql": {
			// Keep the allowed states with their original line number.
			const lines = text.split("\n");
			const index = lines.findIndex((line) => /CHECK \(status IN/i.test(line));
			if (index < 0) return undefined;
			const start = source.start + index;
			return { ...source, start, end: start, text: lines[index] ?? "" };
		}
		default:
			return source;
	}
}

/** Both live dispatch and replay enter here. Replay uses its captured source text,
 * including the artifact, so a later workspace edit cannot change the experiment.
 * @param {string} cwd @param {{readFirst?:string[]; scope?:string}} assignment
 * @param {Check[]} [checks] @param {ReturnType<typeof readReviewSources>} [captured] */
export function reviewSources(cwd, assignment, checks = [], captured) {
	const candidates = captured ?? readReviewSources(cwd, assignment);
	const lifecycle =
		checks.length > 0 &&
		checks.every(
			({ criterion }) =>
				/\b(?:lifecycle|transitions?)\b/i.test(criterion) &&
				/\brepair\b/i.test(criterion),
		);
	const sources = lifecycle
		? candidates.flatMap((source) => lifecycleExcerpt(source) ?? [])
		: [...candidates];
	// Protect the artifact, the actual router exit and the repair limit before filling
	// remaining space with implementation excerpts. Budget the JSON as it appears
	// inside the provider message (the prompt itself is JSON-encoded).
	/** @param {typeof sources[number]} source */
	const priority = (source) =>
		source.path === diagramPath
			? 0
			: ["router outcome", "acceptance policy"].includes(source.kind) ||
					source.path === "runtime/pi/route-policy.ts"
				? 1
				: 2;
	/** @type {(typeof sources[number] & {ref:string})[]} */
	const selected = [];
	let bytes = 0;
	for (const source of sources.sort(
		(a, b) =>
			priority(a) - priority(b) ||
			(lifecycle ? a.path.localeCompare(b.path) || a.start - b.start : 0),
	)) {
		const { path, start, end, kind, text } = source;
		const item = {
			ref: `S${selected.length + 1}`,
			path,
			start,
			end,
			kind,
			text,
		};
		const cost = Buffer.byteLength(JSON.stringify(JSON.stringify(item))) + 1;
		if (bytes + cost > 12 * 1024) continue;
		selected.push(item);
		bytes += cost;
	}
	return selected;
}

/** Resolve executable checks only from the observed receipts of accepted upstream testers.
 * Multiple tester owners can verify the same check. Preserve all of their citations.
 * @param {Check[]} checks @param {Receipt[]} receipts */
export function executableFindings(checks, receipts) {
	return checks
		.filter((check) => check.argv)
		.map((check) => {
			const matches = receipts.filter((receipt) => receipt.id === check.id);
			if (!matches.length)
				throw Error(`Missing tester receipt for ${check.id}`);
			for (const receipt of matches) {
				if (
					!receipt.runId?.trim() ||
					!receipt.toolCallId?.trim() ||
					receipt.passed !== true ||
					receipt.exitCode !== 0
				)
					throw Error(
						`Invalid or failed tester receipt for ${check.id} (run ${receipt.runId}, exit ${receipt.exitCode})`,
					);
			}
			return {
				id: check.id,
				outcome: "met",
				detail: matches[0]?.summary || "Tester check passed.",
				citations: matches.map(({ runId, toolCallId }) => ({
					runId,
					toolCallId,
				})),
			};
		});
}

const finding = {
	type: "object",
	additionalProperties: false,
	required: ["id", "outcome", "detail", "sources", "artifactLine"],
	properties: {
		id: { type: "string" },
		artifactLine: { type: "string" },
		outcome: { enum: ["met", "defect", "missing"] },
		detail: { type: "string", minLength: 1, maxLength: 300 },
		sources: { type: "array", items: { type: "string" } },
	},
};
/** @typedef {import('./lifecycle-evidence.mjs').Group} Group */
/** @param {Group[]} [groups] */
export function reviewResponseFormat(groups) {
	return {
		type: "json_schema",
		json_schema: {
			name: "workflow_review",
			strict: true,
			schema: {
				type: "object",
				additionalProperties: false,
				required: ["findings"],
				properties: {
					findings: {
						type: "array",
						...(groups && { minItems: 1, maxItems: 1 }),
						items: groups ? specialistFindingSchema(groups) : finding,
					},
				},
			},
		},
	};
}

/** @param {string} answer @param {Check[]} checks @param {ReturnType<typeof executableFindings>} verified
 * @param {ReturnType<typeof reviewSources>} sources @param {{runId:string}[]} writers @param {Group[]} [groups] */
export function reviewHandoff(
	answer,
	checks,
	verified,
	sources,
	writers,
	groups,
) {
	const rows = JSON.parse(answer)?.findings;
	if (
		!Array.isArray(rows) ||
		rows.length !== checks.filter((check) => !check.argv).length
	)
		throw Error("Review needs one finding per semantic check.");
	const findings = checks.map((check) => {
		if (check.argv) {
			const finding = verified.find((f) => f.id === check.id);
			if (!finding) throw Error(`Missing verified check ${check.id}`);
			return finding;
		}
		const answerRow = rows.find((row) => row?.id === check.id);
		const row =
			groups && answerRow
				? specialistFinding(answerRow, groups, sources)
				: answerRow;
		if (
			!row ||
			!["met", "defect", "missing"].includes(row.outcome) ||
			typeof row.detail !== "string" ||
			!row.detail.trim() ||
			row.detail.length > 300 ||
			typeof row.artifactLine !== "string" ||
			!Array.isArray(row.sources)
		)
			throw Error(`Invalid review finding for ${check.id}`);
		const refs = row.sources;
		const cited = refs.map(
			/** @param {unknown} ref */ (ref) => {
				const source = sources.find((source) => source.ref === ref);
				if (source)
					return {
						path: source.path,
						start: source.start,
						end: source.end,
						kind: source.kind,
					};
				throw Error(`Unknown review citation for ${check.id}`);
			},
		);
		if (
			row.outcome !== "missing" &&
			!(
				refs.some(
					/** @param {string} ref */ (ref) =>
						sources.some(
							(source) => source.ref === ref && source.kind === "artifact",
						),
				) &&
				refs.some(
					/** @param {string} ref */ (ref) =>
						sources.some(
							(source) => source.ref === ref && source.path !== diagramPath,
						),
				)
			)
		)
			throw Error(
				`Semantic judgment needs the complete diagram and a cited reference for ${check.id}`,
			);
		if (row.outcome === "defect") {
			const line = row.artifactLine.trim();
			const artifact = sources.find(
				(source) => source.kind === "artifact" && refs.includes(source.ref),
			);
			if (
				!line ||
				!artifact?.text.split("\n").some((text) => text.trim() === line)
			)
				throw Error(
					`Defect for ${check.id} needs an exact line from the cited diagram`,
				);
		}
		return {
			id: check.id,
			outcome: String(row.outcome),
			detail: row.detail.trim(),
			citations: cited,
			...(groups &&
				row.outcome === "missing" && { missingFact: String(row.missingFact) }),
			...(groups &&
				row.outcome !== "missing" && {
					transition: String(row.transition),
					statementLine: Number(row.statementLine),
					implementationRef: String(row.implementationRef),
				}),
			...((row.outcome === "defect" || (groups && row.outcome === "met")) && {
				artifactLine: row.artifactLine.trim(),
			}),
		};
	});
	return handoffFromFindings(findings, writers);
}

/** @template {{id:string,outcome:string,detail:string}} T
 * @param {T[]} findings @param {{runId:string}[]} writers */
export function handoffFromFindings(findings, writers) {
	const defect = findings.some((f) => f.outcome === "defect");
	const writer = writers.length === 1 ? writers[0] : undefined;
	const status =
		findings.some((f) => f.outcome === "missing") || (defect && !writer)
			? "blocked"
			: defect
				? "revise"
				: "ready";
	const summary = findings
		.slice()
		.sort((a, b) => Number(a.outcome === "met") - Number(b.outcome === "met"))
		.map((f) => `${f.id} (${f.outcome}): ${f.detail}`)
		.join(" ")
		.slice(0, 800);
	return {
		status,
		summary,
		findings,
		...(status === "revise" && { writerRunId: writer?.runId }),
	};
}
