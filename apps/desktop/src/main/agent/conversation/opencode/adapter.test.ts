/**
 * The OpenCode adapter, driven by what `opencode acp` 1.19.6 really printed
 * (`./fixtures/`, captured without an account) and, for what only an account
 * shows, by lines written from the ACP specification — each such test says so.
 */

import { sessionId, type SessionId } from "../../../../model/ids.js";
import { OpenRequests } from "../openRequests.js";
import { heldOpen } from "../openRequests.testKit.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	entryId,
	type ToolEntry,
	type TranscriptEntry,
} from "../../../../model/conversation.js";
import { RESTART_MARK, resumeMark, rewindMark } from "../journalMarks.js";
import { OPENCODE_FORK_ARG } from "../sessionArgs.js";
import { AcpAdapter } from "../acp/adapter.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";

const CWD = "/home/user/project";

interface Crossed {
	readonly dir: "in" | "out";
	readonly line: string;
}

function capture(name: string): readonly Crossed[] {
	return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Crossed);
}

function adapter(resumeSessionId?: SessionId): AcpAdapter {
	return new AcpAdapter({
		clientVersion: "0.1.0",
		cwd: CWD,
		resumeSessionId,
		kind: "opencode",
	});
}

/** Feed a capture through, as a replay of the journal and `in.log` does. */
function replay(
	target: AcpAdapter,
	lines: readonly Crossed[],
	until?: (crossed: Crossed) => boolean,
): void {
	for (const crossed of lines) {
		if (until?.(crossed) === true) return;
		if (crossed.dir === "in") target.sent(crossed.line);
		else target.received(crossed.line);
	}
}

/** A captured answer, put to the call `request` (a line DevHub wrote) made. */
function answering(request: string, answer: string): string {
	const message = JSON.parse(answer) as { id: number };
	message.id = (JSON.parse(request) as { id: number }).id;
	return JSON.stringify(message);
}

/**
 * Hold a conversation with the adapter along a capture: each line DevHub
 * wrote there is taken from what the adapter itself wrote (`queued`: its
 * replies, and what the test encoded), checked to be the same call, and
 * handed back through `sent`; each line the CLI printed is received, a reply
 * put to the id the adapter's own call had.
 */
function converse(
	target: AcpAdapter,
	lines: readonly Crossed[],
	queued: string[],
): void {
	const ids = new Map<number, number>();
	for (const crossed of lines) {
		const message = JSON.parse(crossed.line) as {
			id?: number;
			method?: string;
		};
		if (crossed.dir === "in") {
			const ours = queued.shift();
			expect(ours, `DevHub to write ${message.method}`).toBeDefined();
			const written = JSON.parse(ours!) as { id?: number; method?: string };
			expect(written.method).toBe(message.method);
			if (message.id !== undefined && written.id !== undefined)
				ids.set(message.id, written.id);
			target.sent(ours!);
			continue;
		}
		const line =
			message.method === undefined && message.id !== undefined
				? JSON.stringify({ ...message, id: ids.get(message.id) ?? message.id })
				: crossed.line;
		queued.push(...target.received(line).replies);
	}
}

function users(entries: readonly TranscriptEntry[]) {
	return entries.flatMap((entry) => (entry.kind === "user" ? [entry] : []));
}

/** Where the last prompt DevHub wrote is in a capture. */
function lastPrompt(lines: readonly Crossed[]): number {
	let at = -1;
	lines.forEach((each, index) => {
		if (each.dir === "in" && each.line.includes('"method":"session/prompt"'))
			at = index;
	});
	return at;
}

/** The session of `rewind.capture.ndjson`, and the first reply of its second turn. */
const REWOUND_SESSION = "ses_df906bfe6ffebZDh5KFJeuhI23";
const SECOND_REPLY = "msg_206f96df7001KzOrYsViZBcRDf";

function kinds(entries: readonly TranscriptEntry[]): string[] {
	return entries.map((entry) => entry.kind);
}

