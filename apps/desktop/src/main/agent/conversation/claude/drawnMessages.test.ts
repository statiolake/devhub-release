/** What the transcript has drawn of a Claude session, taken back and read again. */

import { rewindMark } from "../journalMarks.js";
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import {
	assistantLine,
	echo,
	entry,
	FIXTURES,
	init,
	inTurn,
	json,
	perform,
	result,
	SESSION,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { claudeHistoryLines } from "./history.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { entryId, type ToolEntry } from "../../../../model/conversation.js";
import { rewindTargets } from "../../../../model/conversationReadings.js";

describe("the assistant message without partial messages", () => {
	it("arrives whole and final from its complete message alone", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [{ type: "thinking", thinking: "hmm" }]),
		);
		adapter.received(assistantLine("m", [{ type: "text", text: "Done." }]));
		expect(entry(adapter, "assistant:m:0")).toEqual({
			kind: "assistant",
			id: "assistant:m:0",
			parent: null,
			blocks: [
				{ kind: "thinking", text: "hmm" },
				{ kind: "text", markdown: "Done." },
			],
			streaming: false,
		});
	});
});

describe("a resumed session's history", () => {
	// The lines `history.ts` makes of the hand-written session file
	// (`claude-session-file.handwritten.jsonl`), put before the CLI's own.
	function resumed(): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		const file = readFileSync(
			join(FIXTURES, "claude-session-file.handwritten.jsonl"),
			"utf8",
		);
		for (const line of claudeHistoryLines(SESSION, file))
			adapter.received(line);
		return adapter;
	}

	it("draws the past as the same entries a live turn makes, the person's words as the person's", () => {
		const adapter = resumed();
		expect(entry(adapter, "user:u2")).toMatchObject({
			kind: "user",
			text: "List the files in src",
			origin: "person",
		});
		expect(entry(adapter, "user:u6")).toMatchObject({
			text: "Now read main.ts",
		});
		const tools = adapter.transcript.entries.filter(
			(each): each is ToolEntry => each.kind === "tool",
		);
		expect(tools).toHaveLength(1);
		expect(tools[0]).toMatchObject({
			status: "succeeded",
			output: [{ kind: "command", output: "main.ts" }],
		});
		expect(
			adapter.transcript.entries.flatMap((each) =>
				each.kind === "assistant" ? each.blocks : [],
			),
		).toEqual([
			{ kind: "thinking", text: "Use ls." },
			{ kind: "text", markdown: "There is one file: main.ts." },
			{ kind: "text", markdown: "It is empty." },
		]);
		expect(
			adapter.transcript.entries.every(
				(each) => each.kind !== "assistant" || !each.streaming,
			),
		).toBe(true);
		// Nothing of the past is a notice: it is what was said, not news.
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("is on the model it was saved with, before the CLI names it on a first turn", () => {
		// model-config, "Model on resume": a resumed session keeps the model
		// of its transcript, whatever the settings say.
		const adapter = resumed();
		expect(adapter.transcript.session.model.current).toBe("claude-sonnet-5");
		expect(adapter.transcript.session.effort.current).toBeUndefined();
	});

	it("is no turn running now: the conversation is ready once the CLI says so", () => {
		const adapter = resumed();
		expect(adapter.transcript.state.phase).toBe("connecting");
		adapter.received(init());
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});
});

describe("taking back the last turn", () => {
	const TEXT = (text: string) => ({ type: "text", text });
	/** Two whole turns, "first" and "second", on a CLI that can resume at a message. */
	function twoTurns(version = "2.1.282"): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init({ claude_code_version: version }));
		perform(adapter, {
			kind: "send",
			text: "first",
			images: [],
			origin: "person",
		});
		adapter.received(echo("first", "u1"));
		adapter.received(
			assistantLine("msg_1", [TEXT("one")], null, { uuid: "a1" }),
		);
		adapter.received(result());
		perform(adapter, {
			kind: "send",
			text: "second",
			images: [],
			origin: "person",
		});
		adapter.received(echo("second", "u2"));
		adapter.received(
			assistantLine("msg_2", [TEXT("two")], null, { uuid: "a2" }),
		);
		adapter.received(result());
		return adapter;
	}

	function initialized(requestId: string): string {
		return json({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: requestId,
				response: { commands: [], models: [] },
			},
		});
	}

	it("starts the CLI again on the session cut short before the message, and drops that turn when the host's mark comes back", () => {
		const adapter = twoTurns();
		expect(adapter.transcript.session.canRewind).toBe(true);
		const plan = adapter.rewind(entryId("user:u2"));
		expect(plan).toEqual({
			kind: "restart",
			session: ["--resume", SESSION, "--resume-session-at", "a1"],
			mark: [rewindMark(entryId("user:u2"), false)],
		});
		// Nothing changes until the host says the CLI was started again.
		expect(adapter.transcript.entries.map((each) => each.id)).toContain(
			"user:u2",
		);
		if (plan.kind !== "restart") throw new Error("not a restart");

		const step = adapter.received(plan.mark[0]!);
		expect(step.events).toContainEqual({
			type: "rewound",
			from: entryId("user:u2"),
		});
		expect(adapter.transcript.entries.map((each) => each.id)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
		]);
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		// The new CLI is greeted, as a reply: once, and not again on a replay.
		const greetings = step.replies.map((line) => JSON.parse(line));
		expect(greetings).toEqual([
			{
				type: "control_request",
				request_id: expect.stringMatching(/^boot:\d+$/u),
				request: { subtype: "initialize" },
			},
		]);
		for (const line of step.replies) adapter.sent(line);
		adapter.received(initialized(greetings[0].request_id));
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });

		perform(adapter, {
			kind: "send",
			text: "second, again",
			images: [],
			origin: "person",
		});
		adapter.received(echo("second, again", "u3"));
		expect(entry(adapter, "user:u3")).toMatchObject({ text: "second, again" });
		// And that message is the one to take back next, from the same anchor.
		adapter.received(result());
		const again = adapter.rewind(entryId("user:u3"));
		expect(again).toMatchObject({
			session: ["--resume", SESSION, "--resume-session-at", "a1"],
		});
	});

	it("starts a fresh session when the message was the first", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init({ claude_code_version: "2.1.282" }));
		perform(adapter, {
			kind: "send",
			text: "first",
			images: [],
			origin: "person",
		});
		adapter.received(echo("first", "u1"));
		adapter.received(result());
		expect(adapter.rewind(entryId("user:u1"))).toMatchObject({
			kind: "restart",
			session: [],
		});
	});

	it("resumes at the last message of a resumed session's past", () => {
		const adapter = new ClaudeAdapter("boot");
		const history = claudeHistoryLines(
			SESSION,
			readFileSync(
				join(FIXTURES, "claude-session-file.handwritten.jsonl"),
				"utf8",
			),
		);
		for (const line of history) adapter.received(line);
		adapter.received(init({ claude_code_version: "2.1.282" }));
		perform(adapter, {
			kind: "send",
			text: "next",
			images: [],
			origin: "person",
		});
		adapter.received(echo("next", "u9"));
		adapter.received(result());
		const last = (JSON.parse(history.at(-1)!) as { record: { uuid: string } })
			.record.uuid;
		expect(adapter.rewind(entryId("user:u9"))).toMatchObject({
			session: ["--resume", SESSION, "--resume-session-at", last],
		});
	});

	it("is not offered by a CLI too old to resume at a message, and refused if asked", () => {
		const adapter = twoTurns("2.1.222");
		expect(adapter.transcript.session.canRewind).toBe(false);
		expect(() => adapter.rewind(entryId("user:u2"))).toThrow(
			/claude 2.1.222 cannot take back a turn: resuming at a message needs 2.1.223 or later/,
		);
	});

	it("goes back to before an earlier message too: the session is cut after the message before it, and every turn from it on is dropped", () => {
		const adapter = twoTurns();
		expect([...rewindTargets(adapter.transcript)]).toEqual([
			"user:u1",
			"user:u2",
		]);
		const plan = adapter.rewind(entryId("user:u1"));
		// The first message has nothing before it: a fresh session.
		expect(plan).toMatchObject({ kind: "restart", session: [] });
		if (plan.kind !== "restart") throw new Error("not a restart");
		adapter.received(plan.mark[0]!);
		expect(adapter.transcript.entries).toEqual([]);

		const three = twoTurns();
		perform(three, {
			kind: "send",
			text: "third",
			images: [],
			origin: "person",
		});
		three.received(echo("third", "u3"));
		three.received(result());
		const cut = three.rewind(entryId("user:u2"));
		expect(cut).toMatchObject({
			session: ["--resume", SESSION, "--resume-session-at", "a1"],
		});
		if (cut.kind !== "restart") throw new Error("not a restart");
		three.received(cut.mark[0]!);
		expect(three.transcript.entries.map((each) => each.id)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
		]);
	});

	it("refuses a message that is not a rewind target now", () => {
		const adapter = twoTurns();
		perform(adapter, {
			kind: "send",
			text: "third",
			images: [],
			origin: "person",
		});
		adapter.received(echo("third", "u3"));
		expect(() => adapter.rewind(entryId("user:u1"))).toThrow(
			/user:u1 is not a message the conversation can be rewound to now/,
		);
	});

	it("takes a mark for a message that is not in the conversation as a restart that rewinds nothing", () => {
		const adapter = twoTurns();
		const before = adapter.transcript.entries.map((each) => each.id);
		const step = adapter.received(rewindMark(entryId("user:nope"), false));
		expect(adapter.transcript.entries.map((each) => each.id)).toEqual(before);
		// The new CLI is greeted all the same.
		expect(
			step.replies.map((line) => JSON.parse(line).request?.subtype),
		).toContain("initialize");
		expect(adapter.transcript.state).toMatchObject({ turn: "rewinding" });
	});
});

