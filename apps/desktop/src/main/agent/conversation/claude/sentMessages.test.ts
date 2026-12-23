/** The messages DevHub writes to Claude, from their sending to the turn that answers them. */

import { entryId } from "../../../../model/conversation.js";
import { sessionId } from "../../../../model/ids.js";
import type { OpenRequests } from "../openRequests.js";
import { heldOpen } from "../openRequests.testKit.js";
import { OldJournal } from "../oldJournal.js";
import { describe, expect, it, vi } from "vitest";
import {
	assistantLine,
	canUseTool,
	echo,
	entry,
	fixture,
	init,
	inTurn,
	json,
	perform,
	result,
	SESSION,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { claudeHistoryLines } from "./history.js";
import { RESTART_MARK, resumeMark, rewindMark } from "../journalMarks.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import {
	conversationStatus,
	isMaintenanceTurn,
} from "../../../../model/conversationReadings.js";
import type {
	TranscriptEntry,
	UserEntry,
} from "../../../../model/conversation.js";

describe("user messages", () => {
	it("write the text as a stream-json user message, marked with who made the Agent say it", () => {
		const adapter = new ClaudeAdapter("boot");
		const [line] = adapter.encode({
			kind: "send",
			images: [],
			text: "/review 12",
			origin: "injection",
		});
		expect(JSON.parse(line!)).toEqual({
			type: "user",
			uuid: expect.any(String),
			message: { role: "user", content: "/review 12" },
			parent_tool_use_id: null,
			session_id: "",
			devhub_origin: "injection",
		});
	});

	it("appear when the CLI takes them, in a turn under way from the moment one is written", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "hello",
			images: [],
			origin: "person",
		});
		expect(adapter.transcript.entries).toEqual([]);
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
		adapter.received(echo("hello", "u1"));
		expect(entry(adapter, "user:u1")).toMatchObject({
			text: "hello",
			origin: "person",
		});
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
	});

	it("are matched to what DevHub sent in order, so each keeps its own origin", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "same",
			images: [],
			origin: "injection",
		});
		perform(adapter, {
			kind: "send",
			text: "same",
			images: [],
			origin: "person",
		});
		adapter.received(echo("same", "u1"));
		adapter.received(echo("same", "u2"));
		expect((entry(adapter, "user:u1") as UserEntry).origin).toBe("injection");
		expect((entry(adapter, "user:u2") as UserEntry).origin).toBe("person");
	});

	it("says an echo of a person's words it did not write, without the line, and consumes no send with the same text", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		const [line] = perform(adapter, {
			kind: "send",
			text: "hello",
			images: [],
			origin: "person",
		});
		const { uuid } = JSON.parse(line!);
		const replay = (id: string) =>
			json({ ...JSON.parse(echo("hello", id)), isReplay: true });

		const warn = console.warn;
		const logged: string[] = [];
		console.warn = (said: string) => logged.push(said);
		try {
			adapter.received(replay("unknown-uuid"));
		} finally {
			console.warn = warn;
		}
		// The sentence is the person's; the uuid is the log's.
		expect(adapter.transcript.entries).toEqual([
			{
				kind: "notice",
				id: "notice:1",
				parent: null,
				level: "warning",
				text: NOTICE_WORDS.unsentEcho("Claude").text,
				detail: expect.stringContaining("unknown-uuid"),
			},
		]);
		expect(
			NOTICE_WORDS.unsentEcho("").text.replaceAll("DevHub", ""),
		).not.toMatch(/[A-Za-z0-9]/u);
		expect(logged.join("\n")).toContain("unknown-uuid");
		expect(adapter.transcript.sending).toMatchObject([{ id: "sent:1" }]);
		adapter.received(replay(uuid));
		expect(entry(adapter, `user:${uuid}`)).toMatchObject({
			kind: "user",
			origin: "person",
			send: "sent:1",
		});
		expect(adapter.transcript.sending).toEqual([]);
	});

	describe("an echo the CLI marks of a message of its own (isReplay under its own uuid, agent SDK 0.3.326)", () => {
		/** The frame as the CLI prints it: `SDKUserMessageReplay`. */
		const own = (content: string, fields: Record<string, unknown> = {}) =>
			json({
				type: "user",
				message: { role: "user", content },
				session_id: SESSION,
				parent_tool_use_id: null,
				uuid: "c11c11c1-0000-4000-8000-000000000001",
				timestamp: "2026-12-14T03:00:00.000Z",
				isReplay: true,
				...fields,
			});
		/** A prompt of the person's waiting, then the CLI's own echo. */
		const after = (line: string) => {
			const adapter = new ClaudeAdapter("boot");
			adapter.received(init());
			perform(adapter, {
				kind: "send",
				text: "hello",
				images: [],
				origin: "person",
			});
			adapter.received(line);
			return adapter;
		};
		const notices = (adapter: ClaudeAdapter) =>
			adapter.transcript.entries.filter((each) => each.kind === "notice");

		it("a model picked here: what the switch printed, as a command's output", () => {
			const adapter = after(
				own(
					"<local-command-stdout>Set model to \u001b[1msonnet\u001b[22m</local-command-stdout>",
				),
			);
			expect(adapter.transcript.entries).toEqual([
				{
					kind: "command",
					id: "command:c11c11c1-0000-4000-8000-000000000001",
					parent: null,
					line: undefined,
					output: "Set model to sonnet",
					failed: false,
				},
			]);
			expect(adapter.transcript.sending).toMatchObject([{ id: "sent:1" }]);
		});

		it("a shell command given to the CLI from elsewhere: the command", () => {
			const adapter = after(own("<bash-input>ls src</bash-input>"));
			expect(adapter.transcript.entries).toMatchObject([
				{ kind: "command", line: "! ls src" },
			]);
			expect(adapter.transcript.sending).toMatchObject([{ id: "sent:1" }]);
		});

		it("a task's notification queued beside a prompt: the task's end, no message", () => {
			const adapter = after(
				own(
					"<task-notification>\n<task-id>b9</task-id>\n<status>completed</status>\n<summary>sleep ended</summary>\n</task-notification>",
					{ isSynthetic: true, origin: { kind: "task-notification" } },
				),
			);
			expect(notices(adapter).map((each) => each.text)).not.toContain(
				NOTICE_WORDS.unsentEcho("Claude").text,
			);
			expect(
				adapter.transcript.entries.filter((each) => each.kind === "user"),
			).toEqual([]);
			expect(adapter.transcript.sending).toMatchObject([{ id: "sent:1" }]);
		});

		it("words from somewhere other than a person (origin): a message to the Agent, not the person's", () => {
			const adapter = after(
				own("build finished", { origin: { kind: "channel", server: "ci" } }),
			);
			expect(adapter.transcript.entries).toMatchObject([
				{ kind: "user", origin: "other", text: "build finished" },
			]);
			expect(adapter.transcript.sending).toMatchObject([{ id: "sent:1" }]);
		});

		it("words nobody typed (isSynthetic): a message to the Agent, not the person's", () => {
			const adapter = after(own("Review launched.", { isSynthetic: true }));
			expect(adapter.transcript.entries).toMatchObject([
				{ kind: "user", origin: "other", text: "Review launched." },
			]);
			expect(notices(adapter)).toEqual([]);
		});

		it("words marked a person's own (origin human) that DevHub did not write stay an anomaly", () => {
			const warn = console.warn;
			console.warn = () => undefined;
			try {
				const adapter = after(own("hello", { origin: { kind: "human" } }));
				expect(adapter.transcript.entries).toMatchObject([
					{
						kind: "notice",
						level: "warning",
						text: NOTICE_WORDS.unsentEcho("Claude").text,
					},
				]);
			} finally {
				console.warn = warn;
			}
		});
	});

	it("pairs replayed prompts in order when the old input log has no UUIDs", () => {
		const adapter = new ClaudeAdapter("boot");
		const journal = new OldJournal();
		adapter.received(init());
		for (const [text, origin] of [
			["/cost", "person"],
			["  hello  ", "injection"],
			["hello", "person"],
		]) {
			adapter.sent(
				journal.sent(
					json({
						type: "user",
						message: { role: "user", content: text },
						devhub_origin: origin,
					}),
				),
			);
		}
		for (const uuid of ["u1", "u2"]) {
			adapter.received(
				journal.received(
					json({ ...JSON.parse(echo("hello", uuid)), isReplay: true }),
				),
			);
		}
		expect(adapter.transcript.entries).toMatchObject([
			{ kind: "user", origin: "injection", send: "sent:2", text: "  hello  " },
			{ kind: "user", origin: "person", send: "sent:3", text: "hello" },
		]);
		expect(adapter.transcript.sending).toMatchObject([{ id: "sent:1" }]);
	});

	it("that DevHub did not send are not the person's: live, and the same in a replay", () => {
		/** What DevHub wrote and what the CLI printed, in the order they happened. */
		const play = (adapter: ClaudeAdapter) => {
			adapter.received(init());
			perform(adapter, {
				kind: "send",
				text: "go",
				images: [],
				origin: "person",
			});
			adapter.received(echo("go", "u-go"));
			adapter.received(
				echo("A message another session sent to this one.", "u9"),
			);
			return adapter.transcript.entries.map((each) =>
				each.kind === "user" ? [each.text, each.origin] : [each.kind],
			);
		};
		const drawn = [
			["go", "person"],
			["A message another session sent to this one.", "other"],
		];
		expect(play(new ClaudeAdapter("boot"))).toEqual(drawn);
		// A replay feeds the journal and `in.log` back through the same path.
		expect(play(new ClaudeAdapter("boot"))).toEqual(drawn);
	});

	it("read back from a session file are the person's when no uuid of DevHub's says whom for", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(
			json({
				type: "devhub_history",
				record: {
					type: "user",
					uuid: "u1",
					message: { role: "user", content: "an earlier message" },
				},
			}),
		);
		expect(adapter.transcript.entries).toMatchObject([
			{ kind: "user", text: "an earlier message", origin: "person" },
		]);
	});
});

