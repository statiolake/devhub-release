import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConversationCommand } from "../protocolAdapter.js";
import { RESTART_MARK } from "../protocolAdapter.js";
import {
	WrittenSends,
	conservationProblems,
	sendAccount,
	seeded,
	foldOf,
	BareFold,
	ledgerProblems,
} from "../conservation.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { SendLedger } from "../../../../model/sendLedger.js";
import { noticeAccount } from "../noticeAccount.testKit.js";

const SESSION = "00000000-0000-4000-8000-000000000009";
const json = (value: unknown) => JSON.stringify(value);

const INIT = json({
	type: "system",
	subtype: "init",
	session_id: SESSION,
	cwd: "/home/testuser/project",
	model: "claude-sonnet-5",
	permissionMode: "default",
	slash_commands: ["compact", "cost"],
	claude_code_version: "2.1.0",
});

const RESULT = json({
	type: "result",
	num_turns: 1,
	subtype: "success",
	is_error: false,
	duration_ms: 100,
	result: "done",
	session_id: SESSION,
	total_cost_usd: 0.5,
	usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 },
});

const echo = (text: string, uuid: string) =>
	json({
		type: "user",
		message: { role: "user", content: text },
		parent_tool_use_id: null,
		session_id: SESSION,
		uuid,
	});

type Line = { readonly side: "sent" | "received"; readonly line: string };

/** A conversation driven at random, every line kept for a replay. */
class Walk {
	readonly adapter = new ClaudeAdapter("walk");
	readonly bare = new BareFold();
	readonly lines: Line[] = [];
	readonly written = new WrittenSends();
	#uuids = 0;

	constructor() {
		this.received(INIT);
	}

	sent(line: string): void {
		this.lines.push({ side: "sent", line });
		this.bare.take(this.adapter.sent(line));
		this.written.see(this.adapter.transcript);
	}

	received(line: string): void {
		this.lines.push({ side: "received", line });
		const step = this.adapter.received(line);
		this.bare.take(step);
		for (const reply of step.replies) this.sent(reply);
	}

	perform(command: ConversationCommand): void {
		const { state } = this.adapter.transcript;
		if (state.phase !== "ready" || state.turn === "rewinding") return;
		for (const line of this.adapter.encode(command)) this.sent(line);
	}

	uuid(): string {
		this.#uuids += 1;
		return `00000000-0000-4000-8000-${String(this.#uuids).padStart(12, "0")}`;
	}

	/** A CLI started again (Restart session, a rewind, a resume), greeted and up. */
	startedAgain(mark: string): void {
		const before = this.lines.length;
		this.received(mark);
		const greeting = this.lines
			.slice(before)
			.find(
				(each) => each.side === "sent" && each.line.includes('"initialize"'),
			);
		if (greeting === undefined) return;
		const { request_id } = JSON.parse(greeting.line) as {
			request_id: string;
		};
		this.received(
			json({
				type: "control_response",
				response: {
					subtype: "success",
					request_id,
					response: { commands: [], models: [] },
				},
			}),
		);
		this.received(INIT);
	}

	problems(): string[] {
		return [
			...conservationProblems(this.adapter.transcript, this.written.ids),
			...this.written.reused.map((id) => `${id} was written again`),
			...ledgerProblems(foldOf(this.adapter)),
			...this.bare.problems(foldOf(this.adapter)),
		];
	}
}

const TEXTS = ["go on", "look", "go on"];
const COMMANDS = ["/compact", "/cost"];

function step(walk: Walk, random: () => number): void {
	const pick = random();
	const at = (list: readonly string[]) =>
		list[Math.floor(random() * list.length)]!;
	if (pick < 0.25) {
		const injected = random() < 0.5;
		walk.perform({
			kind: "send",
			text: at(TEXTS),
			images: [],
			origin: injected ? "injection" : "person",
		});
	} else if (pick < 0.3) {
		walk.perform({
			kind: "send",
			text: at(COMMANDS),
			images: [],
			origin: "person",
		});
	} else if (pick < 0.5) {
		walk.received(echo(at(TEXTS), walk.uuid()));
	} else if (pick < 0.7) {
		walk.received(RESULT);
	} else if (pick < 0.76) {
		walk.perform({ kind: "interrupt" });
	} else if (pick < 0.84) {
		walk.startedAgain(RESTART_MARK);
	} else if (pick < 0.94) {
		const targets = walk.adapter.transcript.entries.filter(
			(entry) => entry.kind === "user" && entry.rewindable,
		);
		if (targets.length === 0) return;
		walk.startedAgain(
			json({ type: "devhub_rewind", message: at(targets.map((t) => t.id)) }),
		);
	} else {
		walk.startedAgain(json({ type: "devhub_resume", session: "other" }));
	}
}

