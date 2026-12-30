import { loggedBy } from "../../../../model/console.testKit.js";
import { type RecordedLine } from "../recorded.testKit.js";
import { seeded } from "../../../../model/random.testKit.js";
import { aCodexTurn, fixture } from "./adapter.testKit.js";
import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	type Transcript,
} from "../../../../model/conversation.js";
import {
	applyEvent,
	TranscriptInvariantError,
} from "../../../../model/transcriptFold.js";
import { RESTART_MARK } from "../journalMarks.js";
import {
	type AdapterStep,
	type ConversationCommand,
} from "../protocolAdapter.js";
import {
	WrittenSends,
	conservationProblems,
	sendAccount,
	PageFold,
} from "../conservation.testKit.js";
import { CodexAdapter, type CodexAdapterOptions } from "./adapter.js";
import { aSend } from "../commands.testKit.js";
import { ledgerProblems } from "../../../../model/sendLedger.testKit.js";

const MAIN = "00000000-0000-7000-8000-00000000000a";
const OPTIONS: CodexAdapterOptions = {
	clientVersion: "0.1.0",
	cwd: "/home/testuser/project",
	resumeThreadId: undefined,
};
const HANDSHAKE = fixture("handshake.handwritten.ndjson");
const ANSWERS = HANDSHAKE.slice(0, 3).map(
	(line) => (JSON.parse(line) as { result: unknown }).result,
);

interface Call {
	readonly id: number;
	readonly method: string;
	readonly params: {
		readonly clientUserMessageId?: string;
		readonly expectedTurnId?: string;
		readonly input: readonly { readonly text?: string }[];
	};
}

/**
 * A conversation with an app-server played at random: it answers each
 * `turn/start` and `turn/steer` (or refuses it), hands messages back as
 * items, ends turns, and is started again — every line kept for a replay.
 */
class Walk {
	readonly adapter = new CodexAdapter(OPTIONS);
	readonly page = new PageFold();
	transcript: Transcript = EMPTY_TRANSCRIPT;
	readonly lines: RecordedLine[] = [];
	readonly written = new WrittenSends();
	/** The server's: the turn running, the calls not answered, the messages taken and not handed back. */
	running: string | undefined;
	calls: Call[] = [];
	taken: { clientId: string; text: string; turn: string }[] = [];
	#turns = 0;
	#items = 0;

	constructor() {
		for (const line of this.adapter.opening()) this.sent(line);
		for (const line of HANDSHAKE) this.received(line);
	}

	#fold(step: AdapterStep): void {
		this.page.take(step);
		for (const event of step.events)
			this.transcript = applyEvent(this.transcript, event);
		this.written.see(this.transcript);
		for (const line of step.replies) this.sent(line);
	}

	sent(line: string): void {
		this.lines.push({ side: "sent", line });
		this.#fold(this.adapter.sent(line));
		const call = JSON.parse(line) as Partial<Call>;
		if (call.method === "turn/start" || call.method === "turn/steer")
			this.calls.push(call as Call);
	}

	received(line: string | object): void {
		const text = typeof line === "string" ? line : JSON.stringify(line);
		this.lines.push({ side: "received", line: text });
		this.#fold(this.adapter.received(text));
	}

	perform(command: ConversationCommand): void {
		const { state } = this.transcript;
		if (state.kind !== "ready" || state.turn === "rewinding") return;
		for (const line of this.adapter.encode(command)) this.sent(line);
	}

	/** The server answers the oldest call it has not: taken, or refused. */
	answer(refuse: boolean): void {
		const call = this.calls.shift();
		if (call === undefined) return;
		const clientId = call.params.clientUserMessageId ?? "";
		const words = call.params.input.map((each) => each.text ?? "").join("\n");
		if (call.method === "turn/start" && !refuse && this.running === undefined) {
			this.#turns += 1;
			this.running = `turn-${String(this.#turns)}`;
			this.received({
				id: call.id,
				result: { turn: aCodexTurn(this.running) },
			});
			this.received({
				method: "turn/started",
				params: { threadId: MAIN, turn: aCodexTurn(this.running) },
			});
			this.taken.push({ clientId, text: words, turn: this.running });
			return;
		}
		if (
			call.method === "turn/steer" &&
			!refuse &&
			this.running !== undefined &&
			call.params.expectedTurnId === this.running
		) {
			this.received({ id: call.id, result: { turnId: this.running } });
			this.taken.push({ clientId, text: words, turn: this.running });
			return;
		}
		this.received({ id: call.id, error: { code: -32600, message: "no" } });
	}

	/** The server hands back the oldest message it took, as its item. */
	handBack(): void {
		const message = this.taken.shift();
		if (message === undefined) return;
		this.#items += 1;
		this.received({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: message.turn,
				completedAtMs: 0,
				item: {
					type: "userMessage",
					id: `item-${String(this.#items)}`,
					clientId: message.clientId,
					content: [{ type: "text", text: message.text, text_elements: [] }],
				},
			},
		});
	}

	endTurn(): void {
		if (this.running === undefined) return;
		const ended = this.running;
		this.running = undefined;
		this.taken = this.taken.filter((each) => each.turn !== ended);
		this.received({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: aCodexTurn(ended, { status: "completed" }),
			},
		});
	}

	/**
	 * app-server stopped and started again (Restart session), greeted and on the
	 * same thread.
	 */
	restart(): void {
		this.running = undefined;
		this.calls = [];
		this.taken = [];
		const before = this.lines.length;
		this.received(RESTART_MARK);
		const answer = (method: string, index: number) => {
			const asked = this.lines
				.slice(before)
				.map((each) =>
					each.side === "sent" ? (JSON.parse(each.line) as Partial<Call>) : {},
				)
				.find((each) => method.split("|").includes(each.method ?? ""));
			if (asked?.id === undefined) return;
			const result = ANSWERS[index] as { thread?: object };
			this.received({ id: asked.id, result });
		};
		answer("initialize", 0);
		answer("account/read", 1);
		answer("thread/resume|thread/start", 2);
	}

	problems(): string[] {
		return [
			...conservationProblems(this.transcript, this.written.ids),
			...this.written.reused.map((id) => `${id} was written again`),
			...ledgerProblems(this.adapter.fold),
			...this.page.problems(this.adapter.fold),
		];
	}
}

