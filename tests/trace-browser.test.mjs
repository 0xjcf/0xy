import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDb } from "../db/index.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import register from "../.pi/extensions/traces.ts";
import { compactWorkerReads, maxRequestBytes } from "../runtime/pi/limits.mjs";

test("protected content and the newest tool batch survive an unfit request", () => {
	const payload = {
		messages: [
			{ role: "user", content: "x".repeat(maxRequestBytes) },
			{
				role: "assistant",
				tool_calls: [{ id: "new", function: { name: "read" } }],
			},
			{ role: "tool", tool_call_id: "new", content: "latest evidence" },
		],
	};
	const original = structuredClone(payload);
	const size = Buffer.byteLength(JSON.stringify(payload));
	assert.deepEqual(compactWorkerReads(payload, new Set(["new"]), size), {
		bytes: size,
		shortenedResults: 0,
	});
	assert.deepEqual(payload, original);
});

test("browse the five-read failure at narrow width and follow its timeline", async () => {
	const dir = mkdtempSync(join(tmpdir(), "0xy-traces-"));
	const original = process.env.FACTORY_DB;
	process.env.FACTORY_DB = join(dir, "traces.db");
	try {
		const db = openDb(process.env.FACTORY_DB);
		migrate(db);
		const event = db.prepare(
			"INSERT INTO trace_spans(span_id,trace_id,parent_id,operation,status,input,started_at) VALUES (?,'baseline',?,?,?,?,'2026-12-09')",
		);
		const add = (id, parent, op, input) =>
			event.run(
				id,
				parent,
				op,
				parent ? "completed" : "failed",
				JSON.stringify(input),
			);
		add("baseline", null, "pi.route", {});
		add("run", "baseline", "pi.session", {
			agent: "documenter",
			instanceId: "doc",
			prompt: "{}",
		});
		add("one", "run", "pi.turn", { turn: 1, stopReason: "toolUse" });
		add("two", "run", "pi.turn", { turn: 2, stopReason: "toolUse" });
		add("three", "run", "pi.request", {
			request: 3,
			bytes: 24998,
			maxRequestBytes: 24576,
		});
		db.close();
		let command;
		register({
			registerCommand(_, c) {
				command = c;
			},
		});
		await command.handler("baseline", {
			hasUI: true,
			cwd: dir,
			ui: {
				custom: async (factory) => {
					const view = factory(
						{ requestRender() {}, terminal: { rows: 35 } },
						{ fg: (_, text) => text },
						{},
						() => {},
					);
					try {
						const display = () => view.render(82).join("\n");
						assert.match(display(), /2 turns/);
						assert.match(display(), /Request rejected before dispatch/);
						assert.ok(view.render(18).every((r) => visibleWidth(r) === 18));
						view.handleInput("f");
						assert.match(display(), /following/);
						view.handleInput("\r");
						assert.match(display(), /24998 bytes/);
						view.handleInput("\x1b");
						view.handleInput("\x1b");
						assert.match(display(), /Factory traces/);
						view.handleInput("b");
						view.handleInput("c");
						assert.match(display(), /Compare traces/);
					} finally {
						view.dispose();
					}
				},
			},
		});
	} finally {
		if (original === undefined) delete process.env.FACTORY_DB;
		else process.env.FACTORY_DB = original;
		rmSync(dir, { recursive: true, force: true });
	}
});