/** `run`, with what it logs (a message passed over, a line skipped) kept from the test's output. */
function quietly(run: () => void): string[] {
	const warn = console.warn;
	const logged: string[] = [];
	console.warn = (line: string) => logged.push(line);
	try {
		run();
	} finally {
		console.warn = warn;
	}
	return logged;
}

function replayOf(walk: Walk): ClaudeAdapter {
	const replayed = new ClaudeAdapter("walk");
	quietly(() => {
		for (const { side, line } of walk.lines) {
			if (side === "sent") replayed.sent(line);
			else replayed.received(line);
		}
	});
	return replayed;
}

describe("the messages written to Claude", () => {
	for (const seed of [1, 7, 42, 2024, 31_337]) {
		it(`are each sending, dropped, or an entry, and a replay says the same (seed ${String(seed)})`, () => {
			const warn = console.warn;
			console.warn = () => undefined;
			onTestFinished(() => {
				console.warn = warn;
			});
			const random = seeded(seed);
			for (let walkNo = 0; walkNo < 20; walkNo += 1) {
				const walk = new Walk();
				for (let n = 0; n < 60; n += 1) {
					step(walk, random);
					expect(
						walk.problems(),
						`walk ${String(walkNo)} step ${String(n)}`,
					).toEqual([]);
				}
				expect(sendAccount(replayOf(walk).transcript)).toEqual(
					sendAccount(walk.adapter.transcript),
				);
			}
		});
	}

	it("drops the words passed over when a later message is taken, but not a command written before it", () => {
		const walk = new Walk();
		const send = (text: string) =>
			walk.perform({ kind: "send", text, images: [], origin: "person" });
		send("go on");
		send("/cost");
		send("look");
		const logged = quietly(() => walk.received(echo("look", walk.uuid())));
		expect(walk.adapter.transcript.dropped).toEqual([
			{ send: "sent:1", reason: "passed_over" },
		]);
		expect(logged).toEqual([
			expect.stringMatching(
				/took sent:3 before sent:1 \("go on"\), written earlier/u,
			),
		]);
		expect(
			walk.adapter.transcript.entries.filter(
				(entry) => entry.kind === "notice" && entry.level === "error",
			),
		).toHaveLength(1);
		// "/cost" is not passed over: it may be answered with no echo.
		expect(walk.adapter.transcript.sending.map((one) => one.id)).toEqual([
			"sent:2",
		]);
		expect(walk.problems()).toEqual([]);
		walk.received(RESULT);
		const ends = walk.adapter.transcript.entries.flatMap((entry) =>
			entry.kind === "turn-end" ? [entry.answers] : [],
		);
		expect(ends.flat()).not.toContain("sent:1");
		expect(walk.problems()).toEqual([]);
		expect(sendAccount(replayOf(walk).transcript)).toEqual(
			sendAccount(walk.adapter.transcript),
		);
	});

	it("names what a restart, a rewind and a resume drop", () => {
		const walk = new Walk();
		walk.perform({ kind: "send", text: "go on", images: [], origin: "person" });
		walk.startedAgain(RESTART_MARK);
		expect(walk.adapter.transcript.dropped).toEqual([
			{ send: "sent:1", reason: "restart" },
		]);
		walk.perform({ kind: "send", text: "look", images: [], origin: "person" });
		const uuid = walk.uuid();
		walk.received(echo("look", uuid));
		walk.received(RESULT);
		walk.perform({ kind: "send", text: "go on", images: [], origin: "person" });
		// Rewound to before "look": it goes with its entry; "go on" was never taken.
		walk.startedAgain(json({ type: "devhub_rewind", message: `user:${uuid}` }));
		expect(walk.adapter.transcript.dropped.slice(1)).toEqual([
			{ send: "sent:3", reason: "rewind" },
			{ send: "sent:2", reason: "rewind" },
		]);
		walk.perform({ kind: "send", text: "look", images: [], origin: "person" });
		walk.startedAgain(json({ type: "devhub_resume", session: "other" }));
		expect(walk.adapter.transcript.dropped.at(-1)).toEqual({
			send: "sent:4",
			reason: "resume",
		});
		expect(walk.problems()).toEqual([]);
	});

	it("are answered by the turn that took them; one never taken by no turn's end, until a turn takes it", () => {
		const walk = new Walk();
		walk.perform({ kind: "send", text: "go on", images: [], origin: "person" });
		walk.received(echo("go on", walk.uuid()));
		walk.perform({ kind: "send", text: "look", images: [], origin: "person" });
		walk.received(RESULT);
		const ends = () =>
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "turn-end" ? [entry.answers] : [],
			);
		expect(ends()).toEqual([["sent:1"]]);
		walk.received(RESULT);
		expect(ends()).toEqual([["sent:1"], []]);
		expect(walk.adapter.transcript.sending.map((one) => one.id)).toEqual([
			"sent:2",
		]);
		walk.received(echo("look", walk.uuid()));
		walk.received(RESULT);
		expect(ends()).toEqual([["sent:1"], [], ["sent:2"]]);
		expect(walk.problems()).toEqual([]);
	});
});

