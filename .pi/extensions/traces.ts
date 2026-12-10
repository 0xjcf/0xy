import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	matchesKey,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { tsImport } from "tsx/esm/api";
import { framePanel } from "../../runtime/pi/trace-frame.js";
import {
	cleanLine,
	traceLines,
	turnLine,
} from "../../runtime/pi/presentation.js";

export default function traces(pi: ExtensionAPI) {
	pi.registerCommand("traces", {
		description: "Browse factory traces, follow a worker, and compare runs",
		async handler(args, ctx) {
			if (!ctx.hasUI)
				return ctx.ui.notify("/traces needs the terminal UI", "error");
			const api: typeof import("../../runtime/pi/inspect.js") = await tsImport(
				"../../runtime/pi/inspect.ts",
				import.meta.url,
			);
			const db = api.openTraceReader();
			try {
				await ctx.ui.custom<void>(
					(tui, theme, _keys, done) => {
						let trace = args.trim(),
							worker = "",
							baseline = "",
							comparing = false;
						let selection = 0,
							offset = 0,
							detail = false,
							follow = false;
						let rows: string[] = [],
							ids: string[] = [],
							workers: string[] = [],
							turnCount = 0;
						const refresh = () => {
							try {
								if (!trace) {
									const index = api.inspectTrace(db);
									const list = "recent" in index ? index.recent : [];
									ids = list.map((r) => r.trace_id);
									rows = list.map(
										(r) =>
											`${r.started_at}  ${r.operation}  ${r.status}  ${r.trace_id}`,
									);
								} else if (comparing) {
									const result = api.inspectTrace(db, trace, baseline);
									rows = [`Baseline  ${baseline}`, `Current   ${trace}`];
									const comparisons =
										"comparisons" in result ? result.comparisons : [];
									for (const group of comparisons) {
										rows.push(group.role);
										for (const [key, value] of Object.entries(
											group.delta ?? {},
										))
											rows.push(
												`  ${key}  ${Array.isArray(value) ? value.join(", ") : (value ?? "—")}`,
											);
									}
									if (!comparisons.length)
										rows.push("No comparable worker measurements");
								} else {
									const r = api.inspectTurns(db, trace, worker || undefined);
									workers = r.workers.map((w) => w.instanceId);
									turnCount = r.turns.length;
									if (follow && turnCount) selection = turnCount - 1;
									selection = Math.min(selection, Math.max(0, turnCount - 1));
									const t = r.turns[selection];
									if (detail && t && "projection" in r) {
										rows = traceLines(
											{ ...r, turns: [t] },
											ctx.cwd,
											true,
											theme,
										).slice(1);
										rows.unshift(
											`Request ${t.requestBytes ?? "—"} bytes · output ${t.outputTokens ?? "—"} · stop ${t.stopReason ?? "—"}`,
										);
									} else {
										const summary = traceLines(r, ctx.cwd, false, theme);
										rows = [
											...summary,
											...r.turns.map(
												(t, i) =>
													(i === selection ? "› " : "  ") +
													turnLine(t, ctx.cwd, t.tools.length, theme),
											),
										];
									}
								}
							} catch (e) {
								rows = [cleanLine(String(e))];
								ids = [];
								turnCount = 0;
							}
							tui.requestRender();
						};
						refresh();
						const timer = setInterval(() => {
							if (follow) refresh();
						}, 2000);
						return {
							invalidate() {},
							dispose() {
								clearInterval(timer);
							},
							handleInput(data: string) {
								const back =
									matchesKey(data, "escape") || matchesKey(data, "backspace");
								if (data === "q" || (back && !trace)) {
									clearInterval(timer);
									done();
									return;
								}
								if (back) {
									if (detail || comparing) {
										detail = false;
										comparing = false;
									} else {
										trace = "";
										worker = "";
									}
									selection = 0;
									offset = 0;
									follow = false;
								} else if (data === "f") follow = !follow;
								else if (data === "b" && !trace)
									baseline = ids[selection] ?? "";
								else if (data === "c" && !trace && baseline && ids[selection]) {
									trace = ids[selection] ?? "";
									comparing = true;
									offset = 0;
								} else if (data === "w" && trace && workers.length) {
									worker =
										workers[
											(workers.indexOf(worker || workers[0] || "") + 1) %
												workers.length
										] ?? "";
									selection = 0;
								} else if (matchesKey(data, "enter")) {
									if (!trace) {
										trace = ids[selection] ?? "";
										selection = 0;
									} else if (!comparing && turnCount) detail = true;
									offset = 0;
								} else {
									const step = matchesKey(data, "down")
										? 1
										: matchesKey(data, "up")
											? -1
											: 0;
									if (!step) return;
									follow = false;
									if (detail || comparing)
										offset = Math.max(
											0,
											Math.min(rows.length - 1, offset + step),
										);
									else
										selection = Math.max(
											0,
											Math.min(
												(trace ? turnCount : ids.length) - 1,
												selection + step,
											),
										);
								}
								refresh();
							},
							render(width: number) {
								const height = Math.max(4, Math.floor(tui.terminal.rows * 0.8));
								const capacity = Math.max(1, height - 4);
								const start =
									detail || comparing
										? Math.min(offset, Math.max(0, rows.length - capacity))
										: Math.max(
												0,
												(trace ? rows.length - turnCount : 0) +
													selection -
													capacity +
													1,
											);
								const body = rows
									.slice(start, start + capacity)
									.map((line, i) =>
										!trace && start + i === selection
											? theme.fg("accent", "› " + line)
											: line,
									);
								const title = comparing
									? "Compare traces"
									: detail
										? "Turn detail"
										: trace
											? "Worker timeline"
											: "Factory traces";
								const hint = trace
									? "↑↓ navigate · Enter detail · w worker · f follow · Esc back"
									: "↑↓ select · Enter open · b baseline · c compare · Esc close";
								return framePanel(
									[
										theme.fg("accent", title) +
											(follow ? " · following" : "") +
											(!trace && baseline
												? " · baseline " + baseline.slice(0, 8)
												: ""),
										...body,
										theme.fg("muted", hint),
									],
									width,
									height,
									{
										visibleWidth,
										fitPadded: (line, w) => truncateToWidth(line, w, "…", true),
										border: (s) => theme.fg("border", s),
									},
								);
							},
						};
					},
					{ overlay: true, overlayOptions: { width: "94%", maxHeight: "80%" } },
				);
			} finally {
				db.close();
			}
		},
	});
}