function tools(entries: readonly TranscriptEntry[]): ToolEntry[] {
	return entries.filter((entry): entry is ToolEntry => entry.kind === "tool");
}

describe("the OpenCode adapter, against captures of opencode acp 1.19.6", () => {
	it("greets with initialize, offering neither files nor terminals", () => {
		const [line] = adapter().opening();
		const greeting = JSON.parse(line!) as {
			method: string;
			params: { protocolVersion: number; clientCapabilities: unknown };
		};
		expect(greeting.method).toBe("initialize");
		expect(greeting.params.protocolVersion).toBe(1);
		expect(greeting.params.clientCapabilities).toEqual({
			fs: { readTextFile: false, writeTextFile: false },
			terminal: false,
		});
	});

	it("opens a new session once the CLI has answered the greeting", () => {
		const target = adapter();
		const lines = capture("turn.capture.ndjson");
		target.sent(target.opening()[0]!);
		const step = target.received(lines[1]!.line);
		const reply = JSON.parse(step.replies[0]!) as {
			method: string;
			params: { cwd: string };
		};
		expect(reply.method).toBe("session/new");
		expect(reply.params.cwd).toBe(CWD);
		expect(target.transcript.session.agentVersion).toBe("1.19.6");
	});

	it("reads the session's model, mode and commands, and is ready", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/prompt"'),
		);
		const { session, state } = target.transcript;
		expect(state).toEqual({ phase: "ready", turn: "none" });
		expect(session.sessionId).toBe("ses_df9964c17ffeaQXoS1TGVlpFAE");
		expect(session.model.current).toBe("opencode/big-pickle");
		expect(session.model.choices.length).toBeGreaterThan(1);
		expect(session.mode.current).toBe("build");
		expect(session.mode.choices.map((choice) => choice.id)).toContain("plan");
		expect(session.canRewind).toBe(true);
		expect(
			session.commands.map((command) => [command.name, command.route]),
		).toEqual([
			["resume", "resume"],
			["restart", "restart"],
			["goal", "goal"],
		]);
		// OpenCode's own, once it lists them, come first and are sent as words.
		const listed = adapter();
		replay(listed, capture("rewind.capture.ndjson"));
		expect(
			listed.transcript.session.commands.map((command) => [
				command.name,
				command.route,
			]),
		).toEqual([
			["customize-opencode", "message"],
			["init", "message"],
			["review", "message"],
			["resume", "resume"],
			["restart", "restart"],
			["goal", "goal"],
		]);
	});

	it("offers a rewind to the first message at once, and to a later one once a reply to it is named", () => {
		const target = adapter();
		const lines = capture("rewind.capture.ndjson");
		const second = lastPrompt(lines);
		replay(target, lines.slice(0, second + 1));
		expect(
			users(target.transcript.entries).map((each) => each.rewindable),
		).toEqual([true, false]);
		replay(target, lines.slice(second + 1));
		const [first, later] = users(target.transcript.entries);
		expect(later?.rewindable).toBe(true);
		expect(target.rewind(later!.id)).toEqual({
			kind: "restart",
			session: [OPENCODE_FORK_ARG, REWOUND_SESSION, `reply:${SECOND_REPLY}`],
			mark: [rewindMark(later!.id, false)],
		});
		expect(target.rewind(first!.id)).toEqual({
			kind: "restart",
			session: [],
			mark: [rewindMark(first!.id, true)],
		});
	});

	it("rewinds onto the fork the host made, which holds only what came before", () => {
		const target = adapter();
		replay(target, capture("rewind.capture.ndjson"));
		const [first, later] = users(target.transcript.entries);
		const plan = target.rewind(later!.id);
		expect(plan.kind).toBe("restart");
		const queued = [
			...target.received(plan.kind === "restart" ? plan.mark[0]! : "").replies,
		];
		expect(target.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		// Nothing is dropped until the fork is known.
		expect(users(target.transcript.entries)).toHaveLength(2);
		const fork = capture("rewind-fork.capture.ndjson");
		const asked = fork.findIndex((each) =>
			each.line.includes('"method":"session/prompt"'),
		);
		converse(target, fork.slice(0, asked), queued);
		const forked = "ses_df90626a4ffeZH83cFhqv2ECcb";
		expect(target.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(target.transcript.session.sessionId).toBe(forked);
		expect(users(target.transcript.entries).map((each) => each.id)).toEqual([
			first!.id,
		]);
		// The CLI went on with the fork, not loaded it: nothing replayed twice.
		const written = fork
			.filter((each) => each.dir === "in")
			.map((each) => JSON.parse(each.line) as { method: string });
		expect(written.map((each) => each.method)).toContain("session/resume");
		queued.push(
			...target.encode({
				kind: "send",
				text: "List every word you have replied with in this conversation, one line.",
				images: [],
				origin: "person",
			}),
		);
		converse(target, fork.slice(asked), queued);
		const { entries } = target.transcript;
		expect(entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "completed",
		});
		const said = entries.flatMap((entry) =>
			entry.kind === "assistant" && entry.blocks[0]?.kind === "text"
				? [entry.blocks[0].markdown]
				: [],
		);
		expect(said.at(-1)).toBe("ONE");
	});

	it("takes nothing back when the fork failed, saying why, and goes on with the session", () => {
		const target = adapter();
		replay(target, capture("rewind.capture.ndjson"));
		const [, later] = users(target.transcript.entries);
		const plan = target.rewind(later!.id);
		const queued = [
			...target.received(plan.kind === "restart" ? plan.mark[0]! : "").replies,
		];
		converse(target, capture("rewind-fork-failed.capture.ndjson"), queued);
		const { entries, session, state } = target.transcript;
		expect(state).toEqual({ phase: "ready", turn: "none" });
		expect(session.sessionId).toBe(REWOUND_SESSION);
		expect(users(entries)).toHaveLength(2);
		expect(entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "warning",
			text: NOTICE_WORDS.rewindFailed("OpenCode").text,
			detail: expect.stringContaining(
				"OpenCode did not say which message of the session the reply answered",
			),
		});
	});

	it("rewinds to the first message by beginning a new session", () => {
		const target = adapter();
		replay(target, capture("rewind.capture.ndjson"));
		const [first] = users(target.transcript.entries);
		const plan = target.rewind(first!.id);
		const step = target.received(plan.kind === "restart" ? plan.mark[0]! : "");
		expect(users(target.transcript.entries)).toEqual([]);
		target.sent(step.replies[0]!);
		const greeting = capture("turn.capture.ndjson")[1]!.line;
		const opened = target.received(answering(step.replies[0]!, greeting));
		expect(JSON.parse(opened.replies[0]!)).toMatchObject({
			method: "session/new",
			params: { cwd: CWD },
		});
	});

	it("refuses a rewind while a turn runs", () => {
		const target = adapter();
		const lines = capture("rewind.capture.ndjson");
		const second = lastPrompt(lines);
		replay(target, lines.slice(0, second + 1));
		const [first] = users(target.transcript.entries);
		expect(() => target.rewind(first!.id)).toThrow(/not idle/);
	});

	it("draws a whole session: words, thinking, a refused command, a cancelled turn", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/load"'),
		);
		const { entries, state, requests } = target.transcript;
		expect(state).toEqual({ phase: "ready", turn: "none" });
		expect(requests).toEqual([]);
		const ends = entries.flatMap((entry) =>
			entry.kind === "turn-end" ? [entry.outcome] : [],
		);
		expect(ends).toEqual(["completed", "completed", "interrupted"]);
		expect(entries.filter((entry) => entry.kind === "user")).toHaveLength(3);
		const [command] = tools(entries);
		expect(command?.status).toBe("denied");
		expect(command?.title).toBe("ls");
		const thinking = entries.find(
			(entry) =>
				entry.kind === "assistant" && entry.blocks[0]?.kind === "thinking",
		);
		expect(thinking).toMatchObject({ streaming: false });
		expect(
			entries.every((entry) => entry.kind !== "assistant" || !entry.streaming),
		).toBe(true);
	});

	it("asks the person about a command, with OpenCode's three choices", () => {
		const target = adapter();
		replay(
			target,
			capture("turn.capture.ndjson"),
			(each) => each.dir === "in" && each.line.includes('"optionId":"reject"'),
		);
		const [request] = target.transcript.requests;
		expect(request?.subject).toEqual({
			kind: "command",
			command: "ls",
			cwd: CWD,
			reason: undefined,
		});
		expect(request?.choices.map((choice) => [choice.id, choice.tone])).toEqual([
			["once", "allow"],
			["always", "allow"],
			["reject", "deny"],
		]);
		expect(request?.entry).toBe(entryId("tool/chatcmpl-tool-8340a03a2549b7a4"));
		expect(target.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});

		const [answer] = target.encode({
			kind: "answer",
			request: request!.id,
			answer: { kind: "choice", choiceId: "once", text: undefined },
		});
		expect(JSON.parse(answer!)).toEqual({
			jsonrpc: "2.0",
			id: 0,
			result: { outcome: { outcome: "selected", optionId: "once" } },
		});
	});

	it("shows an edit's permission as the change it would make", () => {
		const target = adapter();
		replay(
			target,
			capture("allow.capture.ndjson"),
			(each) => each.dir === "in" && each.line.includes('"id":1,"result"'),
		);
		const [request] = target.transcript.requests;
		expect(request?.subject.kind).toBe("file-change");
		if (request?.subject.kind !== "file-change") return;
		expect(request.subject.files[0]?.path).toBe("/home/user/project/a.txt");
		expect(request.subject.files[0]?.unifiedDiff).toContain("+world");
	});

	it("draws allowed calls with their output and the change made", () => {
		const target = adapter();
		replay(target, capture("allow.capture.ndjson"));
		const [command, read, edit] = tools(target.transcript.entries);
		expect(command?.status).toBe("succeeded");
		expect(command?.output).toEqual([
			{
				kind: "command",
				exitCode: 0,
				output: "hello\n",
				stderr: undefined,
				interrupted: false,
			},
		]);
		expect(read?.tool).toBe("read");
		expect(read?.input).toEqual({ filePath: "/home/user/project/a.txt" });
		expect(edit?.status).toBe("succeeded");
		expect(edit?.change?.[0]?.unifiedDiff).toContain("+world");
	});

	it("refuses the file write it never offered", () => {
		const target = adapter();
		const lines = capture("allow.capture.ndjson");
		replay(target, lines, (each) =>
			each.line.includes('"method":"fs/write_text_file"'),
		);
		const ask = lines.find((each) =>
			each.line.includes('"method":"fs/write_text_file"'),
		)!;
		const step = target.received(ask.line);
		expect(JSON.parse(step.replies[0]!)).toMatchObject({
			id: 2,
			error: { code: -32601 },
		});
	});

	it("keeps the context and cost the CLI reports", () => {
		const target = adapter();
		replay(target, capture("allow.capture.ndjson"));
		expect(target.transcript.usage).toMatchObject({
			contextTokens: 8568,
			contextWindow: 200000,
			costUsd: 0,
		});
	});

	it("writes a prompt, and sends cancel only while a turn runs", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/prompt"'),
		);
		expect(target.encode({ kind: "interrupt" })).toEqual([]);
		const [prompt] = target.encode({
			kind: "send",
			text: "hello",
			images: [],
			origin: "person",
		});
		expect(JSON.parse(prompt!)).toMatchObject({
			method: "session/prompt",
			params: {
				sessionId: "ses_df9964c17ffeaQXoS1TGVlpFAE",
				prompt: [{ type: "text", text: "hello" }],
			},
		});
		target.sent(prompt!);
		expect(target.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
		const [cancel] = target.encode({ kind: "interrupt" });
		expect(JSON.parse(cancel!)).toEqual({
			jsonrpc: "2.0",
			method: "session/cancel",
			params: { sessionId: "ses_df9964c17ffeaQXoS1TGVlpFAE" },
		});
		// The CLI answers a cancel with the prompt's end alone.
		target.sent(cancel!);
		expect(target.transcript.asked).toEqual([{ control: "stop" }]);
		target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: (JSON.parse(prompt!) as { id: number }).id,
				result: { stopReason: "cancelled" },
			}),
		);
		expect(target.transcript.asked).toEqual([]);
	});

	it("asks for a setting until the CLI has answered, and leaves its value until then", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/prompt"'),
		);
		const before = target.transcript.session.mode.current;
		const { replies } = target.configure("mode", "plan");
		target.sent(replies[0]!);
		expect(target.transcript.asked).toEqual([{ control: "mode" }]);
		expect(target.transcript.session.mode.current).toBe(before);
		target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: (JSON.parse(replies[0]!) as { id: number }).id,
				error: { code: -32600, message: "not now" },
			}),
		);
		expect(target.transcript.asked).toEqual([]);
		expect(target.transcript.session.mode.current).toBe(before);
	});

	it("sets the model with session/set_config_option and the mode with session/set_mode", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/prompt"'),
		);
		const model = target.configure("model", "opencode/beam-free");
		expect(JSON.parse(model.replies[0]!)).toMatchObject({
			method: "session/set_config_option",
			params: { configId: "model", value: "opencode/beam-free" },
		});
		const mode = target.configure("mode", "plan");
		expect(JSON.parse(mode.replies[0]!)).toMatchObject({
			method: "session/set_mode",
			params: { modeId: "plan" },
		});
		expect(() => target.configure("model", "nobody/nothing")).toThrow();
	});

	it("takes the mode once the CLI has answered session/set_mode", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/load"'),
		);
		expect(target.transcript.session.mode.current).toBe("plan");
	});

	it.each([
		[
			"a restart, a permission open",
			(): AcpAdapter => {
				const target = adapter();
				replay(target, capture("allow.capture.ndjson"), (each) =>
					each.line.includes('"method":"session/request_permission"'),
				);
				return target;
			},
			(target: AcpAdapter) => target.restart(),
		],
		[
			"a rewind, a mode asked for and not answered",
			(): AcpAdapter => {
				const target = adapter();
				replay(target, capture("rewind.capture.ndjson"));
				for (const line of target.configure("mode", "plan").replies)
					target.sent(line);
				return target;
			},
			(target: AcpAdapter) =>
				target.rewind(users(target.transcript.entries)[0]!.id),
		],
	])(
		"knows nothing of the stopped CLI after %s: what it keeps of the new one is a new adapter's",
		(_how, before, plan) => {
			// What a scope holds, keys aside: the calls' ids count on across
			// CLIs (the conversation's), what they are does not.
			const shape = (target: AcpAdapter): unknown =>
				Object.fromEntries(
					Object.entries((target as unknown as { cli: object }).cli).map(
						([key, value]) => [
							key,
							value instanceof OpenRequests
								? heldOpen(value)
								: value instanceof Map
									? [...value.values()]
									: value,
						],
					),
				);
			const fresh = adapter();
			for (const line of fresh.opening()) fresh.sent(line);
			const target = before();
			expect(shape(target)).not.toEqual(shape(fresh));
			const step = plan(target);
			if (step.kind !== "restart") throw new Error(`a ${step.kind}`);
			for (const line of target.received(step.mark[0]!).replies)
				target.sent(line);
			expect(shape(target)).toEqual(shape(fresh));
		},
	);

	it("goes on with a session after a restart through session/resume, keeping the entries", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/load"'),
		);
		const before = target.transcript.entries.length;
		expect(target.restart().mark).toEqual([RESTART_MARK]);
		const step = target.received(RESTART_MARK);
		expect(target.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		expect(JSON.parse(step.replies[0]!)).toMatchObject({
			method: "initialize",
		});
		target.sent(step.replies[0]!);
		const resume = capture("resume.capture.ndjson");
		const greeted = target.received(
			answering(step.replies[0]!, resume[1]!.line),
		);
		expect(JSON.parse(greeted.replies[0]!)).toMatchObject({
			method: "session/resume",
			params: { sessionId: "ses_df9964c17ffeaQXoS1TGVlpFAE", cwd: CWD },
		});
		target.sent(greeted.replies[0]!);
		// The resumed session's answer, with its id put to this one's call.
		target.received(answering(greeted.replies[0]!, resume[3]!.line));
		expect(target.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(target.transcript.entries.length).toBeGreaterThan(before);
		expect(kinds(target.transcript.entries)).toContain("turn-end");
	});

	it("draws a resumed session from session/load's replay", () => {
		const target = adapter(sessionId("ses_df9964c17ffeaQXoS1TGVlpFAE"));
		const lines = capture("turn.capture.ndjson");
		target.sent(target.opening()[0]!);
		const step = target.received(lines[1]!.line);
		const load = JSON.parse(step.replies[0]!) as { id: number };
		expect(load).toMatchObject({
			method: "session/load",
			params: { sessionId: "ses_df9964c17ffeaQXoS1TGVlpFAE" },
		});
		target.sent(step.replies[0]!);
		const at = lines.findIndex((each) =>
			each.line.includes('"method":"session/load"'),
		);
		for (const crossed of lines.slice(at + 1)) {
			if (crossed.dir !== "out") continue;
			const message = JSON.parse(crossed.line) as { id?: number };
			if (message.id !== undefined) message.id = load.id;
			target.received(JSON.stringify(message));
		}
		const { entries, state } = target.transcript;
		expect(state).toEqual({ phase: "ready", turn: "none" });
		expect(entries.filter((entry) => entry.kind === "user")).toHaveLength(3);
		expect(tools(entries)).toHaveLength(1);
		expect(
			entries.every((entry) => entry.kind !== "assistant" || !entry.streaming),
		).toBe(true);
	});

	it("leaves no call of a loaded session running: one its last turn never closed was interrupted", () => {
		const target = adapter(sessionId("ses_df9964c17ffeaQXoS1TGVlpFAE"));
		const lines = capture("turn.capture.ndjson");
		target.sent(target.opening()[0]!);
		const step = target.received(lines[1]!.line);
		const load = JSON.parse(step.replies[0]!) as { id: number };
		target.sent(step.replies[0]!);
		target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: {
					sessionId: "ses_df9964c17ffeaQXoS1TGVlpFAE",
					update: {
						sessionUpdate: "tool_call",
						toolCallId: "call_1",
						title: "bash",
						kind: "execute",
						status: "in_progress",
					},
				},
			}),
		);
		target.received(
			JSON.stringify({ jsonrpc: "2.0", id: load.id, result: {} }),
		);
		expect(tools(target.transcript.entries)).toMatchObject([
			{ status: "interrupted" },
		]);
	});

	it("switches to another session for /resume, and loads it", () => {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/load"'),
		);
		const plan = target.resumeSession(sessionId("ses_other"), []);
		expect(plan).toEqual({
			kind: "restart",
			session: [],
			mark: [resumeMark(sessionId("ses_other"))],
		});
		const step = target.received(resumeMark(sessionId("ses_other")));
		target.sent(step.replies[0]!);
		const greeted = target.received(
			answering(step.replies[0]!, capture("resume.capture.ndjson")[1]!.line),
		);
		expect(
			greeted.events.some((event) => event.type === "session-switched"),
		).toBe(true);
		expect(JSON.parse(greeted.replies[0]!)).toMatchObject({
			method: "session/load",
			params: { sessionId: "ses_other" },
		});
	});

	it("stops, saying why, when the session to go on with is gone", () => {
		const target = adapter(sessionId("ses_doesnotexist"));
		const lines = capture("missing.capture.ndjson");
		target.sent(target.opening()[0]!);
		const step = target.received(lines[1]!.line);
		target.sent(step.replies[0]!);
		target.received(lines[3]!.line);
		const { state } = target.transcript;
		expect(state.phase).toBe("broken");
		if (state.phase !== "broken") return;
		expect(state.failure.code).toBe("refused");
		expect(state.failure.detail).toContain("OpenCode service failure");
	});

	it("reads a line that is not JSON past, saying so once", () => {
		const target = adapter();
		target.received("not json");
		target.received("still not");
		expect(
			target.transcript.entries.filter((entry) => entry.kind === "notice"),
		).toHaveLength(1);
	});
});