describe("a resumed session's past, whole", () => {
	it("draws what was live beside the messages: a queued message, an attached and an edited file, an away summary, a command, and the compaction as a divider", () => {
		const adapter = new ClaudeAdapter("boot");
		const file = readFileSync(
			join(FIXTURES, "claude-session-resume-complete.handwritten.jsonl"),
			"utf8",
		);
		for (const line of claudeHistoryLines(SESSION, file))
			adapter.received(line);
		expect(
			adapter.transcript.entries.map((each) => {
				switch (each.kind) {
					case "user":
						return `user: ${each.text}`;
					case "assistant":
						return `assistant: ${each.blocks.map((block) => (block.kind === "text" ? block.markdown : "")).join("")}`;
					case "notice":
						return `notice(${each.level}): ${noticeAccount(each)}`;
					case "command":
						return `command: ${each.line} -> ${each.output}`;
					case "compaction":
						return `compaction: ${each.trigger} ${each.preTokens}`;
					default:
						return each.kind;
				}
			}),
		).toEqual([
			"user: Start on the docs",
			"assistant: Working on it.",
			"user: also check the changelog",
			`notice(info): ${NOTICE_WORDS.attached("notes.md").text}`,
			`notice(info): ${NOTICE_WORDS.changedOutside("/home/testuser/project/src/x.ts").text}`,
			`notice(info): ${NOTICE_WORDS.awaySummary("The docs were checked.").text}`,
			"command: /cost -> Total cost: $0.01",
			"compaction: manual 1200",
			"user: Go on",
			"assistant: Done.",
		]);
	});

	it("draws a compaction live as the same divider", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "system",
				subtype: "compact_boundary",
				session_id: SESSION,
				compact_metadata: { trigger: "auto", pre_tokens: 150000 },
			}),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "compaction",
			trigger: "auto",
			preTokens: 150000,
		});
	});
});
