/**
 * A Claude session read back as history.
 *
 * `claude-session-file.handwritten.jsonl` is HAND-WRITTEN, not a capture: a
 * session file in the shape Claude writes (one record per line, each naming
 * its parent), composed to hold every case the history has to get right — a
 * meta message, a tool call and its result, a rewound branch, a subagent's
 * line, a compaction with its summary, and an `ai-title`.
 */

import { sessionId } from "../../../../model/ids.js";
import { readsTexts } from "../../../runtime/textFile.testKit.js";
import { describe, it, expect, vi } from "vitest";
import { claudeHistoryLines, claudeHistory, workflowEnds } from "./history.js";
import { SESSION, FIXTURE, fakeRuntime, CLAUDE } from "../sessions.testKit.js";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import type { Runtime } from "../../../runtime/runtime.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ClaudeAdapter } from "./adapter.js";

describe("a Claude session read back as history", () => {
	it("is the chain from the last message back, across a compaction, without what nobody wrote", async () => {
		const lines = claudeHistoryLines(SESSION, await readFile(FIXTURE, "utf8"));
		const records = lines.map(
			(line) =>
				(JSON.parse(line) as { type: string; record: { uuid: string } }).record
					.uuid,
		);
		// Not the meta caveat (u1), the rewound branch (u4, a4), the subagent
		// (s1), the CLI's note to the model (t1) or the summary (u5); the
		// boundary (c1) is the compaction, which is drawn.
		expect(records).toEqual(["u2", "a1", "a2", "u3", "a3", "c1", "u6", "a5"]);
		expect(JSON.parse(lines[0]!)).toEqual({
			type: "devhub_history",
			record: {
				type: "user",
				uuid: "u2",
				message: { role: "user", content: "List the files in src" },
			},
		});
	});

	it("goes up the file past a record Claude wrote twice under one uuid, across the compaction once", async () => {
		// HAND-WRITTEN (claude-session-rewritten-uuid.handwritten.jsonl), in
		// the shape of a long real session: an attachment written again under
		// its uuid after a compaction, whose boundary names the first copy as
		// its logical parent. Taking the second copy there closed a loop.
		const lines = claudeHistoryLines(
			SESSION,
			await readFile(
				join(
					dirname(FIXTURE),
					"claude-session-rewritten-uuid.handwritten.jsonl",
				),
				"utf8",
			),
		);
		expect(
			lines.map(
				(line) =>
					(JSON.parse(line) as { record: { uuid: string } }).record.uuid,
			),
		).toEqual(["u1", "a1", "c1", "u6", "a6"]);
	});

	it("follows a parent written only after its child, as the CLI's own resume reads the file by uuid, rather than refusing the session", () => {
		const line = (fields: Record<string, unknown>) =>
			JSON.stringify({
				type: "user",
				message: { role: "user", content: "x" },
				...fields,
			});
		const lines = claudeHistoryLines(
			SESSION,
			[
				line({ uuid: "u1", parentUuid: null }),
				line({ uuid: "u3", parentUuid: "u2" }),
				line({ uuid: "u2", parentUuid: "u1" }),
				line({ uuid: "u4", parentUuid: "u3" }),
			].join("\n"),
		);
		expect(
			lines.map(
				(each) =>
					(JSON.parse(each) as { record: { uuid: string } }).record.uuid,
			),
		).toEqual(["u1", "u2", "u3", "u4"]);
	});

	it("goes on across a compaction whose logical parent was written after it, under its summary, to the conversation above it in the file", async () => {
		// HAND-WRITTEN (claude-session-logical-parent-after.handwritten.jsonl),
		// in the link structure of real compacted sessions: the boundary's
		// logicalParentUuid names a reminder the CLI wrote only after the
		// summary, parented under it, so following it re-enters the chain after
		// the compaction. What came before is the conversation standing above
		// the boundary, a queued message of the person's included.
		const lines = claudeHistoryLines(
			SESSION,
			await readFile(
				join(
					dirname(FIXTURE),
					"claude-session-logical-parent-after.handwritten.jsonl",
				),
				"utf8",
			),
		).map((each) => JSON.parse(each) as { record: Record<string, unknown> });
		expect(
			lines.map((each) => each.record["uuid"] ?? each.record["type"]),
		).toEqual(["u1", "a1", "q1", "c1", "attachment", "u6", "a6"]);
	});

	it("goes on across a compaction whose logical parent is not in the file, to the conversation above it", () => {
		const line = (fields: Record<string, unknown>) =>
			JSON.stringify({
				type: "user",
				message: { role: "user", content: "x" },
				...fields,
			});
		const lines = claudeHistoryLines(
			SESSION,
			[
				line({ uuid: "u1", parentUuid: null }),
				line({ uuid: "u2", parentUuid: "u1" }),
				JSON.stringify({
					type: "system",
					subtype: "compact_boundary",
					uuid: "c1",
					parentUuid: null,
					logicalParentUuid: "gone",
				}),
				line({ uuid: "u3", parentUuid: "c1" }),
			].join("\n"),
		);
		expect(
			lines.map(
				(each) =>
					(JSON.parse(each) as { record: { uuid: string } }).record.uuid,
			),
		).toEqual(["u1", "u2", "c1", "u3"]);
	});

	it("reads every record of a chain that loops back once, without a warning, rather than refusing the session", () => {
		const line = (fields: Record<string, unknown>) =>
			JSON.stringify({
				type: "user",
				message: { role: "user", content: "x" },
				...fields,
			});
		const lines = claudeHistoryLines(
			SESSION,
			[
				line({ uuid: "u1", parentUuid: "u3" }),
				line({ uuid: "u2", parentUuid: "u1" }),
				line({ uuid: "u3", parentUuid: "u2" }),
				line({ uuid: "u4", parentUuid: "u3" }),
			].join("\n"),
		).map((each) => JSON.parse(each) as { record: Record<string, unknown> });
		expect(lines.map((each) => each.record["uuid"])).toEqual([
			"u1",
			"u2",
			"u3",
			"u4",
		]);
	});

	it("resumes a session too large to read back, saying its history is not drawn, rather than refusing it", async () => {
		const runtime = {
			...fakeRuntime("/home/testuser"),
			readFile: readsTexts(() => "x".repeat(33 * 1024 * 1024)),
		} as Runtime;
		const lines = await claudeHistory(
			runtime,
			CLAUDE,
			"/work/project",
			sessionId("big"),
		);
		expect(lines.map((each) => JSON.parse(each) as unknown)).toEqual([
			{
				type: "devhub_history",
				record: {
					type: "system",
					subtype: "informational",
					level: "warning",
					content:
						"このセッションのファイルは DevHub が読み戻せる大きさ (32 MiB) を超えているため、これより前の会話はここに表示しません。CLI はすべて持っています。",
				},
			},
		]);
	});

	it("is refused with the path when the session is not there", async () => {
		const runtime = fakeRuntime("/home/testuser");
		await expect(
			claudeHistory(
				runtime,
				CLAUDE,
				"/work/project",
				sessionId("missing-session"),
			),
		).rejects.toThrow(
			"/home/testuser/.claude/projects/-work-project/missing-session.jsonl",
		);
	});

	it("reads past lines an unclean end left as NUL bytes or cut short, wherever they are, saying how many and logging their numbers", () => {
		const line = (fields: Record<string, unknown>) =>
			JSON.stringify({
				type: "user",
				message: { role: "user", content: "x" },
				...fields,
			});
		const warned: string[] = [];
		const warn = vi
			.spyOn(console, "warn")
			.mockImplementation((said: string) => void warned.push(said));
		try {
			const lines = claudeHistoryLines(
				SESSION,
				[
					line({ uuid: "u1", parentUuid: null }),
					// A line cut short, and an unclean end's NUL padding, as the
					// CLI appends after them when the session goes on.
					line({ uuid: "u2", parentUuid: "u1" }).slice(0, 30),
					"\0".repeat(844),
					line({ uuid: "u3", parentUuid: "u1" }),
					`{"type":"user","uuid":"u4","parentUuid":"u3","mes`,
					"\0".repeat(3262),
				].join("\n"),
			).map((each) => JSON.parse(each) as { record: Record<string, unknown> });
			expect(lines.map((each) => each.record["uuid"])).toEqual([
				undefined,
				"u1",
				"u3",
			]);
			expect(lines[0]!.record).toEqual({
				type: "system",
				subtype: "informational",
				level: "warning",
				content:
					"このセッションのファイルのうち 4 行は壊れていて読めないため (異常終了で NUL バイトになった行や途中で切れた行)、読み飛ばしました。それ以外の会話はそのまま続けられます。",
			});
			expect(warned).toHaveLength(1);
			expect(warned[0]).toContain(SESSION);
			expect(warned[0]).toContain("line 2, 3, 5, 6 ");
			expect(warned[0]).not.toContain("\0");
			expect(warned[0]).not.toContain("u4");
		} finally {
			warn.mockRestore();
		}
	});

	it("resumes a session whose file ends in NUL bytes, reading the history before them", async () => {
		const text = `${await readFile(FIXTURE, "utf8")}${"\0".repeat(1024)}`;
		const runtime = {
			...fakeRuntime("/home/testuser"),
			readFile: readsTexts(() => text),
		} as Runtime;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const lines = await claudeHistory(
				runtime,
				CLAUDE,
				"/work/project",
				SESSION,
			);
			expect(
				lines.map(
					(line) =>
						(JSON.parse(line) as { record: { uuid?: string } }).record.uuid,
				),
			).toEqual([undefined, "u2", "a1", "a2", "u3", "a3", "c1", "u6", "a5"]);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe("a resumed session's workflows", () => {
	const LAUNCH = JSON.stringify({
		type: "user",
		isSidechain: false,
		message: {
			role: "user",
			content: [
				{
					tool_use_id: "toolu_01RKB39xUL6X9SrfrG4eqyvo",
					type: "tool_result",
					content: "Workflow launched in background. Task ID: w57qcsg2t",
				},
			],
		},
		toolUseResult: {
			status: "async_launched",
			taskId: "w57qcsg2t",
			taskType: "local_workflow",
			workflowName: "greet",
			runId: "wf_108ca042-4f1",
		},
	});
	const RECORD = readFileSync(
		join(
			dirname(fileURLToPath(import.meta.url)),
			"../fixtures",
			"claude-workflow-record.capture.json",
		),
		"utf8",
	);

	it("end as the CLI recorded them, phases and agents and all", async () => {
		const read: string[] = [];
		const lines = await workflowEnds(
			{
				names: {},
				readFile: readsTexts((path) => {
					read.push(path);
					return RECORD;
				}),
			},
			"/p/session",
			`${LAUNCH}\n`,
		);
		expect(read).toEqual(["/p/session/workflows/wf_108ca042-4f1.json"]);
		const adapter = new ClaudeAdapter("boot");
		adapter.received(
			JSON.stringify({
				type: "devhub_history",
				record: {
					type: "assistant",
					message: {
						id: "m",
						role: "assistant",
						content: [
							{
								type: "tool_use",
								id: "toolu_01RKB39xUL6X9SrfrG4eqyvo",
								name: "Workflow",
								input: {},
							},
						],
					},
				},
			}),
		);
		for (const line of lines) adapter.received(line);
		const call = adapter.transcript.entries.find(
			(each) => each.id === "tool:toolu_01RKB39xUL6X9SrfrG4eqyvo",
		);
		expect(call).toMatchObject({
			workflow: {
				name: "greet",
				state: "succeeded",
				tokens: 84620,
				phases: [
					{ index: 1, title: "Draft" },
					{ index: 2, title: "Pick" },
				],
			},
		});
		expect(
			call?.kind === "tool"
				? call.workflow?.agents.map((each) => each.state)
				: [],
		).toEqual(["done", "done", "done"]);
	});

	it("are left as their calls drew them when the record is gone", async () => {
		const lines = await workflowEnds(
			{
				names: {},
				readFile: readsTexts(() => undefined),
			},
			"/p/session",
			`${LAUNCH}\n`,
		);
		expect(lines).toEqual([]);
	});
});