describe("a message being sent", () => {
	it("is sending from its write until the CLI's echo makes it an entry, in one step", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "go",
			images: [],
			origin: "person",
		});
		expect(adapter.transcript.sending).toEqual([
			{ id: "sent:1", text: "go", images: [], origin: "person" },
		]);
		expect(adapter.transcript.entries).toEqual([]);
		const step = adapter.received(echo("go", "u-go"));
		expect(adapter.transcript.sending).toEqual([]);
		expect(entry(adapter, "user:u-go")).toMatchObject({ text: "go" });
		// The entry comes before the sending list lets go of it.
		expect(
			step.events
				.map((event) => event.type)
				.filter((type) => type !== "turn-open")
				.slice(0, 2),
		).toEqual(["entry", "sending"]);
	});

	it("is sending again on a replay that has its write and no echo yet", () => {
		const live = new ClaudeAdapter("boot");
		const greeting = init();
		live.received(greeting);
		const written = perform(live, {
			kind: "send",
			images: [],
			text: "go",
			origin: "person",
		});
		const replayed = new ClaudeAdapter("replay");
		replayed.received(greeting);
		for (const line of written) replayed.sent(line);
		expect(replayed.transcript.sending).toEqual(live.transcript.sending);
		expect(replayed.transcript.sending).toHaveLength(1);
	});

	it("is dropped with everything else the old CLI had when it is started again", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "go",
			images: [],
			origin: "person",
		});
		adapter.received(resumeMark(sessionId("other")));
		expect(adapter.transcript.sending).toEqual([]);
	});
});

describe("a message written while a turn runs", () => {
	it("is queued for the turn's next step, and one written between turns starts one", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		const idle = adapter.encode({
			kind: "send",
			text: "go",
			images: [],
			origin: "person",
		});
		expect(JSON.parse(idle[0]!)).not.toHaveProperty("priority");
		perform(adapter, {
			kind: "send",
			text: "go",
			images: [],
			origin: "person",
		});
		adapter.received(echo("go", "u1"));
		const midTurn = adapter.encode({
			kind: "send",
			images: [],
			text: "and also this",
			origin: "person",
		});
		expect(JSON.parse(midTurn[0]!)).toMatchObject({
			type: "user",
			priority: "next",
			message: { content: "and also this" },
		});
		// It is the person's like any other once the CLI takes it.
		perform(adapter, {
			kind: "send",
			text: "and also this",
			images: [],
			origin: "person",
		});
		adapter.received(echo("and also this", "u2"));
		expect(entry(adapter, "user:u2")).toMatchObject({
			origin: "person",
			rewindable: true,
		});
	});
});

describe("images the person put in a message", () => {
	const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";

	it("are on the message's entry, with its words, when the CLI echoes it", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "what is this?",
			images: [],
			origin: "person",
		});
		adapter.received(
			json({
				type: "user",
				message: {
					role: "user",
					content: [
						{
							type: "image",
							source: { type: "base64", media_type: "image/png", data: PNG },
						},
						{ type: "text", text: "what is this?" },
					],
				},
				parent_tool_use_id: null,
				session_id: SESSION,
				uuid: "u-img",
			}),
		);
		expect(entry(adapter, "user:u-img")).toMatchObject({
			text: "what is this?",
			images: [
				{
					mediaType: "image/png",
					source: { kind: "data", base64: PNG },
				},
			],
		});
		expect(adapter.transcript.sending).toEqual([]);
	});
});