function step(walk: Walk, random: () => number): void {
	const pick = random();
	if (pick < 0.3) {
		const injected = random() < 0.5;
		walk.perform(
			aSend(random() < 0.5 ? "go on" : "look", {
				origin: injected ? "injection" : "person",
			}),
		);
	} else if (pick < 0.55) {
		walk.answer(random() < 0.25);
	} else if (pick < 0.75) {
		walk.handBack();
	} else if (pick < 0.92) {
		walk.endTurn();
	} else {
		walk.restart();
	}
}

/** The walk's lines read back: an adapter that has followed them, and its transcript. */
function replayOf(walk: Walk): {
	replayed: CodexAdapter;
	transcript: Transcript;
} {
	const replayed = new CodexAdapter(OPTIONS);
	let transcript: Transcript = EMPTY_TRANSCRIPT;
	for (const { side, line } of walk.lines) {
		const step =
			side === "sent" ? replayed.sent(line) : replayed.received(line);
		for (const event of step.events) transcript = applyEvent(transcript, event);
	}
	return { replayed, transcript };
}

/** What each turn's end of the walk answered, in order. */
const endsOf = (walk: Walk): (readonly string[])[] =>
	walk.transcript.entries.flatMap((entry) =>
		entry.kind === "turn-end" ? [entry.answers] : [],
	);

describe("the messages written to Codex", () => {
	for (const seed of [1, 7, 42, 2024, 31_337]) {
		it(`are each sending, dropped, or an entry, and a replay says the same (seed ${String(seed)})`, () => {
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
				const { transcript } = replayOf(walk);
				expect(sendAccount(transcript)).toEqual(sendAccount(walk.transcript));
			}
		});
	}

	it("names a refused start, a refused steer and a restart", () => {
		const walk = new Walk();
		const send = (text: string) => walk.perform(aSend(text));
		send("one");
		walk.answer(true);
		send("two");
		walk.answer(false);
		send("three");
		walk.answer(true);
		send("four");
		walk.restart();
		expect(walk.transcript.dropped).toEqual([
			{ send: "devhub-person-0", reason: "refused" },
			{ send: "devhub-person-2", reason: "refused" },
			// Taken into the turn, never handed back nor answered by its end.
			{ send: "devhub-person-1", reason: "cli_gone" },
			{ send: "devhub-person-3", reason: "cli_gone" },
		]);
		expect(walk.problems()).toEqual([]);
	});

	it("are answered by the turn they went to, even one that ended before app-server answered the write", () => {
		const walk = new Walk();
		walk.perform(aSend("one"));
		walk.answer(false);
		walk.perform(aSend("two"));
		walk.answer(false);
		walk.handBack();
		walk.endTurn();
		expect(endsOf(walk)).toEqual([["devhub-person-0", "devhub-person-1"]]);
		// The next turn ends before the answer to the write that started it.
		walk.perform(aSend("three"));
		const call = walk.calls.shift()!;
		walk.received({
			method: "turn/started",
			params: { threadId: MAIN, turn: aCodexTurn("late") },
		});
		walk.received({
			method: "turn/completed",
			params: {
				threadId: MAIN,
				turn: aCodexTurn("late", { status: "completed" }),
			},
		});
		walk.received({
			id: call.id,
			result: { turn: aCodexTurn("late", { status: "completed" }) },
		});
		expect(endsOf(walk)).toEqual([
			["devhub-person-0", "devhub-person-1"],
			["devhub-person-2"],
		]);
		expect(walk.problems()).toEqual([]);
	});
});

