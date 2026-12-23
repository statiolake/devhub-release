/**
 * Whatever happens in whatever order, nothing given to be held is lost,
 * written twice or written out of its order. Each run is one order drawn from
 * a seed: words given by the person and by DevHub, changed, taken back and
 * sent at once, writes answered, refused and left unanswered, turns that end,
 * fail and start by themselves, the Agent's program ending, and the engine or
 * all of DevHub ending in the middle of any of it, and the conversation opened
 * again on what main had or on what was on disk. A loop's words, which are
 * DevHub's by itself, come between them.
 */

import { SLEEP_OFF } from "./sleepPlan.js";
import { beingWritten } from "./heldMessages.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, expect, it } from "vitest";
import {
	newPendingId,
	type PendingId,
	type PendingMessage,
	isGoing,
	standsHeld,
} from "../../../model/conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { FakeClaudeHost, settle } from "./claudeHost.testKit.js";
import type { AgentConversation } from "./conversation.js";
import type { ConversationHost } from "./conversationHost.js";
import { ConversationRefused, ConversationStopped } from "./failures.js";
import type { HeldKeeping } from "./heldMessages.js";
import { RESAY_MS } from "./heldQueue.js";
import { HostLinkFailure } from "./hostFailure.js";
import { HeldRecord, type WordsOutcome } from "./heldRecord.js";
import { keepingOf, sayTo } from "./handle.testKit.js";
import { HandClock, memoryRecords } from "./limitResume.testKit.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

const RUNS = 200;
const STEPS = 60;
/** What the loop asks: in none of the words given. */
const LOOPED = "look again";
const LOOP_MS = 60_000;

/** Numbers in [0, 1), the same for the same seed. */
function drawnFrom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

/** What was given to be held, and what the test knows was done to it. */
interface Given {
	readonly id: PendingId;
	readonly whose: "person" | "devhub";
	/** Whether a restart of DevHub finds it (`survives`), but for the person's agreement. */
	survives: boolean;
	/** What who had it said was told, where they asked. */
	told: WordsOutcome["kind"][] | undefined;
	text: string;
	/** Taken back: it is not to arrive. */
	gone: boolean;
	/** Sent at once, or stood until somebody decided: out of the order. */
	outOfOrder: boolean;
}

/** DevHub on one Agent, as often as it is opened. */
class Run {
	readonly host = new FakeClaudeHost();
	readonly clock = new HandClock(1_800_000_000_000);
	readonly given: Given[] = [];
	readonly #disk = memoryRecords<readonly PendingMessage[]>();
	#held!: HeldRecord;
	conversation!: AgentConversation;
	#boots = 0;
	#alive = { yes: false };

	/** The conversation is opened: in a DevHub just started, or (`main`) in one that goes on. */
	async open(main: "starts" | "goes on"): Promise<void> {
		const alive = { yes: true };
		this.#alive = alive;
		if (main === "starts") this.#held = new HeldRecord(this.#disk, AGENT);
		const kept = keepingOf(this.#held);
		const keeping: HeldKeeping = {
			kept: kept.kept,
			keep: async (records, gone) => {
				await Promise.resolve();
				if (alive.yes) await kept.keep(records, gone);
			},
		};
		this.#boots += 1;
		this.conversation = conversationWith({
			host: this.#while(alive),
			adapter: new ClaudeAdapter(`boot-${String(this.#boots)}`),
			clock: this.clock,
			settings: () => ({
				sleep: SLEEP_OFF,
				loop: { maxRuns: 1_000, maxDays: 7 },
			}),
			held: keeping,
		});
		this.conversation.start();
		await settle();
	}

	/** The host as one DevHub writes to it: one that is gone writes nothing more. */
	#while(alive: { readonly yes: boolean }): ConversationHost {
		return new Proxy<ConversationHost>(this.host, {
			get: (host, name) => {
				if (name === "write" && !alive.yes)
					return () => Promise.reject(refused());
				const member: unknown = Reflect.get(host, name, host);
				return typeof member === "function"
					? (member as (...args: unknown[]) => unknown).bind(host)
					: member;
			},
		});
	}

