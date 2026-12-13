import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TranscriptInvariantError } from "../../../../model/conversation.js";
import { RESTART_MARK } from "../protocolAdapter.js";
import {
	conservationProblems,
	sendAccount,
	seeded,
	foldOf,
	BareFold,
	ledgerProblems,
} from "../conservation.testKit.js";
import { AcpAdapter } from "../acp/adapter.js";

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

const TURN = capture("turn.capture.ndjson");
const RESUME = capture("resume.capture.ndjson");
const OPEN = TURN.slice(
	0,
	TURN.findIndex(
		(each) =>
			each.dir === "in" && each.line.includes('"method":"session/prompt"'),
	),
);

const fresh = () =>
	new AcpAdapter({
		clientVersion: "0.1.0",
		cwd: "/home/user/project",
		resumeSessionId: undefined,
		kind: "opencode",
	});

/** A captured answer, put to the call `request` made. */
function answering(request: string, answer: string): string {
	const message = JSON.parse(answer) as { id: number };
	message.id = (JSON.parse(request) as { id: number }).id;
	return JSON.stringify(message);
}

/**
 * A conversation with OpenCode played at random: prompts written, each
 * ended or refused, the CLI started again — every line kept for a replay.
 * A prompt the CLI took is an entry at once, so what is written is read from
 * the prompts written.
 */
class Walk {
	readonly adapter = fresh();
	readonly bare = new BareFold();
	readonly lines: Crossed[] = [];
	readonly written = new Set<string>();
	/** Prompts written under the id of one written before (none, ever). */
	readonly reused: string[] = [];
	prompt: number | undefined;

	constructor() {
		for (const crossed of OPEN) {
			if (crossed.dir === "in") this.sent(crossed.line);
			else this.received(crossed.line);
		}
	}

	sent(line: string): void {
		this.lines.push({ dir: "in", line });
		this.bare.take(this.adapter.sent(line));
		const call = JSON.parse(line) as { id?: number; method?: string };
		if (call.method === "session/prompt" && call.id !== undefined) {
			const id = String(call.id);
			if (this.written.has(id)) this.reused.push(id);
			this.written.add(id);
			this.prompt = call.id;
		}
	}

	received(line: string): string[] {
		this.lines.push({ dir: "out", line });
		const step = this.adapter.received(line);
		this.bare.take(step);
		return [...step.replies];
	}

	send(text: string): void {
		const { state } = this.adapter.transcript;
		if (state.phase !== "ready" || state.turn !== "none") return;
		const [prompt] = this.adapter.encode({
			kind: "send",
			text,
			images: [],
			origin: "person",
		});
		this.sent(prompt!);
	}

	end(refused: boolean): void {
		if (this.prompt === undefined) return;
		const id = this.prompt;
		this.prompt = undefined;
		this.received(
			JSON.stringify(
				refused
					? { jsonrpc: "2.0", id, error: { code: -32603, message: "no" } }
					: { jsonrpc: "2.0", id, result: { stopReason: "end_turn" } },
			),
		);
	}

	/** The CLI stopped and started again, greeted and on its session again. */
	restart(): void {
		this.prompt = undefined;
		const [initialize] = this.received(RESTART_MARK);
		this.sent(initialize!);
		const [resume] = this.received(answering(initialize!, RESUME[1]!.line));
		this.sent(resume!);
		this.received(answering(resume!, RESUME[3]!.line));
	}

	problems(): string[] {
		return [
			...conservationProblems(this.adapter.transcript, this.written),
			...this.reused.map((id) => `${id} was written again`),
			...ledgerProblems(foldOf(this.adapter)),
			...this.bare.problems(foldOf(this.adapter)),
		];
	}
}

describe("the prompts written to OpenCode", () => {
	for (const seed of [1, 7, 42, 2024, 31_337]) {
		it(`are each dropped or an entry, and a replay says the same (seed ${String(seed)})`, () => {
			const random = seeded(seed);
			for (let walkNo = 0; walkNo < 10; walkNo += 1) {
				const walk = new Walk();
				for (let n = 0; n < 30; n += 1) {
					const pick = random();
					if (pick < 0.4) walk.send(random() < 0.5 ? "hi" : "look");
					else if (pick < 0.75) walk.end(random() < 0.2);
					else walk.restart();
					expect(
						walk.problems(),
						`walk ${String(walkNo)} step ${String(n)}`,
					).toEqual([]);
				}
				const replayed = fresh();
				for (const { dir, line } of walk.lines) {
					if (dir === "in") replayed.sent(line);
					else replayed.received(line);
				}
				expect(sendAccount(replayed.transcript)).toEqual(
					sendAccount(walk.adapter.transcript),
				);
			}
		});
	}

	it("names the prompt a restart drops", () => {
		const walk = new Walk();
		walk.send("hi");
		const prompt = String(walk.prompt);
		walk.restart();
		expect(walk.adapter.transcript.dropped).toEqual([
			{ send: prompt, reason: "restart" },
		]);
		expect(walk.problems()).toEqual([]);
	});

	it("is answered by the turn it started, ended or refused", () => {
		const walk = new Walk();
		walk.send("hi");
		const first = String(walk.prompt);
		walk.end(false);
		walk.send("look");
		const second = String(walk.prompt);
		walk.end(true);
		expect(
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "turn-end" ? [[entry.outcome, entry.answers]] : [],
			),
		).toEqual([
			["completed", [first]],
			["failed", [second]],
		]);
		expect(walk.problems()).toEqual([]);
	});

	it("says a prompt is unread until the turn's first update, and not once it ends", () => {
		const walk = new Walk();
		walk.send("hi");
		const prompt = String(walk.prompt);
		expect(walk.adapter.transcript.unread).toEqual([prompt]);
		walk.end(false);
		expect(walk.adapter.transcript.unread).toEqual([]);
		walk.send("look");
		walk.received(
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: {
					sessionId: "s",
					update: {
						sessionUpdate: "agent_message_chunk",
						content: { type: "text", text: "on it" },
					},
				},
			}),
		);
		expect(walk.adapter.transcript.unread).toEqual([]);
	});
});