describe("whether Claude has a turn open", () => {
	const send = (walk: Walk, text: string) =>
		walk.perform({ kind: "send", text, images: [], origin: "person" });
	const open = (walk: Walk) => walk.adapter.transcript.turnOpen;
	const rewindable = (walk: Walk) =>
		walk.adapter.transcript.entries.find(
			(entry) => entry.kind === "user" && entry.rewindable,
		)!.id;

	it("is not for words only written, is from the CLI's first line of the turn, and is not once its result came", () => {
		const walk = new Walk();
		send(walk, "go on");
		expect(open(walk)).toBe(false);
		walk.received(echo("go on", walk.uuid()));
		expect(open(walk)).toBe(true);
		walk.received(RESULT);
		expect(open(walk)).toBe(false);
	});

	it("is not raised by an echo repeated after the result (refused), and a second result leaves it down", () => {
		const walk = new Walk();
		send(walk, "go on");
		const uuid = walk.uuid();
		walk.received(echo("go on", uuid));
		walk.received(RESULT);
		const warn = console.warn;
		console.warn = () => undefined;
		try {
			walk.received(echo("go on", uuid));
			expect(open(walk)).toBe(false);
			walk.received(RESULT);
		} finally {
			console.warn = warn;
		}
		expect(open(walk)).toBe(false);
		expect(walk.problems()).toEqual([]);
	});

	it("is not raised by a line under a call (a subagent's)", () => {
		const walk = new Walk();
		walk.received(
			json({
				type: "user",
				message: { role: "user", content: "a subagent's prompt" },
				parent_tool_use_id: "toolu_sub",
				session_id: SESSION,
				uuid: walk.uuid(),
			}),
		);
		expect(open(walk)).toBe(false);
	});

	it("is not once the CLI is started again in the middle of a turn: restart, rewind, resume — and what it had taken is dropped", () => {
		for (const mark of ["restart", "rewind", "resume"] as const) {
			const walk = new Walk();
			send(walk, "go on");
			walk.received(echo("go on", walk.uuid()));
			walk.received(RESULT);
			send(walk, "look");
			walk.received(echo("look", walk.uuid()));
			expect(open(walk), mark).toBe(true);
			const taken = walk.adapter.transcript.entries.at(-1)!;
			walk.startedAgain(
				mark === "restart"
					? RESTART_MARK
					: mark === "rewind"
						? json({ type: "devhub_rewind", message: rewindable(walk) })
						: json({ type: "devhub_resume", session: "other" }),
			);
			expect(open(walk), mark).toBe(false);
			expect(
				walk.adapter.transcript.dropped.map((one) => one.send),
				mark,
			).toContain("send" in taken ? taken.send : undefined);
			expect(walk.problems(), mark).toEqual([]);
		}
	});

	it("is not raised by a resumed session's past read back", () => {
		const walk = new Walk();
		walk.startedAgain(json({ type: "devhub_resume", session: "other" }));
		walk.received(
			json({
				type: "devhub_history",
				record: {
					type: "assistant",
					message: {
						id: "m-past",
						role: "assistant",
						model: "claude-sonnet-5",
						content: [{ type: "text", text: "earlier" }],
					},
					parent_tool_use_id: null,
					session_id: "other",
					uuid: walk.uuid(),
				},
			}),
		);
		expect(
			walk.adapter.transcript.entries.some(
				(entry) => entry.kind === "assistant",
			),
		).toBe(true);
		expect(open(walk)).toBe(false);
	});

	it("marks an interrupt only on a turn open, and calls a turn interrupted only if its result is not a success", () => {
		const outcome = (walk: Walk) => {
			const end = walk.adapter.transcript.entries.at(-1)!;
			return end.kind === "turn-end" ? end.outcome : end.kind;
		};
		const failed = json({
			...JSON.parse(RESULT),
			subtype: "error_during_execution",
			is_error: true,
		});
		// Interrupted while nothing was open: the next turn is not it.
		const idle = new Walk();
		idle.perform({ kind: "interrupt" });
		send(idle, "go on");
		idle.received(echo("go on", idle.uuid()));
		idle.received(failed);
		expect(outcome(idle)).toBe("failed");
		// Interrupted while open, and finished anyway.
		const late = new Walk();
		send(late, "go on");
		late.received(echo("go on", late.uuid()));
		late.perform({ kind: "interrupt" });
		late.received(RESULT);
		expect(outcome(late)).toBe("completed");
		// Interrupted while open, and stopped.
		const stopped = new Walk();
		send(stopped, "go on");
		stopped.received(echo("go on", stopped.uuid()));
		stopped.perform({ kind: "interrupt" });
		stopped.received(failed);
		expect(outcome(stopped)).toBe("interrupted");
	});
});