	/**
	 * The engine is gone, or all of DevHub (`main`), whatever it was doing,
	 * and is started again; the host `took` a message it was writing, or did
	 * not.
	 */
	async again(main: "starts" | "goes on", took: () => boolean): Promise<void> {
		this.#alive.yes = false;
		for (const each of this.#held.messages)
			if (beingWritten(each)) this.#find(each.id).outOfOrder = true;
		const stopped = this.conversation.stop();
		while (this.host.unanswered > 0)
			if (took()) this.host.answer();
			else this.host.fail(refused());
		await stopped;
		await settle();
		if (main === "starts")
			for (const each of this.given) {
				if (!each.survives && !this.host.messages.includes(each.text))
					each.gone = true;
				// Who asked to be told ended with DevHub.
				each.told = undefined;
			}
		await this.open(main);
	}

	/** Nothing is held, in main or on disk. */
	get empty(): boolean {
		return (
			this.#held.messages.length === 0 && this.#disk.get(AGENT) === undefined
		);
	}

	get pending(): readonly PendingMessage[] {
		return this.conversation.reading().transcript.pending;
	}

	#find(id: string): Given {
		return this.given.find((each) => each.id === id)!;
	}

	async give(
		whose: Given["whose"],
		how?: "under review" | "owned",
	): Promise<void> {
		const text = `${whose} ${String(this.given.length)}`;
		const told: WordsOutcome["kind"][] | undefined =
			how === "owned" ? [] : undefined;
		const review = how === "under review";
		const given = {
			whose,
			text,
			told,
			gone: false,
			survives: how === undefined,
			outOfOrder: review,
		};
		if (whose === "person") {
			const id = newPendingId();
			this.given.push({ ...given, id });
			await this.conversation.send({ id, text, images: [] });
			return;
		}
		const id = sayTo(this.#held, this.conversation, {
			text,
			origin: "orchestrator",
			review,
			...(told === undefined ? {} : { settled: ({ kind }) => told.push(kind) }),
		});
		this.given.push({ ...given, id });
	}

	/** Agreed to as `text`: whether it was still under review. */
	async agree(id: PendingId, text: string): Promise<boolean> {
		const agreed = await this.conversation.agree(id, text);
		if (agreed) this.#find(id).survives = true;
		return agreed;
	}

	/** Do `act`, which may be refused, or end with the Agent's program, as a press does. */
	async try(act: () => Promise<void>): Promise<void> {
		try {
			await act();
		} catch (error: unknown) {
			if (
				!(error instanceof ConversationRefused) &&
				!(error instanceof ConversationStopped)
			)
				throw error;
		}
	}

	/** The person has a loop said, or ends it. */
	async loop(how: "set" | "stop"): Promise<void> {
		try {
			await this.conversation.loop(
				how === "stop"
					? { action: "stop" }
					: {
							action: "set",
							instruction: LOOPED,
							every: LOOP_MS,
							times: undefined,
						},
				{ kind: "person" },
			);
		} catch (error: unknown) {
			// Its record could not be written, or there is no session or loop yet.
			if (
				!(error instanceof HostLinkFailure) &&
				!(error instanceof ConversationStopped) &&
				!(error instanceof ConversationRefused)
			)
				throw error;
		}
	}

	/** What arrived of the words given. */
	get arrived(): readonly string[] {
		return this.host.messages.filter((each) => !each.includes(LOOPED));
	}

	async change(at: number, how: "edit" | "remove" | "now"): Promise<void> {
		const message = this.pending[at];
		if (message === undefined) return;
		const given = this.#find(message.id);
		// Somebody who reads the conversation first does nothing more to one that has arrived.
		if (this.host.messages.includes(given.text)) return;
		if (how === "remove")
			return this.try(async () => {
				await (message.devhub === undefined
					? this.conversation.removePending(message.id)
					: this.conversation.withdraw(message.id).then((taken) => {
							if (!taken) throw new ConversationRefused("it is going");
						}));
				given.gone = true;
			});
		if (how === "edit") {
			const text = `${given.text}, reworded`;
			return this.try(async () => {
				await (message.devhub === undefined
					? this.conversation.editPending(message.id, text)
					: this.agree(message.id, text).then((agreed) => {
							if (!agreed) throw new ConversationRefused("it is agreed to");
						}));
				given.text = text;
			});
		}
		given.outOfOrder = true;
		void this.try(() => this.conversation.sendPendingNow(message.id));
	}

	get inTurn(): boolean {
		const { state } = this.conversation.reading().transcript;
		return state.phase === "ready" && state.turn !== "none";
	}
}

const refused = () =>
	new HostLinkFailure("host_gone", "the host has ended", undefined);
const unanswered = () =>
	new HostLinkFailure("write_unanswered", "no answer", undefined);