describe("a prompt DevHub writes", () => {
	it("is named by its call, unread, taken, answered and dropped, never by an id written before, and a replay names it the same", () => {
		const walk = new Walk();
		walk.send("hi");
		const first = String(walk.prompt);
		expect(walk.adapter.transcript.unread).toEqual([first]);
		expect(
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "user" ? [entry.send] : [],
			),
		).toEqual([first]);
		walk.end(false);
		expect(
			walk.adapter.transcript.entries.flatMap((entry) =>
				entry.kind === "turn-end" ? [entry.answers] : [],
			),
		).toEqual([[first]]);
		walk.send("look");
		const second = String(walk.prompt);
		expect(second).not.toBe(first);
		walk.restart();
		expect(walk.adapter.transcript.dropped).toEqual([
			{ send: second, reason: "restart" },
		]);
		walk.send("again");
		expect(walk.problems()).toEqual([]);
		const replayed = fresh();
		for (const { dir, line } of walk.lines) {
			if (dir === "in") replayed.sent(line);
			else replayed.received(line);
		}
		expect(sendAccount(replayed.transcript)).toEqual(
			sendAccount(walk.adapter.transcript),
		);
	});
});

describe("whether OpenCode has a turn open", () => {
	const update = JSON.stringify({
		jsonrpc: "2.0",
		method: "session/update",
		params: {
			sessionId: "s",
			update: {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "on it" },
			},
		},
	});

	it("is from the first update of the prompt running, not for the prompt alone nor a session's past, and not once it ends or the CLI starts again", () => {
		const walk = new Walk();
		// A session's past, read back with no prompt running.
		walk.received(update);
		expect(walk.adapter.transcript.turnOpen).toBe(false);
		walk.send("hi");
		expect(walk.adapter.transcript.turnOpen).toBe(false);
		walk.received(update);
		expect(walk.adapter.transcript.turnOpen).toBe(true);
		walk.end(false);
		expect(walk.adapter.transcript.turnOpen).toBe(false);
		walk.send("look");
		const prompt = String(walk.prompt);
		walk.received(update);
		walk.restart();
		expect(walk.adapter.transcript.turnOpen).toBe(false);
		expect(walk.adapter.transcript.dropped.at(-1)).toEqual({
			send: prompt,
			reason: "restart",
		});
		expect(walk.problems()).toEqual([]);
	});
});

describe("a line OpenCode sent that breaks the transcript's invariants", () => {
	it("is skipped, logged and said once, and the conversation goes on", () => {
		const walk = new Walk();
		const fold = (
			walk.adapter as unknown as { fold: { apply: (e: unknown) => void } }
		).fold;
		const apply = fold.apply.bind(fold);
		let breakNext = true;
		fold.apply = (event: unknown) => {
			if (breakNext && (event as { type: string }).type === "turn-open") {
				breakNext = false;
				throw new TranscriptInvariantError("a test's broken fold");
			}
			apply(event);
		};
		const warn = console.warn;
		const logged: string[] = [];
		console.warn = (line: string) => logged.push(line);
		try {
			walk.send("hi");
			walk.received(
				JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId: "s",
						update: {
							sessionUpdate: "agent_message_chunk",
							content: { type: "text", text: "on it" },
						},
					},
				}),
			);
		} finally {
			console.warn = warn;
		}
		expect(logged).toEqual([
			expect.stringMatching(
				/a "session\/update" line does not fold into the transcript, skipped; the conversation goes on: a test's broken fold/u,
			),
		]);
		expect(
			walk.adapter.transcript.entries.filter(
				(entry) => entry.kind === "notice" && entry.level === "warning",
			),
		).toHaveLength(1);
		walk.end(false);
		expect(walk.adapter.transcript.entries.at(-1)?.kind).toBe("turn-end");
		expect(walk.problems()).toEqual([]);
	});
});