describe("images the person sends", () => {
	const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
	const IMAGE = {
		mediaType: "image/png",
		source: { kind: "data", base64: PNG },
		label: "shot.png",
	} as const;

	it("are written as image blocks before the words, and the message is sending with them until its echo", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		const [line] = perform(adapter, {
			kind: "send",
			text: "what is this?",
			origin: "person",
			images: [IMAGE],
		});
		expect(JSON.parse(line!)).toMatchObject({
			type: "user",
			message: {
				role: "user",
				content: [
					{
						type: "image",
						source: { type: "base64", media_type: "image/png", data: PNG },
					},
					{ type: "text", text: "what is this?" },
				],
			},
		});
		// What was written is what it is known by: the API's block names no file.
		expect(adapter.transcript.sending).toEqual([
			{
				id: "sent:1",
				text: "what is this?",
				images: [{ ...IMAGE, label: "image" }],
				origin: "person",
			},
		]);
		adapter.received(
			json({
				type: "user",
				message: JSON.parse(line!).message,
				parent_tool_use_id: null,
				session_id: SESSION,
				uuid: "u-img",
			}),
		);
		expect(adapter.transcript.sending).toEqual([]);
		expect(entry(adapter, "user:u-img")).toMatchObject({
			text: "what is this?",
			images: [
				{ mediaType: "image/png", source: { kind: "data", base64: PNG } },
			],
		});
	});

	it("can be sent without words", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		const [line] = perform(adapter, {
			kind: "send",
			text: "",
			origin: "person",
			images: [IMAGE],
		});
		expect(JSON.parse(line!).message.content).toEqual([
			{
				type: "image",
				source: { type: "base64", media_type: "image/png", data: PNG },
			},
		]);
	});
});

describe("a slash command and its output", () => {
	/** A user record of a session file, as `devhub_history` carries it. */
	function past(uuid: string, content: string): string {
		return json({
			type: "devhub_history",
			record: { type: "user", uuid, message: { role: "user", content } },
		});
	}

	function commands(adapter: ClaudeAdapter) {
		return adapter.transcript.entries.filter((each) => each.kind === "command");
	}

	it("is one compact entry, the command with its arguments and what it printed, with the caveat left out", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(
			past(
				"u1",
				"<local-command-caveat>Caveat: the messages below were generated by the user while running local commands.</local-command-caveat>",
			),
		);
		adapter.received(
			past(
				"u2",
				"<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>",
			),
		);
		adapter.received(
			past(
				"u3",
				"<local-command-stdout>Set model to \u001b[1msonnet\u001b[22m</local-command-stdout>",
			),
		);
		expect(adapter.transcript.entries).toEqual([
			{
				kind: "command",
				id: "command:u2",
				parent: null,
				line: "/model sonnet",
				output: "Set model to sonnet",
				failed: false,
			},
		]);
	});

	it("says a command's error as failed, and a shell-mode command the same way", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(
			past(
				"u1",
				"<command-name>/nope</command-name>\n<command-args></command-args>",
			),
		);
		adapter.received(
			past(
				"u2",
				"<local-command-stderr>Unknown command: /nope</local-command-stderr>",
			),
		);
		adapter.received(past("u3", "<bash-input>ls src</bash-input>"));
		adapter.received(
			past(
				"u4",
				"<bash-stdout>main.ts</bash-stdout><bash-stderr></bash-stderr>",
			),
		);
		expect(commands(adapter)).toEqual([
			{
				kind: "command",
				id: "command:u1",
				parent: null,
				line: "/nope",
				output: "Unknown command: /nope",
				failed: true,
			},
			{
				kind: "command",
				id: "command:u3",
				parent: null,
				line: "! ls src",
				output: "main.ts",
				failed: false,
			},
		]);
	});

	it("is output alone when nothing said which command printed it", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(
			past("u1", "<local-command-stdout>Compacted.</local-command-stdout>"),
		);
		expect(commands(adapter)).toEqual([
			{
				kind: "command",
				id: "command:u1",
				parent: null,
				line: undefined,
				output: "Compacted.",
				failed: false,
			},
		]);
	});

	it("takes the echo of a command DevHub sent as that command, no longer sending", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "/review 12",
			images: [],
			origin: "injection",
		});
		adapter.received(
			echo(
				"<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>12</command-args>",
				"u-cmd",
			),
		);
		expect(adapter.transcript.sending).toEqual([]);
		expect(commands(adapter)).toEqual([
			{
				kind: "command",
				id: "command:u-cmd",
				parent: null,
				line: "/review 12",
				output: undefined,
				failed: false,
				send: "sent:1",
			},
		]);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("takes the echo of a command sent with spaces and a newline around its arguments as that command", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "/review   12\n",
			images: [],
			origin: "injection",
		});
		adapter.received(
			echo(
				"<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>12</command-args>",
				"u-cmd",
			),
		);
		expect(adapter.transcript.sending).toEqual([]);
		expect(commands(adapter)).toMatchObject([{ line: "/review 12" }]);
	});

	it("is a command the CLI answered itself, in place, and the Agent idle again once the CLI says the command is done", () => {
		const adapter = new ClaudeAdapter("boot");
		const statuses: string[] = [];
		for (const { side, line } of fixture(
			"claude-local-command.handwritten.ndjson",
		)) {
			if (side === "sent") adapter.sent(line);
			else adapter.received(line);
			statuses.push(conversationStatus(adapter.transcript));
		}
		expect(adapter.transcript.sending).toEqual([]);
		expect(
			adapter.transcript.entries
				.filter((each) => each.kind !== "turn-end")
				.map((each) =>
					each.kind === "command"
						? ["command", each.line, each.output]
						: each.kind === "user"
							? ["user", each.text, each.origin]
							: [each.kind],
				),
		).toEqual([
			["command", "/mcp reconnect", "Reconnecting is not available here."],
			["user", "What changed?", "person"],
			["assistant"],
			["command", "/mcp", "2 MCP servers."],
		]);
		// Working from each send until its result, idle again after it.
		expect(statuses).toEqual([
			"unknown",
			"idle",
			"idle",
			...["working", "working", "working", "idle"],
			...["working", "working", "working", "working", "idle"],
			...["working", "working", "working", "idle"],
		]);
	});

	it("says a local command's error as failed, as the session file does", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, {
			kind: "send",
			text: "/mcp nope",
			images: [],
			origin: "person",
		});
		adapter.received(
			assistantLine(
				"00000000-0000-4000-8000-0000000000e1",
				[{ type: "text", text: "Unknown subcommand." }],
				null,
				{
					uuid: "u-local",
					local_command_run: { command: "mcp", args: "nope" },
					local_command_source:
						"<local-command-stderr>Unknown subcommand.</local-command-stderr>",
				},
			),
		);
		// Its own account names what it ran: it is the message written once
		// its result names it as written (`local_command`).
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/mcp nope",
		]);
		adapter.received(
			result({ num_turns: 0, local_command: "mcp", result: "" }),
		);
		expect(adapter.transcript.sending).toEqual([]);
		expect(commands(adapter)).toEqual([
			{
				kind: "command",
				id: "command:u-local",
				parent: null,
				line: "/mcp nope",
				output: "Unknown subcommand.",
				failed: true,
				send: "sent:1",
			},
		]);
	});
});

