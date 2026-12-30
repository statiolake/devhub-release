import { seeded } from "../../../../model/random.testKit.js";
import {
	type RecordedLine,
	beforePrompt,
	follow,
} from "../recorded.testKit.js";
import { describe, expect, it } from "vitest";
import { TranscriptInvariantError } from "../../../../model/transcriptFold.js";
import { RESTART_MARK } from "../journalMarks.js";
import {
	conservationProblems,
	sendAccount,
	PageFold,
} from "../conservation.testKit.js";
import { answering, capture } from "./crossed.testKit.js";
import { aSend } from "../commands.testKit.js";
import { acpAdapter } from "../acp/adapter.testKit.js";
import { loggedBy } from "../../../../model/console.testKit.js";
import { ledgerProblems } from "../../../../model/sendLedger.testKit.js";

const TURN = capture("turn.capture.ndjson");
const RESUME = capture("resume.capture.ndjson");
const OPEN = beforePrompt(TURN);

const fresh = () => acpAdapter("opencode");

/**
 * A conversation with OpenCode played at random, every line kept for a replay.
 * A prompt the CLI took is an entry at once, so what is written is read from
 * the prompts written.
 */
class Walk {
	readonly adapter = fresh();
	readonly page = new PageFold();
	readonly lines: RecordedLine[] = [];
	readonly written = new Set<string>();
	/** Prompts written under the id of one written before: there should be none. */
	readonly reused: string[] = [];
	prompt: number | undefined;

	constructor() {
		follow(this, OPEN);
	}

	sent(line: string): void {
		this.lines.push({ side: "sent", line });
		this.page.take(this.adapter.sent(line));
		const call = JSON.parse(line) as { id?: number; method?: string };
		if (call.method === "session/prompt" && call.id !== undefined) {
			const id = String(call.id);
			if (this.written.has(id)) this.reused.push(id);
			this.written.add(id);
			this.prompt = call.id;
		}
	}

	received(line: string): string[] {
		this.lines.push({ side: "received", line });
		const step = this.adapter.received(line);
		this.page.take(step);
		return [...step.replies];
	}

	send(text: string): void {
		const { state } = this.adapter.transcript;
		if (state.kind !== "ready" || state.turn !== "none") return;
		const [prompt] = this.adapter.encode(aSend(text));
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
			...ledgerProblems(this.adapter.fold),
			...this.page.problems(this.adapter.fold),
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
				const replayed = follow(fresh(), walk.lines);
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
			{ send: prompt, reason: "cli_gone" },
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
});

describe("a prompt DevHub writes", () => {
	it("is named by its call, taken, answered and dropped, never by an id written before, and a replay names it the same", () => {
		const walk = new Walk();
		walk.send("hi");
		const first = String(walk.prompt);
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
			{ send: second, reason: "cli_gone" },
		]);
		walk.send("again");
		expect(walk.problems()).toEqual([]);
		const replayed = follow(fresh(), walk.lines);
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
		// As a session's past, read back with no prompt running.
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
			reason: "cli_gone",
		});
		expect(walk.problems()).toEqual([]);
	});
});

describe("a line OpenCode sent that breaks the transcript's invariants", () => {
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
		});
		expect(logged).toEqual([
			expect.stringMatching(
				/a "session\/update" line DevHub could not follow \(a test's broken fold\); DevHub skipped it$/u,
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