describe("Claude echoing one message twice, under one uuid", () => {
	it("takes the first, skips the second with a warning and a log, and goes on", () => {
		const walk = new Walk();
		const send = (text: string) =>
			walk.perform({ kind: "send", text, images: [], origin: "person" });
		send("go on");
		send("go on");
		const uuid = walk.uuid();
		const warn = console.warn;
		const logged: string[] = [];
		console.warn = (line: string) => logged.push(line);
		try {
			walk.received(echo("go on", uuid));
			walk.received(echo("go on", uuid));
		} finally {
			console.warn = warn;
		}
		expect(logged).toEqual([
			expect.stringMatching(
				/protocol oddity \(transcript invariant\) on a "user" line, skipped; the conversation goes on/u,
			),
		]);
		const notices = walk.adapter.transcript.entries.filter(
			(entry) => entry.kind === "notice" && entry.level === "warning",
		);
		expect(notices).toHaveLength(1);
		expect(walk.problems()).toEqual([]);
		// The second message is still on its way, and the turn ends as usual.
		expect(walk.adapter.transcript.sending.map((one) => one.id)).toEqual([
			"sent:2",
		]);
		walk.received(RESULT);
		expect(walk.adapter.transcript.entries.at(-1)?.kind).toBe("turn-end");
		expect(walk.problems()).toEqual([]);
		const replayed = new ClaudeAdapter("walk");
		const quiet = console.warn;
		console.warn = () => undefined;
		try {
			for (const { side, line } of walk.lines) {
				if (side === "sent") replayed.sent(line);
				else replayed.received(line);
			}
		} finally {
			console.warn = quiet;
		}
		expect(sendAccount(replayed.transcript)).toEqual(
			sendAccount(walk.adapter.transcript),
		);
		expect(
			replayed.transcript.entries.filter(
				(entry) => entry.kind === "notice" && entry.level === "warning",
			),
		).toHaveLength(1);
	});
});