describe("a message DevHub injects", () => {
	it("is named by the adapter's one count, steered into the turn running, and a replay goes on with the count", () => {
		const walk = new Walk();
		const send = (text: string, origin: "person" | "injection") =>
			walk.perform(aSend(text, { origin }));
		send("one", "person");
		walk.answer(false);
		send("two", "injection");
		expect(walk.calls.map((call) => call.params.clientUserMessageId)).toEqual([
			"devhub-injection-1",
		]);
		expect(walk.transcript.sending.map((one) => one.id)).toEqual([
			"devhub-person-0",
			"devhub-injection-1",
		]);
		walk.answer(false);
		walk.handBack();
		walk.handBack();
		expect(
			walk.transcript.entries.flatMap((entry) =>
				entry.kind === "user" ? [[entry.send, entry.origin]] : [],
			),
		).toEqual([
			["devhub-person-0", "person"],
			["devhub-injection-1", "injection"],
		]);
		walk.endTurn();
		expect(endsOf(walk)).toEqual([["devhub-person-0", "devhub-injection-1"]]);
		expect(walk.problems()).toEqual([]);
		// A replay takes up the count where it was: the next id is a new one.
		const { replayed, transcript } = replayOf(walk);
		expect(sendAccount(transcript)).toEqual(sendAccount(walk.transcript));
		const next = replayed.encode(aSend("four"));
		expect((JSON.parse(next[0]!) as Call).params.clientUserMessageId).toBe(
			"devhub-person-2",
		);
	});
});

describe("whether Codex has a turn open", () => {
	it("is from the server's turn/started, words only written are not, and not once it completed or the server was started again", () => {
		const walk = new Walk();
		walk.perform(aSend("go"));
		expect(walk.transcript.turnOpen).toBe(false);
		walk.answer(false);
		expect(walk.transcript.turnOpen).toBe(true);
		walk.endTurn();
		expect(walk.transcript.turnOpen).toBe(false);
		walk.received({
			method: "turn/started",
			params: { threadId: MAIN, turn: aCodexTurn("own") },
		});
		expect(walk.transcript.turnOpen).toBe(true);
		walk.running = "own";
		walk.restart();
		expect(walk.transcript.turnOpen).toBe(false);
		// In the middle of a turn that took words: they are dropped.
		walk.perform(aSend("look"));
		walk.answer(false);
		walk.handBack();
		expect(walk.transcript.turnOpen).toBe(true);
		walk.restart();
		expect(walk.transcript.turnOpen).toBe(false);
		expect(walk.transcript.dropped.at(-1)?.reason).toBe("cli_gone");
		expect(walk.problems()).toEqual([]);
		const { transcript } = replayOf(walk);
		expect(sendAccount(transcript)).toEqual(sendAccount(walk.transcript));
	});
});

describe("a line that breaks the transcript's invariants", () => {
	it("is skipped, logged and said once, and the conversation goes on", () => {
		const walk = new Walk();
		const fold = walk.adapter.fold;
		const apply = fold.apply.bind(fold);
		let breakNext = true;
		fold.apply = (event) => {
			if (breakNext && event.kind === "turn-open") {
				breakNext = false;
				throw new TranscriptInvariantError("a test's broken fold");
			}
			apply(event);
		};
		const logged = loggedBy("warn", () => {
			walk.perform(aSend("go"));
			walk.answer(false);
		});
		expect(logged).toEqual([
			expect.stringMatching(
				/a "turn\/started" line DevHub could not follow \(a test's broken fold\); DevHub skipped it$/u,
			),
		]);
		expect(
			walk.transcript.entries.filter(
				(entry) => entry.kind === "notice" && entry.level === "warning",
			),
		).toHaveLength(1);
		walk.handBack();
		walk.endTurn();
		expect(walk.transcript.entries.at(-1)?.kind).toBe("turn-end");
		expect(walk.problems()).toEqual([]);
	});
});
