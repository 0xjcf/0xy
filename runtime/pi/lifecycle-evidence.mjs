// The project template supplies stable node IDs. Edge ownership follows the
// originating action, so an incorrect destination can still be cited as a defect.
const lifecycle = {
	planning: {
		nodes: ["n_goal", "n_plan"],
		path: "runtime/pi/plan.ts",
		statement: /(?:createTask|createSlice)\(db,/,
	},
	dispatch: {
		nodes: ["n_select", "n_run", "n_role"],
		path: "runtime/pi/route.ts",
		statement: /createRun\(db,/,
	},
	handoff: {
		nodes: ["n_writer", "n_test", "n_review", "n_verdict", "n_save"],
		path: "runtime/pi/route.ts",
		statement:
			/traceEvent\('handoff'|state\.accepted\.push\(handoff\)|updateSliceStatus\(db, slice\.id, 'review'\)/,
	},
	readiness: {
		nodes: ["n_pending", "n_ready"],
		path: "runtime/pi/route.ts",
		statement: /const pending = all\.some|pending \? 'in_progress' : 'review'/,
	},
};

const repair = {
	repair: {
		nodes: ["n_repair"],
		path: /^runtime\/pi\/route(?:-policy)?\.ts$/,
		statement: /revisionLimit/,
	},
	revision: {
		nodes: ["n_reset"],
		path: /^runtime\/pi\/route\.ts$/,
		statement: /'revise'|updateSliceStatus.*'pending'/,
	},
	blocked: {
		nodes: ["n_blocked"],
		path: /^runtime\/pi\/route\.ts$/,
		statement: /'blocked'/,
	},
	acceptance: {
		nodes: ["n_accept"],
		path: /^README\.md$/,
		statement: /final acceptance/i,
	},
};

/** @typedef {ReturnType<typeof import('./workflow-review.mjs').reviewSources>} Sources */
/** @typedef {'workflow-lifecycle'|'workflow-repair-acceptance'} Specialty */
/** @typedef {{transition:string, statements:{line:number,text:string}[], implementationRefs:string[]}} Group */

/** @param {string} text */
function transitionForStatement(text) {
	const edge = /^(\w+)\s*-->\s*(?:\|([^|]+)\|\s*)?(\w+)$/.exec(text);
	const origin = edge?.[1] ?? /^(\w+)\s*[[({]/.exec(text)?.[1];
	if (!origin) return;
	if (edge && origin === "n_ready") return "acceptance";
	if (edge && origin === "n_verdict") {
		const label = edge[2]?.replaceAll('"', "").trim();
		if (label?.toLowerCase() === "ready") return "handoff";
		if (label && /revis|repair/i.test(label)) return "revision";
		if (label && /block|fail/i.test(label)) return "blocked";
		if (edge[3] === "n_save") return "handoff";
		if (edge[3] === "n_repair") return "revision";
		if (edge[3] === "n_blocked") return "blocked";
		return;
	}
	return Object.entries({ ...lifecycle, ...repair }).find(([, stage]) =>
		stage.nodes.includes(origin),
	)?.[0];
}

/** @param {Sources} sources @param {Specialty} specialty @returns {Group[]} */
export function ownedEvidence(sources, specialty) {
	const stages = specialty === "workflow-lifecycle" ? lifecycle : repair;
	const groups = Object.entries(stages).map(([transition, stage]) => ({
		transition,
		/** @type {{line:number,text:string}[]} */
		statements: [],
		implementationRefs: sources
			.filter(
				(s) =>
					(typeof stage.path === "string"
						? s.path === stage.path
						: stage.path.test(s.path)) && stage.statement.test(s.text),
			)
			.map((s) => s.ref),
	}));
	const artifact = sources.find((s) => s.kind === "artifact");
	if (!artifact) return groups;
	const blocks = artifact.text.matchAll(
		/^[ \t]*(`{3,}|~{3,})mermaid[ \t]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*\r?$/gim,
	);
	for (const block of blocks) {
		const first =
			artifact.start + artifact.text.slice(0, block.index).split("\n").length;
		for (const [offset, raw] of (block[2] ?? "").split("\n").entries()) {
			const text = raw.trim();
			const transition = transitionForStatement(text);
			groups
				.find((g) => g.transition === transition)
				?.statements.push({ line: first + offset, text });
		}
	}
	return groups;
}

/** @param {Group[]} groups */
export function specialistFindingSchema(groups) {
	const id = { type: "string" };
	const supported = groups
		.filter((g) => g.statements.length && g.implementationRefs.length)
		.map((g) => ({
			type: "object",
			additionalProperties: false,
			required: [
				"id",
				"outcome",
				"statementLine",
				"implementationRef",
				"detail",
			],
			properties: {
				id,
				outcome: { enum: ["met", "defect"] },
				statementLine: {
					type: "integer",
					enum: g.statements.map((s) => s.line),
				},
				implementationRef: { type: "string", enum: g.implementationRefs },
				detail: { type: "string", minLength: 1, maxLength: 300 },
			},
		}));
	const missing = {
		type: "object",
		additionalProperties: false,
		required: ["id", "outcome", "missingFact"],
		properties: {
			id,
			outcome: { enum: ["missing"] },
			missingFact: { type: "string", pattern: "\\S+\\s+\\S+", maxLength: 300 },
		},
	};
	return { anyOf: [...supported, missing] };
}

/** @param {Record<string, unknown>} row @param {Group[]} groups @param {Sources} sources */
export function specialistFinding(row, groups, sources) {
	if (row.outcome === "missing") {
		const fact =
			typeof row.missingFact === "string" ? row.missingFact.trim() : "";
		if (
			!fact ||
			fact.length > 300 ||
			!/\S\s+\S/.test(fact) ||
			/^(?:placeholder\b|(?:missing|insufficient|no|unknown) (?:evidence|information|context|data)[.!]?$)/i.test(
				fact,
			) ||
			Object.keys(row).some(
				(key) => !["id", "outcome", "missingFact"].includes(key),
			)
		)
			throw Error(
				"Missing evidence must identify the specific absent fact without witness fields.",
			);
		return { ...row, detail: fact, sources: [], artifactLine: "" };
	}
	const group = groups.find((g) =>
		g.statements.some((s) => s.line === row.statementLine),
	);
	const statement = group?.statements.find((s) => s.line === row.statementLine);
	const artifact = sources.find((s) => s.kind === "artifact");
	if (!artifact || !statement || !group)
		throw Error("Specialist judgment needs an owned diagram statement.");
	if (
		typeof row.implementationRef !== "string" ||
		!group.implementationRefs.includes(row.implementationRef)
	)
		throw Error(
			`Specialist judgment needs a reference for ${group.transition}.`,
		);
	if (
		Object.keys(row).some(
			(key) =>
				![
					"id",
					"outcome",
					"statementLine",
					"implementationRef",
					"detail",
				].includes(key),
		)
	)
		throw Error(
			"An owned judgment must contain only its statement, reference and comparison.",
		);
	return {
		...row,
		detail: row.detail,
		transition: group.transition,
		artifactLine: statement.text,
		sources: [artifact.ref, row.implementationRef],
	};
}