describe("the turn a message starts, ended by the CLI's result", () => {
	function status(fields: Record<string, unknown>): string {
		return json({
			type: "system",
			subtype: "status",
			session_id: SESSION,
			...fields,
		});
	}

	function boundary(metadata: Record<string, unknown>): string {
		return json({
			type: "system",
			subtype: "compact_boundary",
			session_id: SESSION,
			compact_metadata: metadata,
		});
	}

	function localResult(command: string, text = ""): string {
		return result({
			num_turns: 0,
			result: text,
			total_cost_usd: 0,
			local_command: command,
		});
	}

	function send(adapter: ClaudeAdapter, text: string): void {
		perform(adapter, { kind: "send", text, images: [], origin: "person" });
	}

	/** Each line received, with the Agent's status after it. */
	function statuses(
		adapter: ClaudeAdapter,
		lines: readonly string[],
	): string[] {
		return lines.map((line) => {
			adapter.received(line);
			return conversationStatus(adapter.transcript);
		});
	}

	function outline(adapter: ClaudeAdapter): string[] {
		return adapter.transcript.entries.map((each) => {
			switch (each.kind) {
				case "command":
					return `command: ${each.line}${each.output === undefined ? "" : ` -> ${each.output}`}${each.failed ? " (failed)" : ""}`;
				case "user":
					return `user(${each.origin}): ${each.text}`;
				case "compaction":
					return `compaction: ${each.trigger} ${each.preTokens} -> ${each.postTokens}`;
				case "turn-end":
					return `turn-end ${each.outcome}`;
				case "notice":
					return `notice(${each.level}): ${noticeAccount(each)}`;
				default:
					return each.kind;
			}
		});
	}

	function ready(): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		return adapter;
	}

	/** What each turn's end answered, in order. */
	function answers(adapter: ClaudeAdapter): (readonly string[])[] {
		return adapter.transcript.entries.flatMap((each) =>
			each.kind === "turn-end" ? [each.answers] : [],
		);
	}

	function commandEntries(adapter: ClaudeAdapter): TranscriptEntry[] {
		return adapter.transcript.entries.filter((each) => each.kind === "command");
	}

	it("is working from the write of /compact, shows the compaction while it runs, and is idle at the result, with no echo", () => {
		const adapter = ready();
		send(adapter, "/compact");
		expect(conversationStatus(adapter.transcript)).toBe("working");
		expect(adapter.transcript.compacting).toBe(false);
		adapter.received(init());
		adapter.received(status({ status: "compacting" }));
		expect(adapter.transcript.compacting).toBe(true);
		expect(conversationStatus(adapter.transcript)).toBe("working");
		adapter.received(
			boundary({ trigger: "manual", pre_tokens: 90000, post_tokens: 12000 }),
		);
		expect(adapter.transcript.compacting).toBe(false);
		expect(
			statuses(adapter, [
				status({ status: null, compact_result: "success" }),
				localResult("compact"),
			]),
		).toEqual(["working", "idle"]);
		expect(adapter.transcript.sending).toEqual([]);
		expect(outline(adapter)).toEqual([
			"compaction: manual 90000 -> 12000",
			"command: /compact",
			"turn-end completed",
		]);
	});

	it("takes an echoed /compact as the command, and is idle at the result that follows the boundary", () => {
		const adapter = ready();
		send(adapter, "/compact keep the plan");
		adapter.received(
			echo(
				"<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the plan</command-args>",
				"u-compact",
			),
		);
		expect(adapter.transcript.sending).toEqual([]);
		expect(
			statuses(adapter, [
				status({ status: "compacting" }),
				boundary({ trigger: "manual", pre_tokens: 5000 }),
				localResult("compact"),
			]),
		).toEqual(["working", "working", "idle"]);
		expect(outline(adapter)).toEqual([
			"command: /compact keep the plan",
			"compaction: manual 5000 -> undefined",
			"turn-end completed",
		]);
	});

	it("says a compaction that failed, and the indicator ends with it", () => {
		const adapter = ready();
		send(adapter, "/compact");
		adapter.received(status({ status: "compacting" }));
		adapter.received(
			status({
				status: null,
				compact_result: "failed",
				compact_error: "The summary was too long.",
			}),
		);
		expect(adapter.transcript.compacting).toBe(false);
		adapter.received(localResult("compact"));
		expect(conversationStatus(adapter.transcript)).toBe("idle");
		expect(outline(adapter)).toEqual([
			"notice(error): claude 2.1.0 failed to compact: The summary was too long.",
			"command: /compact",
			"turn-end completed",
		]);
	});

	it("is a maintenance turn from the write of DevHub's keep-warm /compact to its result, and the next real turn is not", () => {
		const adapter = ready();
		const upkeep = () => isMaintenanceTurn(adapter.transcript);
		expect(upkeep()).toBe(false);
		perform(adapter, {
			kind: "send",
			text: "/compact",
			images: [],
			origin: "auto-compact",
		});
		expect(upkeep()).toBe(true);
		adapter.received(init());
		adapter.received(status({ status: "compacting" }));
		expect(upkeep()).toBe(true);
		adapter.received(boundary({ trigger: "manual", pre_tokens: 90000 }));
		expect(upkeep()).toBe(true);
		adapter.received(status({ status: null, compact_result: "success" }));
		expect(upkeep()).toBe(true);
		adapter.received(localResult("compact"));
		expect(conversationStatus(adapter.transcript)).toBe("idle");
		expect(upkeep()).toBe(false);
		// A real message after it is work, from its write on.
		send(adapter, "テストを足して");
		expect(conversationStatus(adapter.transcript)).toBe("working");
		expect(upkeep()).toBe(false);
		adapter.received(echo("テストを足して", "u-real"));
		expect(upkeep()).toBe(false);
	});

	it("is a maintenance turn for the person's echoed /compact too, until their words reach it", () => {
		const adapter = ready();
		send(adapter, "/compact keep the plan");
		adapter.received(
			echo(
				"<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the plan</command-args>",
				"u-compact",
			),
		);
		adapter.received(status({ status: "compacting" }));
		expect(isMaintenanceTurn(adapter.transcript)).toBe(true);
		// Written while it compacts, taken into the same turn: work.
		send(adapter, "それから README も");
		expect(isMaintenanceTurn(adapter.transcript)).toBe(true);
		adapter.received(echo("それから README も", "u-more"));
		expect(isMaintenanceTurn(adapter.transcript)).toBe(false);
	});

	it("is no maintenance turn for an automatic compaction inside a real turn, nor for a usage-limit resume", () => {
		const adapter = inTurn();
		adapter.received(status({ status: "compacting" }));
		expect(isMaintenanceTurn(adapter.transcript)).toBe(false);
		adapter.received(boundary({ trigger: "auto", pre_tokens: 150000 }));
		expect(isMaintenanceTurn(adapter.transcript)).toBe(false);
		adapter.received(result());
		perform(adapter, {
			kind: "send",
			text: "続けて",
			images: [],
			origin: "after-limit",
		});
		expect(conversationStatus(adapter.transcript)).toBe("working");
		expect(isMaintenanceTurn(adapter.transcript)).toBe(false);
	});

	it("shows an automatic compaction inside a turn, which the turn's end ends in any case", () => {
		const adapter = inTurn();
		adapter.received(status({ status: "compacting" }));
		expect(adapter.transcript.compacting).toBe(true);
		adapter.received(result());
		expect(adapter.transcript.compacting).toBe(false);
		expect(conversationStatus(adapter.transcript)).toBe("idle");
	});

	it("is idle after each local command 2.1.284 answers without an echo, drawn in place: /compact with nothing to compact, /cost that runs usage, /clear", () => {
		const adapter = new ClaudeAdapter("boot");
		const seen: string[] = [];
		for (const { side, line } of fixture(
			"claude-local-command-2.1.284.handwritten.ndjson",
		)) {
			if (side === "sent") adapter.sent(line);
			else adapter.received(line);
			seen.push(conversationStatus(adapter.transcript));
		}
		expect(adapter.transcript.sending).toEqual([]);
		expect(outline(adapter)).toEqual([
			"command: /compact -> Error: Nothing to compact yet. (failed)",
			"turn-end completed",
			"command: /usage -> Current session: 1% used.",
			"turn-end completed",
			`notice(info): ${NOTICE_WORDS.contextCleared().text}`,
			"command: /clear",
			"turn-end completed",
		]);
		expect(seen).toEqual([
			"unknown",
			"idle",
			"idle",
			...["working", "working", "working", "idle"],
			...["working", "working", "working", "idle"],
			...["working", "working", "working", "idle"],
		]);
	});

	it("draws a command the CLI names nowhere as sent, with what the result said when the model was not asked", () => {
		const adapter = ready();
		send(adapter, "/context");
		adapter.received(init());
		adapter.received(localResult("context", "12k of 200k tokens."));
		expect(conversationStatus(adapter.transcript)).toBe("idle");
		expect(outline(adapter)).toEqual([
			"command: /context -> 12k of 200k tokens.",
			"turn-end completed",
		]);
	});

	it("is idle after an unknown command the CLI hands to the model and echoes; one never echoed is answered by no turn the model ran", () => {
		const echoed = ready();
		send(echoed, "/nope");
		expect(
			statuses(echoed, [
				init(),
				echo("/nope", "u-nope"),
				assistantLine("msg_n", [{ type: "text", text: "No such command." }]),
				result({ num_turns: 1, result: "No such command." }),
			]),
		).toEqual(["working", "working", "working", "idle"]);
		expect(outline(echoed)).toEqual([
			"user(person): /nope",
			"assistant",
			"turn-end completed",
		]);

		// The CLI read nothing it did not echo: a result of the model's
		// (num_turns 1) answers no command written, which keeps waiting.
		const silent = ready();
		send(silent, "/nope");
		expect(
			statuses(silent, [
				init(),
				assistantLine("msg_n", [{ type: "text", text: "No such command." }]),
				result({ num_turns: 1, result: "No such command." }),
			]),
		).toEqual(["working", "working", "working"]);
		expect(silent.transcript.sending.map((each) => each.text)).toEqual([
			"/nope",
		]);
		expect(answers(silent)).toEqual([[]]);
	});

	it("is idle after a prompt the model answered; words next in line that a turn's end leaves untaken are overdue, said at that end, and wait", () => {
		const adapter = ready();
		send(adapter, "hello");
		expect(
			statuses(adapter, [
				echo("hello", "u-hello"),
				assistantLine("msg_h", [{ type: "text", text: "Hi." }]),
				result(),
			]),
		).toEqual(["working", "working", "idle"]);
		// Written with no turn open and nothing waiting: the CLI reads it at
		// once, and echoes it even when the API refuses the request
		// (measured). A turn's end that took nothing leaves it passed by.
		send(adapter, "and again");
		const warn = console.warn;
		const logged: string[] = [];
		console.warn = (line: string) => logged.push(line);
		try {
			adapter.received(
				result({ is_error: true, subtype: "error", num_turns: 1 }),
			);
		} finally {
			console.warn = warn;
		}
		const said =
			/^\[devhub\] claude .* ended a turn without taking sent:2 \("and again"\), next in line since the turn's end before it or written with nothing ahead: it still waits, and may never be answered$/u;
		expect(logged).toEqual([expect.stringMatching(said)]);
		expect(outline(adapter)).toEqual([
			"user(person): hello",
			"assistant",
			"turn-end completed",
			"turn-end failed",
			expect.stringMatching(
				/^notice\(warning\): claude .* ended a turn without taking sent:2/u,
			),
		]);
		expect(answers(adapter)).toEqual([["sent:1"], []]);
		// It still waits, so the conversation is at work on it; said once.
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"and again",
		]);
		expect(conversationStatus(adapter.transcript)).toBe("working");
		adapter.received(result({ num_turns: 1 }));
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toHaveLength(1);
	});

	it("answers two sends in a row in order when only the second is echoed: working until the second's result", () => {
		const adapter = ready();
		send(adapter, "/compact");
		send(adapter, "then this");
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/compact",
			"then this",
		]);
		expect(
			statuses(adapter, [
				status({ status: "compacting" }),
				boundary({ trigger: "manual", pre_tokens: 3000 }),
				localResult("compact"),
			]),
		).toEqual(["working", "working", "working"]);
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"then this",
		]);
		expect(
			statuses(adapter, [
				echo("then this", "u-then"),
				assistantLine("msg_t", [{ type: "text", text: "Done." }]),
				result(),
			]),
		).toEqual(["working", "working", "idle"]);
		expect(outline(adapter)).toEqual([
			"compaction: manual 3000 -> undefined",
			"command: /compact",
			"turn-end completed",
			"user(person): then this",
			"assistant",
			"turn-end completed",
		]);
	});

	it("answers only what a turn took in: a command written during a turn waits for a result of its own, as words written after it join the turn (measured)", () => {
		const adapter = ready();
		send(adapter, "go");
		adapter.received(echo("go", "u-go"));
		adapter.received(
			assistantLine("msg_g", [{ type: "text", text: "Counting." }]),
		);
		// Both written during the turn; the CLI runs the command once the
		// turn has ended, and the words join the turn first (2.1.336, a
		// turn calling Bash, both with priority next).
		send(adapter, "/cost");
		send(adapter, "meanwhile");
		expect(
			statuses(adapter, [
				echo("meanwhile", "u-mean"),
				result({ num_turns: 2 }),
			]),
		).toEqual(["working", "working"]);
		// "/cost" is not passed over, nor said: it waits behind the turn.
		expect(adapter.transcript.dropped).toEqual([]);
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/cost",
		]);
		expect(
			statuses(adapter, [localResult("cost", "Estimated cost: $0.0018")]),
		).toEqual(["idle"]);
		expect(adapter.transcript.sending).toEqual([]);
		expect(outline(adapter)).toEqual([
			"user(person): go",
			"assistant",
			"user(person): meanwhile",
			"turn-end completed",
			"command: /cost -> Estimated cost: $0.0018",
			"turn-end completed",
		]);
		expect(answers(adapter)).toEqual([["sent:1", "sent:3"], ["sent:2"]]);
	});

	it("answers a command the model runs (a prompt of the person's own) by the turn that took its echo, idle or written during a turn (measured)", () => {
		// 2.1.336: a ~/.claude/commands prompt is echoed as its
		// <command-message>, and its result says num_turns 1.
		const hello =
			"<command-message>hello</command-message>\n<command-name>/hello</command-name>";
		const adapter = ready();
		send(adapter, "/hello");
		adapter.received(echo(hello, "u-h1"));
		adapter.received(result({ num_turns: 1, result: "banana" }));
		send(adapter, "count");
		adapter.received(echo("count", "u-c"));
		send(adapter, "/hello");
		adapter.received(result({ num_turns: 1 }));
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/hello",
		]);
		adapter.received(echo(hello, "u-h2"));
		adapter.received(result({ num_turns: 1, result: "banana" }));
		expect(adapter.transcript.sending).toEqual([]);
		expect(answers(adapter)).toEqual([["sent:1"], ["sent:2"], ["sent:3"]]);
	});

	it("answers a command waiting by a turn's end that names it (local_command) or says num_turns 0 — never by one the model ran, nor one without num_turns", () => {
		const ended = (fields: Record<string, unknown>) => {
			const adapter = ready();
			send(adapter, "/compact");
			const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				adapter.received(result(fields));
			} finally {
				warned.mockRestore();
			}
			return {
				answers: answers(adapter),
				notices: adapter.transcript.entries.flatMap((each) =>
					each.kind === "notice"
						? [`${each.level}: ${noticeAccount(each)}`]
						: [],
				),
			};
		};
		expect(ended({ local_command: "compact", num_turns: 0 })).toEqual({
			answers: [["sent:1"]],
			notices: [],
		});
		// A CLI that names no local command, and says no model was asked.
		expect(ended({ num_turns: 0 })).toEqual({
			answers: [["sent:1"]],
			notices: [],
		});
		// The model's turn did not take it: written with nothing ahead, it
		// is overdue (\`sayOverdue\`).
		expect(ended({ num_turns: 1 })).toEqual({
			answers: [[]],
			notices: [
				expect.stringMatching(
					/^warning: claude .* ended a turn without taking sent:1 \("\/compact"\), next in line/u,
				),
			],
		});
		// Unseen: no num_turns (undefined leaves the field out). Said, and no
		// command guessed at.
		expect(ended({ num_turns: undefined })).toEqual({
			answers: [[]],
			notices: [
				expect.stringMatching(
					/^warning: claude .* ended a turn without saying num_turns/u,
				),
				expect.stringMatching(
					/^warning: claude .* ended a turn without taking sent:1 \("\/compact"\), next in line/u,
				),
			],
		});
		// A name nothing waiting invokes: said, and it answers none.
		expect(ended({ local_command: "cost", num_turns: 0 })).toEqual({
			answers: [[]],
			notices: [
				expect.stringMatching(
					/^error: claude .* ended a local command, \/cost, that no command DevHub wrote and is waiting on invokes \(waiting: sent:1 "\/compact"\)/u,
				),
				expect.stringMatching(
					/^warning: claude .* ended a turn without taking sent:1 \("\/compact"\), next in line/u,
				),
			],
		});
	});

	it("says each result without num_turns on the log and once as a notice; one that names its local command is answered by that name", () => {
		const adapter = ready();
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		let logged: string[];
		try {
			send(adapter, "hi");
			adapter.received(echo("hi", "u-1"));
			adapter.received(result({ num_turns: undefined }));
			send(adapter, "again");
			adapter.received(echo("again", "u-2"));
			adapter.received(result({ num_turns: undefined }));
			send(adapter, "/cost");
			adapter.received(
				result({
					num_turns: undefined,
					result: "",
					total_cost_usd: 0,
					local_command: "cost",
				}),
			);
		} finally {
			logged = warned.mock.calls.map((call) => String(call[0]));
			warned.mockRestore();
		}
		expect(logged).toEqual([
			expect.stringMatching(
				/^\[devhub\] claude .* ended a turn without saying num_turns: DevHub cannot tell a local command's end from the model's, and answers no command by it$/u,
			),
			expect.stringMatching(
				/^\[devhub\] claude .* ended a turn without saying num_turns: DevHub cannot tell a local command's end from the model's, and answers no command by it$/u,
			),
			expect.stringMatching(
				/^\[devhub\] claude .* ended a turn without saying num_turns: it names the local command \/cost, answered by that name alone$/u,
			),
		]);
		expect(
			adapter.transcript.entries.filter(
				(each) =>
					each.kind === "notice" &&
					noticeAccount(each).includes("without saying num_turns"),
			),
		).toHaveLength(1);
		expect(answers(adapter)).toEqual([["sent:1"], ["sent:2"], ["sent:3"]]);
	});

	it.each([
		["a rewind", () => rewindMark(entryId("user:u-1"), false)],
		["a resume", () => resumeMark(sessionId("other"))],
		["a restart", () => RESTART_MARK],
	])(
		"forgets a local command the stopped CLI ran on %s: the new CLI's result draws its own",
		(_how, mark) => {
			const adapter = ready();
			send(adapter, "hi");
			adapter.received(echo("hi", "u-1"));
			adapter.received(result());
			send(adapter, "/cost");
			adapter.received(
				assistantLine(
					"00000000-0000-4000-8000-0000000000e4",
					[{ type: "text", text: "Estimated cost: $0" }],
					null,
					{
						uuid: "u-usage",
						local_command_run: { command: "usage", args: "" },
						local_command_source:
							"<local-command-stdout>Estimated cost: $0</local-command-stdout>",
					},
				),
			);
			adapter.received(mark());
			adapter.received(init());
			send(adapter, "/cost");
			adapter.received(localResult("cost", "Estimated cost: $0"));
			expect(commandEntries(adapter).at(-1)).toMatchObject({
				id: "command:sent:3",
				line: "/cost",
				send: "sent:3",
			});
			expect(answers(adapter).at(-1)).toEqual(["sent:3"]);
		},
	);

	it.each([
		["a rewind", () => rewindMark(entryId("user:u-1"), false)],
		["a resume", () => resumeMark(sessionId("other"))],
		["a restart", () => RESTART_MARK],
	])(
		"knows nothing of the stopped CLI after %s: what it keeps of the new one is a new adapter's",
		(_how, mark) => {
			const adapter = ready();
			send(adapter, "hi");
			adapter.received(echo("hi", "u-1"));
			adapter.received(result());
			// The stopped CLI had words not taken, a prompt open, a turn being
			// stopped, a command it ran, and a usage limit said.
			send(adapter, "/cost");
			adapter.received(
				assistantLine(
					"00000000-0000-4000-8000-0000000000e5",
					[{ type: "text", text: "Estimated cost: $0" }],
					null,
					{
						uuid: "u-usage",
						local_command_run: { command: "usage", args: "" },
						local_command_source:
							"<local-command-stdout>Estimated cost: $0</local-command-stdout>",
					},
				),
			);
			send(adapter, "more");
			adapter.received(
				canUseTool("perm-1", { tool_name: "Bash", input: { command: "ls" } }),
			);
			perform(adapter, { kind: "interrupt" });
			adapter.received(mark());
			adapter.received(init());
			const scope = (one: ClaudeAdapter): unknown => {
				const { cli } = one as unknown as {
					readonly cli: { readonly open: OpenRequests<never> };
				};
				return { ...cli, open: heldOpen(cli.open) };
			};
			expect(scope(adapter)).toEqual(scope(ready()));
		},
	);

	it("says a send overdue once, on the log and as a notice, however many turns' ends pass it by", () => {
		const adapter = ready();
		send(adapter, "go");
		adapter.received(echo("go", "u-1"));
		send(adapter, "/context");
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		let logged: string[];
		try {
			adapter.received(result());
			for (const [text, uuid] of [
				["more", "u-2"],
				["again", "u-3"],
				["and again", "u-4"],
			] as const) {
				send(adapter, text);
				adapter.received(echo(text, uuid));
				adapter.received(result());
			}
		} finally {
			logged = warned.mock.calls.map((call) => String(call[0]));
			warned.mockRestore();
		}
		expect(
			logged.filter((line) => line.includes("without taking sent:2")),
		).toHaveLength(1);
		expect(
			adapter.transcript.entries.filter(
				(each) =>
					each.kind === "notice" &&
					noticeAccount(each).includes("without taking sent:2"),
			),
		).toHaveLength(1);
	});

	it("says a result without num_turns again, once, under the CLI started again", () => {
		const adapter = ready();
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			send(adapter, "hi");
			adapter.received(echo("hi", "u-1"));
			adapter.received(result({ num_turns: undefined }));
			adapter.received(RESTART_MARK);
			adapter.received(init());
			send(adapter, "again");
			adapter.received(echo("again", "u-2"));
			adapter.received(result({ num_turns: undefined }));
			send(adapter, "and again");
			adapter.received(echo("and again", "u-3"));
			adapter.received(result({ num_turns: undefined }));
		} finally {
			warned.mockRestore();
		}
		expect(
			adapter.transcript.entries.filter(
				(each) =>
					each.kind === "notice" &&
					noticeAccount(each).includes("without saying num_turns"),
			),
		).toHaveLength(2);
	});

	it("says a command overdue by the new CLI's turns' ends alone after a restart", () => {
		const adapter = ready();
		send(adapter, "/cost");
		adapter.received(RESTART_MARK);
		adapter.received(init());
		send(adapter, "go");
		adapter.received(echo("go", "u-1"));
		// Written while that turn runs: next in line at its end, then overdue
		// at the end after.
		send(adapter, "/context");
		const overdue = () =>
			adapter.transcript.entries.filter(
				(each) =>
					each.kind === "notice" &&
					noticeAccount(each).includes("without taking"),
			);
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			adapter.received(result());
			expect(overdue()).toEqual([]);
			send(adapter, "more");
			adapter.received(echo("more", "u-2"));
			adapter.received(result());
		} finally {
			warned.mockRestore();
		}
		expect(overdue()).toEqual([
			expect.objectContaining({
				text: NOTICE_WORDS.overdue("Claude").text,
				detail: expect.stringMatching(/without taking sent:3 \("\/context"\)/u),
			}),
		]);
	});

	it("takes a command the CLI does not know, echoed as plain words, as the send it is, and answers it by the model's turn (measured: 2.1.336, /hi for a plugin's /myplug:hi)", () => {
		const adapter = ready();
		send(adapter, "/hi");
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		let logged: string[];
		try {
			adapter.received(echo("/hi", "u-hi"));
			adapter.received(result({ num_turns: 1, result: "Hi!" }));
		} finally {
			logged = warned.mock.calls.map((call) => String(call[0]));
			warned.mockRestore();
		}
		expect(logged).toEqual([]);
		expect(answers(adapter)).toEqual([["sent:1"]]);
		expect(adapter.transcript.sending).toEqual([]);
		expect(adapter.transcript.entries[0]).toMatchObject({
			kind: "user",
			text: "/hi",
			send: "sent:1",
		});
	});

	it("answers the command a local command's end names as it was written, not the oldest waiting: /reset for /reset, /cost whose account says it ran usage (measured)", () => {
		const adapter = ready();
		send(adapter, "/reset");
		send(adapter, "/cost");
		// 2.1.336: /cost's own account names usage; its result names cost.
		adapter.received(
			assistantLine(
				"00000000-0000-4000-8000-0000000000e2",
				[{ type: "text", text: "Estimated cost: $0.0015" }],
				null,
				{
					uuid: "u-usage",
					local_command_run: { command: "usage", args: "" },
					local_command_source:
						"<local-command-stdout>Estimated cost: $0.0015</local-command-stdout>",
				},
			),
		);
		adapter.received(localResult("cost", "Estimated cost: $0.0015"));
		adapter.received(localResult("reset"));
		expect(answers(adapter)).toEqual([["sent:2"], ["sent:1"]]);
		expect(commandEntries(adapter)).toEqual([
			expect.objectContaining({
				id: "command:u-usage",
				line: "/usage",
				send: "sent:2",
			}),
			expect.objectContaining({
				id: "command:sent:1",
				line: "/reset",
				send: "sent:1",
			}),
		]);
		expect(adapter.transcript.sending).toEqual([]);
	});

	it("takes a command's echo as the waiting command it names, never another by its place; one nothing waiting invokes is said", () => {
		const hello =
			"<command-message>hello</command-message>\n<command-name>/hello</command-name>";
		const adapter = ready();
		send(adapter, "/cost");
		send(adapter, "/hello");
		adapter.received(echo(hello, "u-h"));
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/cost",
		]);
		expect(commandEntries(adapter)).toEqual([
			expect.objectContaining({ line: "/hello", send: "sent:2" }),
		]);
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		let logged: string[];
		try {
			adapter.received(
				echo(
					"<command-message>other</command-message>\n<command-name>/other</command-name>",
					"u-o",
				),
			);
		} finally {
			logged = warned.mock.calls.map((call) => String(call[0]));
			warned.mockRestore();
		}
		expect(logged).toEqual([
			expect.stringMatching(
				/ran "\/other", which no command DevHub wrote and is waiting on invokes \(waiting: sent:1 "\/cost"\): taken as none of them$/u,
			),
		]);
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/cost",
		]);
	});

	it("steps past a second result for a turn that has ended with nothing waiting (seen in Workflow runs): no second turn's end", () => {
		const adapter = ready();
		send(adapter, "go");
		adapter.received(echo("go", "u-go"));
		adapter.received(result());
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			adapter.received(result());
		} finally {
			warned.mockRestore();
		}
		expect(answers(adapter)).toEqual([["sent:1"]]);
		expect(conversationStatus(adapter.transcript)).toBe("idle");
	});

	it("is never overdue in the queues measured: f7b, f7c, bashnext, a prompt command and /cost written with priority next, an interrupt and a refused request with words queued", () => {
		const hello =
			"<command-message>hello</command-message>\n<command-name>/hello</command-name>";
		const cost = localResult("cost", "Estimated cost: $0.0015");
		const overdue = (adapter: ClaudeAdapter) =>
			adapter.transcript.entries.filter(
				(each) =>
					each.kind === "notice" &&
					noticeAccount(each).includes("next in line"),
			);
		const run = (
			written: readonly string[],
			received: readonly string[],
		): ClaudeAdapter => {
			const adapter = ready();
			send(adapter, "go");
			adapter.received(echo("go", "u-go"));
			for (const text of written) send(adapter, text);
			for (const line of received) adapter.received(line);
			return adapter;
		};
		// f7b: words then /cost during a turn; the turn's end, the words'
		// own turn, then /cost's result.
		const f7b = run(
			["then mango", "/cost"],
			[
				result({ num_turns: 1 }),
				echo("then mango", "u-m"),
				result({ num_turns: 1 }),
				cost,
			],
		);
		expect(answers(f7b)).toEqual([["sent:1"], ["sent:2"], ["sent:3"]]);
		expect(overdue(f7b)).toEqual([]);
		// f7c: /cost then words; /cost's result comes first.
		const f7c = run(
			["/cost", "then mango"],
			[
				result({ num_turns: 1 }),
				cost,
				echo("then mango", "u-m"),
				result({ num_turns: 1 }),
			],
		);
		expect(answers(f7c)).toEqual([["sent:1"], ["sent:2"], ["sent:3"]]);
		expect(overdue(f7c)).toEqual([]);
		// bashnext: the words join the running turn; /cost after it.
		const bashnext = run(
			["/cost", "then mango"],
			[echo("then mango", "u-m"), result({ num_turns: 2 }), cost],
		);
		expect(answers(bashnext)).toEqual([["sent:1", "sent:3"], ["sent:2"]]);
		expect(overdue(bashnext)).toEqual([]);
		// /cost and a prompt command with priority next: neither joins the
		// turn; /cost's result, then the prompt's own turn.
		const customnext = run(
			["/cost", "/hello"],
			[result({ num_turns: 2 }), cost, echo(hello, "u-h"), result()],
		);
		expect(answers(customnext)).toEqual([["sent:1"], ["sent:2"], ["sent:3"]]);
		expect(overdue(customnext)).toEqual([]);
		// Words queued, the turn interrupted: the words take the next turn.
		const interrupted = run(
			["then mango"],
			[
				result({ subtype: "error_during_execution", is_error: true }),
				echo("then mango", "u-m"),
				result(),
			],
		);
		expect(answers(interrupted)).toEqual([["sent:1"], ["sent:2"]]);
		expect(overdue(interrupted)).toEqual([]);
		// The API refused the request (400): the queued words go on anyway.
		const refused = run(
			["then mango"],
			[
				result({ is_error: true, result: "Prompt is too long" }),
				echo("then mango", "u-m"),
				result({ is_error: true, result: "Prompt is too long" }),
			],
		);
		expect(answers(refused)).toEqual([["sent:1"], ["sent:2"]]);
		expect(overdue(refused)).toEqual([]);
	});

	it("says a command written during a turn overdue once a turn has ended since it was next in line, and it still waits", () => {
		const adapter = ready();
		send(adapter, "go");
		adapter.received(echo("go", "u-go"));
		send(adapter, "/cost");
		adapter.received(result({ num_turns: 1 }));
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		let logged: string[];
		try {
			// A turn the model ran, and not /cost's: /cost was next in line.
			adapter.received(result({ num_turns: 1 }));
			adapter.received(result({ num_turns: 1 }));
		} finally {
			logged = warned.mock.calls.map((call) => String(call[0]));
			warned.mockRestore();
		}
		expect(logged).toEqual([
			expect.stringMatching(
				/ended a turn without taking sent:2 \("\/cost"\), next in line/u,
			),
		]);
		expect(adapter.transcript.sending.map((each) => each.text)).toEqual([
			"/cost",
		]);
	});

	it("replays the same way from the journal", () => {
		const live = ready();
		const written: string[] = [];
		const received = [
			status({ status: "compacting" }),
			boundary({ trigger: "manual", pre_tokens: 1000 }),
			localResult("compact"),
		];
		written.push(
			...perform(live, {
				kind: "send",
				text: "/compact",
				images: [],
				origin: "person",
			}),
		);
		for (const line of received) live.received(line);
		const replayed = ready();
		for (const line of written) replayed.sent(line);
		for (const line of received) replayed.received(line);
		expect(replayed.transcript).toEqual(live.transcript);
	});
});