describe("what only an account shows, read from the ACP specification", () => {
	function ready(): AcpAdapter {
		const target = adapter();
		replay(target, capture("turn.capture.ndjson"), (each) =>
			each.line.includes('"method":"session/prompt"'),
		);
		return target;
	}

	it("says how to sign in when the session cannot open for want of it", () => {
		const target = adapter();
		const lines = capture("turn.capture.ndjson");
		target.sent(target.opening()[0]!);
		const step = target.received(lines[1]!.line);
		target.sent(step.replies[0]!);
		// ACP's `auth_required` error (-32000).
		target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32000, message: "Authentication required" },
			}),
		);
		const { state } = target.transcript;
		expect(state.phase).toBe("broken");
		if (state.phase !== "broken") return;
		expect(state.failure.code).toBe("not_signed_in");
		expect(state.failure.detail).toContain("opencode auth login");
	});

	it("stops the conversation as not signed in when the provider refuses a turn for want of a sign-in, and a restart lifts it", () => {
		for (const error of [
			{ code: -32000, message: "Authentication required" },
			{ code: -32603, message: "Unauthorized: invalid API key" },
		]) {
			const target = ready();
			const [prompt] = target.encode({
				kind: "send",
				text: "hi",
				images: [],
				origin: "person",
			});
			target.sent(prompt!);
			const id = (JSON.parse(prompt!) as { id: number }).id;
			target.received(JSON.stringify({ jsonrpc: "2.0", id, error }));
			const { state } = target.transcript;
			expect(state).toMatchObject({
				phase: "broken",
				failure: {
					code: "not_signed_in",
					detail: expect.stringContaining("opencode auth login") as string,
				},
			});
			// The refused turn is over: nothing reads as running.
			expect(target.transcript.entries.at(-1)).toMatchObject({
				kind: "turn-end",
				outcome: "failed",
			});
			expect(target.restart().kind).toBe("restart");
		}
	});

	it("ends a turn the provider refused as failed, with its words", () => {
		const target = ready();
		const [prompt] = target.encode({
			kind: "send",
			text: "hi",
			images: [],
			origin: "person",
		});
		target.sent(prompt!);
		const id = (JSON.parse(prompt!) as { id: number }).id;
		target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id,
				error: { code: -32603, message: "Usage limit reached for OpenCode Go" },
			}),
		);
		const last = target.transcript.entries.at(-1);
		expect(last).toMatchObject({ kind: "turn-end", outcome: "failed" });
		expect(target.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("draws a plan", () => {
		const target = ready();
		target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: {
					sessionId: "ses_df9964c17ffeaQXoS1TGVlpFAE",
					update: {
						sessionUpdate: "plan",
						entries: [
							{ content: "Read", priority: "high", status: "completed" },
							{ content: "Write", priority: "high", status: "pending" },
						],
					},
				},
			}),
		);
		const last = target.transcript.entries.at(-1);
		expect(last).toMatchObject({
			kind: "assistant",
			blocks: [
				{
					kind: "plan",
					steps: [
						{ text: "Read", status: "completed" },
						{ text: "Write", status: "pending" },
					],
				},
			],
		});
	});
});