describe("a message DevHub injects", () => {
	it("is named by the adapter, sending, taken, answered and passed over, and a replay names it the same", () => {
		const walk = new Walk();
		const injected = (text: string) =>
			walk.perform({ kind: "send", text, images: [], origin: "injection" });
		injected("go on");
		expect(JSON.parse(walk.lines.at(-1)!.line)).toMatchObject({
			devhub_origin: "injection",
		});
		expect(walk.adapter.transcript.sending.map((one) => one.id)).toEqual([
			"sent:1",
		]);
		walk.received(echo("go on", walk.uuid()));
		expect(
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "user" ? [entry.send] : [],
			),
		).toEqual(["sent:1"]);
		walk.received(RESULT);
		walk.perform({ kind: "send", text: "look", images: [], origin: "person" });
		injected("go on");
		quietly(() => walk.received(echo("go on", walk.uuid())));
		walk.received(RESULT);
		expect(walk.adapter.transcript.dropped).toEqual([
			{ send: "sent:2", reason: "passed_over" },
		]);
		expect(
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "turn-end" ? [entry.answers] : [],
			),
		).toEqual([["sent:1"], ["sent:3"]]);
		expect(walk.problems()).toEqual([]);
		expect(sendAccount(replayOf(walk).transcript)).toEqual(
			sendAccount(walk.adapter.transcript),
		);
	});

	it("never takes the id of a message written before it, across restarts, rewinds and resumes", () => {
		const walk = new Walk();
		const ids = new Set<string>();
		const write = (text: string) => {
			walk.perform({ kind: "send", text, images: [], origin: "injection" });
			const id = walk.adapter.transcript.sending.at(-1)?.id;
			expect(id).toBeDefined();
			expect(ids.has(id!), id).toBe(false);
			ids.add(id!);
		};
		write("go on");
		walk.received(echo("go on", walk.uuid()));
		walk.received(RESULT);
		write("look");
		walk.startedAgain(RESTART_MARK);
		write("go on");
		walk.received(echo("go on", walk.uuid()));
		walk.received(RESULT);
		walk.startedAgain(json({ type: "devhub_resume", session: "other" }));
		write("look");
		expect(walk.problems()).toEqual([]);
	});
});

describe("the account of what DevHub wrote, broken in the fold", () => {
	it("is said as DevHub's own break each time, logged, rebuilt from the transcript, and the line let through", () => {
		const walk = new Walk();
		const breakOnce = () =>
			vi.spyOn(SendLedger.prototype, "isEntered").mockReturnValueOnce(false);
		walk.perform({ kind: "send", text: "go on", images: [], origin: "person" });
		// A ledger that loses count once: the message it holds is no entry.
		const lost = breakOnce();
		onTestFinished(() => lost.mockRestore());
		const logged = quietly(() => walk.received(echo("go on", walk.uuid())));
		lost.mockRestore();
		const breakLog =
			/^\[devhub\] claude .*: the send ledger broke: it refused \(message sent:1 left sending, but no entry is it and it was not dropped\), which the whole transcript does not; it was rebuilt from the transcript, and the line let through$/u;
		expect(logged).toEqual([expect.stringMatching(breakLog)]);
		const notices = () =>
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "notice" ? [noticeAccount(entry)] : [],
			);
		expect(notices()).toEqual([
			expect.stringMatching(
				/^claude .*: the send ledger broke: it refused \(message sent:1 left sending/u,
			),
		]);
		// The line went through: the message is an entry, and its turn answers it.
		expect(walk.adapter.transcript.sending).toEqual([]);
		walk.received(RESULT);
		const fold = foldOf(walk.adapter);
		expect(fold.account().ends.map((end) => end.answers)).toEqual([["sent:1"]]);
		// A second break is said again, not once per kind.
		walk.perform({ kind: "send", text: "look", images: [], origin: "person" });
		const again = breakOnce();
		const second = quietly(() => walk.received(echo("look", walk.uuid())));
		again.mockRestore();
		expect(second).toEqual([
			expect.stringMatching(
				/the send ledger broke: it refused \(message sent:2 left sending/u,
			),
		]);
		expect(notices()).toHaveLength(2);
	});
});
