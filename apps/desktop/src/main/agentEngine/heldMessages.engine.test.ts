/**
 * What is held for an Agent, with the engine in another process: main says
 * DevHub's words, the engine writes them, and either can end with anything on
 * its way between them. Whatever is cut where, each arrives once, in its
 * order, what became of it is told once, and main never says there is nothing
 * to come while there is.
 *
 * `conversation/heldQueue.anyOrder.test.ts` has the conversation alone, whose
 * program ends too; here what crosses is the point: the messages are
 * delivered a turn at a time, and each run stops at a random one of them.
 */

import { SLEEP_OFF } from "../agent/conversation/sleepPlan.js";
import { describe, expect, it } from "vitest";
import {
	newPendingId,
	standsHeld,
	type PendingId,
	type PendingMessage,
} from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import { FakeClaudeHost } from "../agent/conversation/claudeHost.testKit.js";
import { beingWritten } from "../agent/conversation/heldMessages.js";
import { RESAY_MS } from "../agent/conversation/heldQueue.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import {
	HandClock,
	memoryRecords,
} from "../agent/conversation/limitResume.testKit.js";
import {
	ConversationRefused,
	ConversationStopped,
} from "../agent/conversation/failures.js";
import { NO_FORK, NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	injectionOf,
	type WordsOutcome,
} from "../agent/conversation/heldRecord.js";
import { EngineClient, type EngineConversation } from "./client.js";
import { HostStreams } from "./streamedHost.testKit.js";
import { fakeChannel, launcher } from "./engine.testKit.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" as AgentId;
const RUNS = 200;
const STEPS = 40;

function drawnFrom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

async function turns(count: number): Promise<void> {
	for (let turn = 0; turn < count; turn += 1)
		await new Promise((resolve) => setImmediate(resolve));
}

interface Given {
	readonly id: PendingId;
	readonly whose: "person" | "devhub";
	/** Whether a restart of DevHub finds it. */
	survives: boolean;
	told: WordsOutcome["kind"][] | undefined;
	readonly text: string;
	/** Whoever gave it was told that it is held. */
	answered: boolean;
	/** Whoever had it said asked for it back, which can be too late. */
	askedBack: boolean;
	/** The person took one that stood away, not knowing whether it had arrived. */
	removed: boolean;
	/** Taken back, or lost with a DevHub that had not said it holds it: it is not to arrive. */
	gone: boolean;
	outOfOrder: boolean;
}

/** DevHub on one Agent, its engine started as often as it dies. */
class Run {
	/** Claude's host on another machine: its journal is read as bytes, on a stream main starts there. */
	readonly host = new FakeClaudeHost();
	readonly #streams = new HostStreams(this.host);
	readonly clock = new HandClock(1_800_000_000_000);
	readonly given: Given[] = [];
	readonly #disk = memoryRecords<readonly PendingMessage[]>();
	#client!: EngineClient;
	#engines!: ReturnType<typeof launcher>["engines"];
	/** Until it is opened, only what is held for the Agent. */
	conversation!: EngineConversation;

