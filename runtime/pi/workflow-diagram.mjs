import { Type } from "typebox";
import { Value } from "typebox/value";
import {
	existsSync,
	mkdirSync,
	renameSync,
	rmSync,
	writeFileSync,
	realpathSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { authorizeTool, workspacePath } from "./permissions.mjs";

export const diagramPolicy = "workflow-diagram-draft-v2";
export const diagramPath = "docs/workflow.md";
/** @param {string} role @param {string} assignment @param {{argv?:string[]}[]} checks */
export function usesDiagramDraft(role, assignment, checks) {
	return (
		role === "documenter" &&
		/\b(?:write|create|author|update|edit)\s+`?docs\/workflow\.md(?=$|[\x60\s,;:]|\.(?:\s|$))/i.test(
			assignment,
		) &&
		checks.some(
			(c) =>
				JSON.stringify(c.argv) === '["node",".pi/checks/workflow-diagram.mjs"]',
		)
	);
}
// A workspace opts into a maintained graph by supplying this fixed data file.
export const diagramTemplate = ".pi/templates/workflow.json";
export const templatePolicy = "workflow-diagram-template-v1";
/** @param {string} cwd @param {string} role @param {string} assignment @param {{argv?:string[]}[]} checks */
export function diagramContract(cwd, role, assignment, checks) {
	if (!usesDiagramDraft(role, assignment, checks)) return undefined;
	return existsSync(join(cwd, diagramTemplate)) ? templatePolicy : diagramPolicy;
}
const exact = { additionalProperties: false };
const id = Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_]{0,31}$" });
const caption = Type.String({
	minLength: 1,
	maxLength: 100,
	pattern: "^[A-Za-z0-9 .,()_:/?'-]+$",
});
const node = Type.Object(
	{
		id,
		kind: Type.Union(
			["input", "output", "task", "decision"].map((v) => Type.Literal(v)),
		),
		label: caption,
	},
	exact,
);
const edge = Type.Object(
	{
		from: id,
		to: id,
		label: Type.String({ maxLength: 80, pattern: "^[A-Za-z0-9 .,()_:/?'-]*$" }),
	},
	exact,
);
const graph = Type.Object(
	{
		nodes: Type.Array(node, { minItems: 1, maxItems: 64 }),
		edges: Type.Array(edge, { minItems: 1, maxItems: 128 }),
	},
	exact,
);
const reason = Type.String({ minLength: 1, maxLength: 260 });
const schema = Type.Union([
	graph,
	Type.Object(
		{ blocked: Type.Object({ source: reason, fact: reason }, exact) },
		exact,
	),
]);
export const diagramFormat = {
	type: "json_schema",
	json_schema: { name: "workflow_diagram_draft", strict: true, schema },
};

/** @param {string} text */
export function renderDiagram(text) {
	let draft;
	try {
		draft = JSON.parse(text);
	} catch {
		throw Error("Invalid diagram draft: expected a JSON graph or blocker.");
	}
	if (!Value.Check(schema, draft))
		throw Error(
			"Invalid diagram draft: fields or labels do not match the graph or blocker schema.",
		);
	if ("blocked" in draft) {
		if (!draft.blocked.source.trim() || !draft.blocked.fact.trim())
			throw Error("Invalid diagram draft: blocker needs a source and a fact.");
		return {
			missingEvidence: { source: draft.blocked.source, fact: draft.blocked.fact },
			blocked: `Insufficient source evidence · ${draft.blocked.source}: ${draft.blocked.fact}`,
		};
	}
	const ids = new Set();
	const connected = new Set();
	const lines = ["# Workflow", "", "```mermaid", "flowchart TD"];
	for (const n of draft.nodes) {
		if (ids.has(n.id) || !n.label.trim())
			throw Error("Invalid diagram draft: duplicate node or empty label.");
		ids.add(n.id);
		const quoted = `"${n.label.trim()}"`;
		const shape =
			n.kind === "task"
				? `[${quoted}]`
				: n.kind === "decision"
					? `{${quoted}}`
					: `((${quoted}))`;
		lines.push(`  n_${n.id}${shape}`);
	}
	for (const e of draft.edges) {
		if (!ids.has(e.from) || !ids.has(e.to))
			throw Error("Invalid diagram draft: edge references an unknown node.");
		connected.add(e.from);
		connected.add(e.to);
		lines.push(
			`  n_${e.from} -->${e.label.trim() ? `|"${e.label.trim()}"|` : ""} n_${e.to}`,
		);
	}
	if (connected.size !== ids.size)
		throw Error("Invalid diagram draft: disconnected node without an edge.");
	return { markdown: [...lines, "```", ""].join("\n") };
}

export class DiagramPermissionError extends Error {}

/** @param {string} cwd @param {string[]} tools */
function destination(cwd, tools) {
	try {
		authorizeTool("documenter", tools, "write", { path: diagramPath }, cwd);
		const target = workspacePath(cwd, diagramPath);
		if (target !== join(realpathSync(cwd), diagramPath))
			throw Error("Diagram destination must be the assigned workspace file.");
		return target;
	} catch (error) {
		throw new DiagramPermissionError(
			`Diagram write denied: ${error instanceof Error ? error.message : error}`,
		);
	}
}

/** @param {string} cwd @param {string} markdown @param {string[]} tools */
export function writeDiagram(cwd, markdown, tools) {
	const target = destination(cwd, tools);
	mkdirSync(dirname(target), { recursive: true });
	const temporary = join(dirname(target), `.workflow-${randomUUID()}.tmp`);
	try {
		writeFileSync(temporary, markdown, { flag: "wx" });
		destination(cwd, tools);
		renameSync(temporary, target);
	} finally {
		rmSync(temporary, { force: true });
	}
}