async function run(seed: number): Promise<void> {
	const draw = drawnFrom(seed);
	const below = (count: number) => Math.floor(draw() * count);
	const one = new Run();
	const { host } = one;
	await one.open("starts");
	host.slow = true;
	/** A write fails with `failure`: `taken` by the CLI all the same, or not. */
	const fail = (failure: Error, taken = false) => {
		// One that stands goes when somebody decides, out of the order.
		for (const each of one.pending)
			if (isGoing(each))
				one.given.find(({ id }) => id === each.id)!.outOfOrder = true;
		if (taken) host.answerUnheard(failure);
		else host.fail(failure);
	};
	const steps: readonly (() => Promise<void> | void)[] = [
		() => one.give("person"),
		() => one.give("person"),
		() => one.give("devhub"),
		() => one.give("devhub", "owned"),
		() => one.give("devhub", "under review"),
		() => one.change(below(4), "edit"),
		() => one.change(below(4), "remove"),
		() => one.change(below(4), "now"),
		() => (host.unanswered > 0 ? host.answer() : undefined),
		() => (host.unanswered > 0 ? host.answer() : undefined),
		() => (host.unanswered > 0 ? host.answer() : undefined),
		() => (host.unanswered > 0 ? fail(refused()) : undefined),
		() => (host.unanswered > 0 ? fail(unanswered(), draw() < 0.5) : undefined),
		() => (one.inTurn ? host.endTurn() : undefined),
		() => (one.inTurn ? host.endTurn() : undefined),
		() => (one.inTurn ? host.endTurn() : undefined),
		() => (one.inTurn ? host.failTurn() : undefined),
		() => (one.inTurn ? undefined : host.says({ type: "text", text: "Hm." })),
		() => one.clock.advance(RESAY_MS),
		() => one.clock.advance(LOOP_MS),
		() => void one.loop("set"),
		() => {
			while (host.unanswered > 0) fail(unanswered(), draw() < 0.5);
			host.end();
		},
		() => one.again("starts", () => draw() < 0.5),
		() => one.again("goes on", () => draw() < 0.5),
	];
	for (let step = 0; step < STEPS; step += 1) {
		await steps[below(steps.length)]!();
		if (draw() < 0.6) await settle();
	}

	// Everything that can go goes, and somebody decides what stands.
	host.slow = false;
	while (host.unanswered > 0) host.answer();
	await settle();
	await one.loop("stop");
	for (let round = 0; round < 3 * one.given.length + 10; round += 1) {
		while (host.unanswered > 0) host.answer();
		await settle();
		if (one.inTurn) host.endTurn();
		one.clock.advance(RESAY_MS);
		await settle();
		const last = one.conversation.reading().transcript;
		const failed =
			one.pending.length > 0 && one.pending.every((each) => !isGoing(each));
		if (!failed) continue;
		for (const each of one.pending) {
			const given = one.given.find(({ id }) => id === each.id)!;
			if (each.state.kind === "review") await one.agree(each.id, given.text);
			else if (standsHeld(each)) {
				if (host.messages.includes(given.text))
					await one.conversation.removePending(each.id);
				else await one.try(() => one.conversation.sendPendingNow(each.id));
				break;
			}
		}
		await settle();
		// DevHub's words wait for a turn that ends well: the person has one.
		if (!one.inTurn && last.pending.length > 0 && one.pending.length > 0)
			await one.give("person");
	}

	expect(one.pending, "nothing is held for ever").toEqual([]);
	expect(one.empty).toBe(true);
	expect(one.arrived.toSorted(), "each arrives once").toEqual(
		one.given
			.filter((each) => !each.gone)
			.map((each) => each.text)
			.toSorted(),
	);
	for (const { told, gone, text } of one.given)
		if (told !== undefined && !gone)
			expect(told.length, `what became of ${text} is told once`).toBe(1);
	for (const whose of ["person", "devhub"] as const) {
		const order = one.given
			.filter((each) => each.whose === whose && !each.gone && !each.outOfOrder)
			.map((each) => each.text);
		expect(
			host.messages.filter((text) => order.includes(text)),
			`the ${whose}'s in the order they were given`,
		).toEqual(order);
	}
	await one.conversation.stop();
}

describe("held messages, whatever happens in whatever order", () => {
	for (let seed = 1; seed <= RUNS; seed += 1)
		it(`arrive once each, in their order (order ${String(seed)})`, () =>
			run(seed));
});