// Whom DevHub wrote a message for survives a
// resume, by the uuid it gave the message, which the session file keeps.
describe("a resumed session's messages of DevHub's", () => {
	it("say whom DevHub wrote them for, by the uuid the session file keeps; any other is the person's", () => {
		const writer = new ClaudeAdapter("boot");
		writer.received(init());
		const [line] = perform(writer, {
			kind: "send",
			text: "[リーダー] 要約",
			images: [],
			origin: "fork-summary",
		});
		const uuid = (JSON.parse(line!) as { uuid: string }).uuid;
		expect(uuid).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
		);
		// The session file, as the CLI keeps it: the uuid, not DevHub's key.
		const file = [
			{
				type: "user",
				uuid,
				parentUuid: null,
				message: { role: "user", content: "[リーダー] 要約" },
			},
			{
				type: "user",
				uuid: "0f6d2c1e-1111-4222-8333-444455556666",
				parentUuid: uuid,
				message: { role: "user", content: "今日の優先度は？" },
			},
		]
			.map((record) =>
				JSON.stringify({ isSidechain: false, sessionId: "s1", ...record }),
			)
			.join("\n");
		const resumed = new ClaudeAdapter("boot");
		for (const history of claudeHistoryLines(sessionId("s1"), file))
			resumed.received(history);
		expect(
			resumed.transcript.entries.flatMap((each) =>
				each.kind === "user" ? [[each.text, each.origin]] : [],
			),
		).toEqual([
			["[リーダー] 要約", "fork-summary"],
			["今日の優先度は？", "person"],
		]);
	});

	it("say a group chat's catch-up was the group's (docs/group-chat.md)", () => {
		const writer = new ClaudeAdapter("boot");
		writer.received(init());
		const [line] = perform(writer, {
			kind: "send",
			text: "[グループ #1–#2] 本文",
			images: [],
			origin: "group",
		});
		const uuid = (JSON.parse(line!) as { uuid: string }).uuid;
		const file = JSON.stringify({
			isSidechain: false,
			sessionId: "s1",
			type: "user",
			uuid,
			parentUuid: null,
			message: { role: "user", content: "[グループ #1–#2] 本文" },
		});
		const resumed = new ClaudeAdapter("boot");
		for (const history of claudeHistoryLines(sessionId("s1"), file))
			resumed.received(history);
		expect(
			resumed.transcript.entries.flatMap((each) =>
				each.kind === "user" ? [each.origin] : [],
			),
		).toEqual(["group"]);
	});
});
