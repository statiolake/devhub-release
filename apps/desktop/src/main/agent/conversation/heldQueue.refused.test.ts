/**
 * A message the CLI answers with a refusal did not arrive: it is held again in
 * its place and goes by itself. The app-server here answers as Codex 0.156.1
 * was measured to: a turn takes in what is written while it runs, but for one
 * that compacts or reviews, which refuses it, and may do so before it is said
 * to have begun.
 */

import { HandClock } from "../../../model/clock.testKit.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { settle } from "./conversation.testKit.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, expect, it } from "vitest";
import {
	newPendingId,
	type PendingMessage,
} from "../../../model/conversation.js";
import { HeldRecord, type WordsOutcome } from "./heldRecord.js";
import { CodexAdapter } from "./codex/adapter.js";
import { fixture, MAIN, OPTIONS } from "./codex/adapter.testKit.js";
import type { AgentConversation } from "./conversation.js";
import { keepingOf, sayTo } from "./handle.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";

import { RESAY_MS } from "./heldQueue.js";
import { memoryRecords } from "./limitResume.testKit.js";

const AGENT = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");

interface Call {
	/** None: a notification. */
	readonly id?: number;
	readonly method: string;
	readonly params: {
		readonly clientUserMessageId?: string;
		readonly input?: readonly { readonly text: string }[];
	};
}

const HANDSHAKE = fixture("handshake.handwritten.ndjson").map(
	(line) => JSON.parse(line) as { id?: number },
);
const answer = (id: number) => HANDSHAKE.find((each) => each.id === id);
const ANSWERS: Record<string, object | undefined> = {
	initialize: answer(0),
	"account/read": answer(1),
	"thread/start": answer(2),
	"thread/resume": answer(2),
	"model/list": answer(3),
	"skills/list": answer(4),
};

const turn = (id: string, status: string) => ({
	threadId: MAIN,
	turn: {
		id,
		status,
		items: [],
		itemsView: "notLoaded",
		error: null,
		startedAt: null,
		completedAt: null,
		durationMs: null,
	},
});

class FakeCodexHost extends FakeHost {
	/** The messages the CLI took, in order. */
	readonly messages: string[] = [];
	#turns = 0;
	#running: { readonly id: string; readonly takes: boolean } | undefined;
	/** A turn of Codex's own has begun, and is not said to have yet. */
	#unsaid: string | undefined;
	/** The CLI started again takes words only once a turn of its own is over. */
	compactsAtStart = false;
	/** Words refused whatever runs. */
	readonly tooLong = new Set<string>();
	/** All but the work is refused, and no turn of Codex's own is why. */
	refusesAll = false;
	refusals = 0;

	get running(): boolean {
		return this.#running !== undefined;
	}

	override onWrite = (line: string): void => {
		const { id, method, params } = JSON.parse(line) as Call;
		if (method === "turn/start" || method === "turn/steer")
			this.#words(id, params);
		else if (id !== undefined) this.print({ ...ANSWERS[method], id });
	};

