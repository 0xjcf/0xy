import type { AcceptanceCheck } from "./inputs.js";
import type { reviewSources } from "./workflow-review.mjs";

export const specialties = [
	"workflow-lifecycle",
	"workflow-repair-acceptance",
] as const;
export type Specialty = (typeof specialties)[number];
export type ReviewDiagnostic =
	| "lifecycle"
	| "observe"
	| "budget-repair"
	| "prefix-stock"
	| "prefix-candidate"
	| "splash-job";

export function observesSpecialist(
	mode: ReviewDiagnostic | undefined,
	specialty: Specialty,
) {
	return (
		mode !== undefined &&
		(mode !== "lifecycle" || specialty === "workflow-lifecycle")
	);
}

type Assignment = {
	specialty: Specialty;
	assignedId: string;
	check: AcceptanceCheck;
};

const questions = {
	"workflow-lifecycle":
		"Do labeled inputs and outputs use circles, tasks use squares and decisions use diamonds? Trace project, plan, task, slice and run through verification and ready handoff.",
	"workflow-repair-acceptance":
		"Do revision and blocked paths follow the router and its repair limit? Is ready for review distinct from final acceptance by the user?",
};

const combinedCriterion =
	"The reviewer checks labeled inputs and outputs (circles), tasks (squares), and decisions (diamonds) against the project brief. " +
	"Trace project, plan, task, slice and run transitions through verification, review, repair and blocked outcomes. " +
	"Show final acceptance separately from a ready handoff.";

// Separate slices use explicit task-local IDs. Recognize the original combined brief
// without reinterpreting unrelated judgments that also use the ID labeled-stages.
export function specialistAssignments(
	semantic: AcceptanceCheck[],
): Assignment[] {
	if (
		semantic.length === 1 &&
		semantic[0]?.id === "labeled-stages" &&
		semantic[0].criterion.trim().replace(/\s+/g, " ") === combinedCriterion
	) {
		return specialties.map((specialty) => ({
			specialty,
			assignedId: "labeled-stages",
			check: { id: specialty, criterion: questions[specialty] },
		}));
	}
	const assignments: Assignment[] = [];
	for (const check of semantic) {
		const specialty = specialties.find((name) => name === check.id);
		if (!specialty) return [];
		assignments.push({ specialty, assignedId: check.id, check });
	}
	return assignments;
}

export function specialistSources(
	sources: ReturnType<typeof reviewSources>,
	specialty: Specialty,
) {
	const selected = sources.filter((source) => {
		if (
			source.kind === "artifact" ||
			source.kind === "partial artifact" ||
			source.kind === "router outcome"
		)
			return true;
		if (specialty === "workflow-repair-acceptance") {
			return (
				source.kind === "acceptance policy" ||
				source.path === "runtime/pi/route-policy.ts" ||
				(source.path === "runtime/pi/route.ts" &&
					/revisionLimit|'revise'|'blocked'/.test(source.text))
			);
		}
		return (
			source.path === "runtime/pi/plan.ts" ||
			(source.path === "runtime/pi/route.ts" &&
				/createRun\(db,|traceEvent\('handoff'|state\.accepted\.push\(handoff\)/.test(
					source.text,
				))
		);
	});
	if (specialty !== "workflow-lifecycle") return selected;
	return selected.map((source) => {
		if (source.path !== "runtime/pi/route.ts") return source;
		const lines = source.text.split("\n");
		const index = lines.findIndex((line) =>
			line.includes("traceEvent('handoff'"),
		);
		if (index < 0) return source;
		const start = source.start + index;
		return { ...source, start, end: start, text: lines[index] ?? "" };
	});
}

export type SplashProbe = {
	adapterObserved?: boolean;
	requestId?: string;
	job?: {
		renderedThinking: boolean;
		prefixVariant?: string;
		jobThinkingBudget: number | null;
		engineThinkingBudget: number | null;
	};
	forwardedThinkingBudget: number | null;
	nativeReasoningTokens: number | null;
	nativeOutputTokens: number | null;
	omlxReasoningTokens: number | null;
};

export function diagnoseUsage(
	probe: SplashProbe | null,
	budget: number | null,
	reasoning: number | null,
	output: number | null,
) {
	if (!probe?.adapterObserved) return "adapter observation unavailable";
	if (probe.forwardedThinkingBudget !== budget)
		return "forwarded budget missing or different";
	if (
		output == null ||
		probe.nativeOutputTokens !== output ||
		reasoning == null ||
		probe.omlxReasoningTokens !== reasoning ||
		probe.nativeReasoningTokens == null
	)
		return "usage comparison unavailable";
	if (budget == null) return "usage observed without a requested budget";
	if (probe.nativeReasoningTokens > budget)
		return "native reasoning above requested budget";
	if (reasoning > budget) return "only oMLX estimate above requested budget";
	return "both counts within requested budget";
}

export function matchesPrefixJob(
	probe: SplashProbe | null,
	active: boolean,
	requested: number | null,
) {
	const job = probe?.job;
	return (
		probe?.adapterObserved === true &&
		probe.forwardedThinkingBudget === requested &&
		job?.renderedThinking === active &&
		job.prefixVariant === (active ? "inkling-explicit" : "stock") &&
		job.jobThinkingBudget === (active ? requested : null) &&
		job.engineThinkingBudget === job.jobThinkingBudget
	);
}