	/** DevHub starts, on what is on disk; no conversation is open yet. */
	starts(): void {
		const { engines, launch } = launcher(this.clock);
		this.#engines = engines;
		// A DevHub that ended writes nothing more to disk either.
		const alive = (): boolean => client === this.#client;
		const client = new EngineClient({
			launch,
			here: launch,
			settings: () => ({
				limitResume: { enabled: false, message: "" },
				sleep: SLEEP_OFF,
				goal: { maxChecks: 30 },
				loop: { maxRuns: 100, maxDays: 7 },
			}),
			log: () => undefined,
			now: () => (this.#deaths += 600_000),
			channel: fakeChannel,
		});
		this.#client = client;
		this.conversation = client.conversation(
			AGENT,
			{
				get: (agentId) => this.#disk.get(agentId),
				set: (agentId, record) => {
					if (alive()) this.#disk.set(agentId, record);
				},
			},
			() => undefined,
		);
	}

	/** Words were said to be written before the Agent read as having them. */
	toldBehind = false;
	/** The engine's deaths, as the supervisor's clock: never one too many. */
	#deaths = 0;

	opens(): void {
		if (this.conversation.opened) return;
		const alive = this.#client;
		const refuse = () => Promise.reject(new Error("not on this machine"));
		const host = new Proxy(this.host, {
			get: (target, name) => {
				// A DevHub that ended writes nothing more.
				if (name === "write" && alive !== this.#client)
					return () => Promise.reject(refused());
				const member: unknown = Reflect.get(target, name, target);
				return typeof member === "function"
					? (member as (...args: unknown[]) => unknown).bind(target)
					: member;
			},
		});
		this.conversation.open(
			{ kind: "claude", bootId: "boot", started: {}, hostHere: false },
			{
				prepareHost: refuse,
				cli: refuse,
				cliStarted: () => undefined,
				mayWrite: async () => undefined,
				replaceHost: refuse,
				host: () => host,
				journal: async () => ({
					runtime: this.#streams,
					directory: "/home/user/.devhub/agents/a",
				}),
				goalJudge: NO_GOAL_JUDGE,
				codex: () => undefined,
				asides: NO_FORK,
			},
		);
	}

	#find(id: string): Given {
		return this.given.find((each) => each.id === id)!;
	}

	/** What is held, as main has it. */
	get records(): readonly PendingMessage[] {
		return this.conversation.held;
	}

	/** DevHub's words are to come, or on their way, as main says of the Agent. */
	get saysComing(): boolean {
		const { conversation } = this;
		const injection = injectionOf(
			conversation.held,
			conversation.opened ? conversation.facts() : undefined,
		);
		return injection.coming === true;
	}

	/** The engine dies, or all of DevHub, and the write under way is `took` or not. */
	async dies(which: "engine" | "devhub", took: () => boolean): Promise<void> {
		for (const each of this.records)
			if (beingWritten(each)) this.#find(each.id).outOfOrder = true;
		if (which === "engine" && this.#engines.length === 0) return;
		if (which === "engine") this.#engines.at(-1)!.die(1);
		const kept = this.#disk.get(AGENT) ?? [];
		if (which === "devhub") {
			const before = this.#client;
			this.starts();
			before.dispose();
		}
		while (this.host.unanswered > 0)
			if (took()) this.host.answer();
			else this.host.fail(refused());
		if (which === "engine") return;
		await turns(1);
		for (const each of this.given) {
			const there =
				this.host.messages.includes(each.text) ||
				kept.some(({ id }) => id === each.id);
			if (each.answered && each.survives && !each.gone && !each.askedBack)
				expect(there, `${each.text} is kept over a restart`).toBe(true);
			each.gone = !there;
			// Who asked to be told ended with DevHub.
			each.told = undefined;
		}
	}

	say(how?: "owned" | "under review"): void {
		const told: Given["told"] = how === "owned" ? [] : undefined;
		const text = `devhub ${String(this.given.length)}`;
		const { conversation } = this;
		const id = conversation.say({
			text,
			origin: "orchestrator",
			review: how === "under review",
			...(told === undefined
				? {}
				: {
						settled: (outcome) => {
							told.push(outcome.kind);
							// Between the two it would read as an Agent told nothing.
							if (outcome.kind === "written")
								this.toldBehind ||=
									conversation.facts().written < outcome.written;
						},
					}),
		});
		this.given.push({
			id,
			whose: "devhub",
			survives: how === undefined,
			told,
			text,
			answered: true,
			askedBack: false,
			removed: false,
			gone: false,
			outOfOrder: how === "under review",
		});
		expect(this.saysComing, "coming from when they are said").toBe(true);
		if (how === undefined)
			expect(
				this.#disk.get(AGENT)?.some((each) => each.id === id),
				"on disk once they are said",
			).toBe(true);
	}

	/** The person sends one from the page, which goes on without waiting for the answer. */
	send(): void {
		if (!this.conversation.opened) return;
		const id = newPendingId();
		const text = `person ${String(this.given.length)}`;
		const given: Given = {
			id,
			whose: "person",
			survives: true,
			told: undefined,
			text,
			answered: false,
			askedBack: false,
			removed: false,
			gone: false,
			outOfOrder: false,
		};
		this.given.push(given);
		const { conversation } = this;
		const client = this.#client;
		conversation.send({ id, text, images: [] }).then(
			() => {
				if (client === this.#client) given.answered = true;
			},
			// Its words are the draft's again: they are not to arrive.
			() => {
				if (client === this.#client) given.gone = true;
			},
		);
	}

	async withdraw(id: PendingId): Promise<void> {
		const client = this.#client;
		this.#find(id).askedBack = true;
		const taken = await this.conversation.withdraw(id);
		if (taken && client === this.#client) this.#find(id).gone = true;
	}

	async agree(id: PendingId): Promise<void> {
		const client = this.#client;
		const given = this.#find(id);
		if (await this.conversation.agree(id, given.text))
			if (client === this.#client) given.survives = true;
	}

	async sendNow(id: PendingId): Promise<void> {
		this.#find(id).outOfOrder = true;
		try {
			await this.conversation.sendPendingNow(id);
		} catch (error: unknown) {
			if (
				!(error instanceof ConversationRefused) &&
				!(error instanceof ConversationStopped) &&
				!(error instanceof HostLinkFailure)
			)
				throw error;
		}
	}

	async remove(id: PendingId): Promise<void> {
		await this.conversation.removePending(id);
		const given = this.#find(id);
		given.removed = true;
		given.gone = !this.host.messages.includes(given.text);
	}

	get status() {
		return this.conversation.facts().observation.status;
	}

	stops(): void {
		this.#client.dispose();
	}
}

const refused = () =>
	new HostLinkFailure("host_gone", "the host has ended", undefined);

async function run(seed: number): Promise<void> {
	const draw = drawnFrom(seed);
	const below = (count: number) => Math.floor(draw() * count);
	const one = new Run();
	const { host } = one;
	one.starts();
	host.slow = true;
	const steps: readonly (() => Promise<void> | void)[] = [
		() => one.opens(),
		() => one.send(),
		() => one.say(),
		() => one.say(),
		() => one.say("owned"),
		() => one.say("owned"),
		() => one.say("under review"),
		() => {
			const words = one.records.filter((each) => each.devhub !== undefined);
			const picked = words[below(words.length)];
			if (picked === undefined || host.messages.includes(picked.text)) return;
			void one.withdraw(picked.id);
		},
		() => {
			const review = one.records.find(({ state }) => state.kind === "review");
			if (review !== undefined) void one.agree(review.id);
		},
		() => (host.unanswered > 0 ? host.answer() : undefined),
		() => (host.unanswered > 0 ? host.answer() : undefined),
		() => host.endTurn(),
		() => host.endTurn(),
		() => one.dies("engine", () => draw() < 0.5),
		() => one.dies("devhub", () => draw() < 0.5),
	];
	for (let step = 0; step < STEPS; step += 1) {
		await steps[below(steps.length)]!();
		await turns(below(12));
	}

	host.slow = false;
	one.opens();
	for (let round = 0; round < 3 * one.given.length + 20; round += 1) {
		while (host.unanswered > 0) host.answer();
		await turns(60);
		if (one.status === "working") host.endTurn();
		one.clock.advance(RESAY_MS);
		await turns(60);
		if (one.records.length === 0) break;
		const next = one.records.find(
			(each) => standsHeld(each) || each.state.kind === "review",
		);
		if (next === undefined) continue;
		if (next.state.kind === "review") await one.agree(next.id);
		else if (host.messages.includes(next.text)) await one.remove(next.id);
		else await one.sendNow(next.id);
	}
	await turns(60);
	for (const each of one.given)
		if (each.askedBack && !host.messages.includes(each.text)) each.gone = true;

	expect(one.records, "nothing is held for ever").toEqual([]);
	expect(one.toldBehind, "written, the Agent reads as having them").toBe(false);
	expect(host.messages.toSorted(), "each arrives once").toEqual(
		one.given
			.filter((each) => !each.gone)
			.map((each) => each.text)
			.toSorted(),
	);
	for (const { told, text, gone, removed } of one.given)
		if (told !== undefined)
			expect(told, `what became of ${text}`).toEqual([
				gone || removed ? "withdrawn" : "written",
			]);
	for (const whose of ["person", "devhub"] as const) {
		const order = one.given
			.filter((each) => each.whose === whose && !each.gone && !each.outOfOrder)
			.map((each) => each.text);
		expect(
			host.messages.filter((text) => order.includes(text)),
			`the ${whose}'s in the order they were given`,
		).toEqual(order);
	}
	if (one.status === "working") host.endTurn();
	await turns(60);
	expect(one.saysComing, "nothing is to come at the end").toBe(false);
	one.stops();
}

describe("held messages, the engine in another process", () => {
	for (let seed = 1; seed <= RUNS; seed += 1)
		it(`arrive once each, whatever is cut where (cut ${String(seed)})`, () =>
			run(seed));
});