	#words(
		id: number | undefined,
		{ clientUserMessageId, input }: Call["params"],
	): void {
		const text = input![0]!.text;
		if (
			(this.refusesAll && text !== "work") ||
			this.tooLong.has(text) ||
			this.#running?.takes === false
		) {
			this.refusals += 1;
			this.print({
				id,
				error: {
					code: -32603,
					message: "failed to submit turn input: ActiveTurnNotSteerable",
				},
			});
			this.saysItBegan();
			return;
		}
		const starts = this.#running === undefined;
		this.#running ??= { id: `turn-${String((this.#turns += 1))}`, takes: true };
		const { id: runs } = this.#running;
		this.print({ id, result: { turn: turn(runs, "inProgress").turn } });
		if (starts)
			this.print({ method: "turn/started", params: turn(runs, "inProgress") });
		this.messages.push(text);
		this.print({
			method: "item/completed",
			params: {
				threadId: MAIN,
				turnId: runs,
				completedAtMs: 0,
				item: {
					type: "userMessage",
					id: `item-${String(this.messages.length)}`,
					clientId: clientUserMessageId,
					content: [{ type: "text", text, text_elements: [] }],
				},
			},
		});
	}

	/** Codex begins to compact by itself, and has `said` so or not. */
	compacts(said: boolean): void {
		if (this.refusesAll) return;
		const id = `own-${String((this.#turns += 1))}`;
		this.#running = { id, takes: false };
		this.#unsaid = id;
		if (said) this.saysItBegan();
	}

	saysItBegan(): void {
		if (this.#unsaid === undefined) return;
		this.print({
			method: "turn/started",
			params: turn(this.#unsaid, "inProgress"),
		});
		this.#unsaid = undefined;
	}

	/** The provider fails the turn: for the plan's limit, or not. */
	fails(limit: boolean, resetsAt = 0): void {
		const { id } = this.#running!;
		this.#running = undefined;
		if (limit)
			this.print({
				method: "account/rateLimits/updated",
				params: {
					rateLimits: {
						limitId: "codex",
						limitName: null,
						primary: {
							usedPercent: 100,
							windowDurationMins: 300,
							resetsAt: resetsAt / 1000,
						},
						secondary: null,
						credits: null,
						planType: "plus",
						rateLimitReachedType: null,
					},
				},
			});
		const { threadId, turn: ended } = turn(id, "failed");
		this.print({
			method: "turn/completed",
			params: {
				threadId,
				turn: {
					...ended,
					error: {
						message: limit ? "You've hit your usage limit." : "overloaded",
						codexErrorInfo: limit ? "usageLimitExceeded" : "serverOverloaded",
						additionalDetails: null,
					},
				},
			},
		});
	}

	override onRestart = (): void => {
		if (this.compactsAtStart) this.compacts(false);
	};

	/** The turn ends, `as` the id it began under or another (a review's). */
	endTurn(as = this.#running!.id): void {
		this.saysItBegan();
		this.#running = undefined;
		this.print({ method: "turn/completed", params: turn(as, "completed") });
	}
}

/** DevHub on one Codex Agent, as often as it is opened. */
class Run {
	readonly host = new FakeCodexHost();
	readonly clock = new HandClock(1_800_000_000_000);
	readonly disk = memoryRecords<readonly PendingMessage[]>();
	held!: HeldRecord;
	conversation!: AgentConversation;

	async open(): Promise<this> {
		this.held = new HeldRecord(this.disk, AGENT);
		this.conversation = conversationWith({
			host: this.host,
			adapter: new CodexAdapter(OPTIONS),
			clock: this.clock,
			settings: () => ({
				limitResume: { enabled: true, message: "limit over" },
				sleep: SLEEP_OFF,
				loop: { maxRuns: 100, maxDays: 7 },
			}),
			held: keepingOf(this.held),
		});
		this.conversation.start();
		await settle();
		return this;
	}

	async restart(): Promise<void> {
		await this.conversation.stop();
		await this.open();
	}

	async send(text: string): Promise<void> {
		await this.conversation.send({ id: newPendingId(), text, images: [] });
	}

	get pending(): readonly PendingMessage[] {
		return this.conversation.reading().transcript.pending;
	}

	get texts(): readonly string[] {
		return this.pending.map((each) => each.text);
	}
}

describe("a message Codex refuses in a turn it began by itself", () => {
	for (const said of [true, false])
		it(`goes back to its place and goes once that turn is over${said ? "" : ", also refused before the turn is said to have begun"}`, async () => {
			const one = await new Run().open();
			one.host.compacts(false);
			await one.send("first");
			if (said) one.host.saysItBegan();
			await one.send("second");
			await settle();
			expect(one.host.refusals).toBe(1);
			expect(one.pending).toMatchObject([
				{ text: "first", state: { kind: "waiting" } },
				{ text: "second", state: { kind: "waiting" } },
			]);
			expect(one.disk.get(AGENT)?.map((each) => each.text)).toEqual([
				"first",
				"second",
			]);

			one.clock.advance(RESAY_MS);
			await settle();
			expect(one.host.refusals, "not tried while the turn runs").toBe(1);

			one.host.endTurn();
			await settle();
			expect(one.host.messages).toEqual(["first"]);
			one.host.endTurn();
			await settle();
			expect(one.host.messages).toEqual(["first", "second"]);
			expect(one.pending).toEqual([]);
			expect(one.disk.get(AGENT)).toBeUndefined();
			await one.conversation.stop();
		});

	it("goes also after a review, which ends under another id than it began under", async () => {
		const one = await new Run().open();
		one.host.compacts(false);
		await one.send("first");
		await settle();
		one.host.endTurn("the-review");
		await settle();
		expect(one.host.messages).toEqual(["first"]);
		one.host.endTurn();
		await settle();
		expect(one.conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		await one.conversation.stop();
	});

	it("sent now into a compaction, goes back in the order it was sent in", async () => {
		const one = await new Run().open();
		one.host.compacts(true);
		await settle();
		for (const text of ["a", "b", "c"]) await one.send(text);
		const id = (text: string) =>
			one.pending.find((each) => each.text === text)!.id;
		await Promise.all([
			one.conversation.sendPendingNow(id("b")),
			one.conversation.sendPendingNow(id("c")),
		]);
		await settle();
		expect(one.host.refusals).toBe(2);
		expect(one.texts).toEqual(["b", "c", "a"]);
		await one.conversation.stop();
	});

	it("goes back behind the person's when it is DevHub's, and arrives once though who had it said was told", async () => {
		const one = await new Run().open();
		const told: WordsOutcome["kind"][] = [];
		one.host.compacts(false);
		sayTo(one.held, one.conversation, {
			text: "delivery",
			origin: "orchestrator",
			settled: ({ kind }) => told.push(kind),
		});
		await settle();
		await one.send("mine");
		await settle();
		expect(told).toEqual(["written"]);
		expect(one.texts).toEqual(["mine", "delivery"]);
		// Whoever had it said keeps it no more: a restart is to find it.
		await one.restart();
		expect(one.texts).toEqual(["mine", "delivery"]);
		one.host.endTurn();
		await settle();
		one.host.endTurn();
		await settle();
		expect(one.host.messages).toEqual(["mine", "delivery"]);
		expect(told).toEqual(["written"]);
		expect(one.pending).toEqual([]);
		await one.conversation.stop();
	});

	it("is held once by a DevHub that reads the refusal back", async () => {
		const one = await new Run().open();
		one.host.compacts(false);
		await one.send("first");
		await settle();
		await one.restart();
		expect(one.texts).toEqual(["first"]);
		one.host.endTurn();
		await settle();
		expect(one.host.messages).toEqual(["first"]);
		await one.restart();
		expect(one.pending).toEqual([]);
		await one.conversation.stop();
	});

	it("taken back meanwhile, is never written", async () => {
		const one = await new Run().open();
		one.host.compacts(false);
		await one.send("first");
		await settle();
		await one.conversation.removePending(one.pending[0]!.id);
		await one.restart();
		one.host.endTurn();
		await settle();
		expect(one.host.messages).toEqual([]);
		expect(one.pending).toEqual([]);
		await one.conversation.stop();
	});
});

describe("a message Codex refuses with no turn of its own in the way", () => {
	for (const whose of ["person", "devhub"] as const)
		it(`is tried once more, and then stands saying why (the ${whose}'s)`, async () => {
			const one = await new Run().open();
			one.host.tooLong.add("too long");
			if (whose === "person") await one.send("too long");
			else
				sayTo(one.held, one.conversation, {
					text: "too long",
					origin: "orchestrator",
				});
			await settle();
			expect(one.host.refusals, "not at once again").toBe(1);
			expect(one.pending).toMatchObject([{ state: { kind: "waiting" } }]);
			for (let round = 0; round < 5; round += 1) {
				one.clock.advance(RESAY_MS);
				await settle();
			}
			expect(one.host.refusals).toBe(2);
			expect(one.pending).toMatchObject([
				{
					text: "too long",
					state: {
						kind: "stands",
						failure: expect.stringContaining(
							"ActiveTurnNotSteerable",
						) as string,
					},
				},
			]);
			await one.conversation.stop();
		});
});

describe("what DevHub says by itself, refused by Codex in a turn it began by itself", () => {
	const HOUR = 60 * 60_000;

	/** The notice the conversation ends with, quoting the CLI. */
	const lastNotice = (one: Run) => {
		const last = one.conversation.reading().transcript.entries.at(-1);
		return last?.kind === "notice" ? last.quoted : undefined;
	};

	/** Each kind, up to its words being refused by a compaction that runs. */
	const kinds: Record<
		string,
		{
			readonly refused: (one: Run) => Promise<void>;
			readonly words: string;
			/** What says why, once they are refused for good. */
			readonly said: (one: Run) => unknown;
		}
	> = {
		"a loop's only run": {
			words: "look again",
			refused: async (one) => {
				await one.conversation.loop(
					{ action: "set", instruction: "look again", every: HOUR, times: 1 },
					{ kind: "person" },
				);
				one.host.compacts(false);
				one.clock.advance(HOUR);
			},
			said: (one) => one.conversation.reading().transcript.loop?.failure,
		},
		"going on after a usage limit": {
			words: "limit over",
			refused: async (one) => {
				await one.send("work");
				await settle();
				one.host.fails(true, one.clock.now() + HOUR);
				await settle();
				one.host.compacts(false);
				one.clock.advance(2 * HOUR);
			},
			said: lastNotice,
		},
		"going on after a stop": {
			words: "",
			refused: async (one) => {
				await one.send("work");
				await settle();
				one.host.fails(false);
				await settle();
				one.host.compactsAtStart = true;
				void one.conversation.restart();
			},
			said: lastNotice,
		},
	};

	for (const [kind, { refused, words, said }] of Object.entries(kinds)) {
		/** Its words, of all that arrived. */
		const arrived = (one: Run) =>
			one.host.messages.filter(
				(each) => !["work", "mine"].includes(each) && each.includes(words),
			);

		it(`goes once that turn is over: ${kind}`, async () => {
			const one = await new Run().open();
			await refused(one);
			await settle();
			expect(one.host.refusals).toBe(1);
			expect(arrived(one)).toEqual([]);
			one.host.endTurn();
			await settle();
			expect(arrived(one)).toHaveLength(1);
			one.host.endTurn();
			one.clock.advance(RESAY_MS);
			await settle();
			expect(arrived(one)).toHaveLength(1);
			expect(one.host.running).toBe(false);
			await one.conversation.stop();
		});

		it(`says why, refused again with no turn in the way: ${kind}`, async () => {
			const one = await new Run().open();
			one.host.refusesAll = true;
			await refused(one);
			await settle();
			one.clock.advance(RESAY_MS);
			await settle();
			one.clock.advance(RESAY_MS);
			await settle();
			expect(one.host.refusals).toBe(2);
			expect(said(one)).toContain("ActiveTurnNotSteerable");
			await one.conversation.stop();
		});
	}

	for (const kind of ["going on after a usage limit", "going on after a stop"])
		it(`is not said once the person has spoken: ${kind}`, async () => {
			const one = await new Run().open();
			await kinds[kind]!.refused(one);
			await settle();
			await one.send("mine");
			one.host.endTurn();
			await settle();
			one.host.endTurn();
			one.clock.advance(RESAY_MS);
			await settle();
			expect(one.host.messages).toEqual(["work", "mine"]);
			await one.conversation.stop();
		});

	it("is not said once the loop was set anew", async () => {
		const one = await new Run().open();
		await kinds["a loop's only run"]!.refused(one);
		await settle();
		await one.conversation.loop(
			{ action: "set", instruction: "another", every: HOUR, times: 1 },
			{ kind: "person" },
		);
		one.host.endTurn();
		one.clock.advance(RESAY_MS);
		await settle();
		expect(one.host.messages).toEqual([]);
		await one.conversation.stop();
	});
});

describe("refusals, in whatever order", () => {
	/** Numbers in [0, 1), the same for the same seed. */
	const drawnFrom = (seed: number) => () => {
		seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
		return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
	};
	for (let seed = 1; seed <= 100; seed += 1)
		it(`lose, double and disorder nothing (order ${String(seed)})`, async () => {
			const draw = drawnFrom(seed);
			const one = await new Run().open();
			const { host } = one;
			const given: Record<"person" | "devhub", string[]> = {
				person: [],
				devhub: [],
			};
			const steps: readonly (() => Promise<void> | void)[] = [
				async () => {
					given.person.push(`person ${String(given.person.length)}`);
					await one.send(given.person.at(-1)!);
				},
				() => {
					given.devhub.push(`devhub ${String(given.devhub.length)}`);
					sayTo(one.held, one.conversation, {
						text: given.devhub.at(-1)!,
						origin: "orchestrator",
					});
				},
				() => (host.running ? undefined : host.compacts(draw() < 0.5)),
				() => (host.running ? undefined : host.compacts(draw() < 0.5)),
				() => host.saysItBegan(),
				() => (host.running ? host.endTurn() : undefined),
				() =>
					host.running ? host.endTurn(`review-${String(draw())}`) : undefined,
				() => one.clock.advance(RESAY_MS),
				async () => {
					await settle();
					await one.restart();
				},
			];
			for (let step = 0; step < 60; step += 1) {
				await steps[Math.floor(draw() * steps.length)]!();
				if (draw() < 0.6) await settle();
			}
			for (let round = 0; round < 80; round += 1) {
				await settle();
				if (host.running) host.endTurn();
				one.clock.advance(RESAY_MS);
			}
			await settle();
			expect(one.pending).toEqual([]);
			for (const whose of ["person", "devhub"] as const)
				expect(host.messages.filter((each) => each.startsWith(whose))).toEqual(
					given[whose],
				);
			await one.conversation.stop();
		});
});
