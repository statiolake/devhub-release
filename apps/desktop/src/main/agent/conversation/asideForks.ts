/**
 * The side questions a CLI answers on its own process (`aside.ts`): each is a
 * fork of the conversation (a thread, a session) that is asked for, takes one
 * turn and is let go of. Every CLI goes through the same steps; what each step
 * is called, what it is given, and where the answer's words come from are its
 * own (`codex/asideThreads.ts`, `acp/asideSessions.ts`).
 *
 * All that is said of such a fork is this module's, and none of it the
 * conversation's: the adapter hands it each line first. Whose question a reply
 * is about is in the id of DevHub's request, so a journal read back folds to
 * the same answers.
 */

import { ASK_IT_AGAIN } from "../../../model/aside.js";
import type { AsideOutcome } from "../../../model/aside.js";
import { asideFailed, ASIDE_EMPTY, ASK_IN_THE_CONVERSATION } from "./aside.js";
import {
	asideRequestId,
	asideRequestOf,
	type AsideStep,
} from "./asideRequest.js";

export interface AsideForksPorts {
	readonly write: (line: string) => void;
	readonly answered: (question: string, outcome: AsideOutcome) => void;
}

/** A question asked and not answered yet. */
export interface OpenAside {
	/** Its fork, once it is there. */
	fork: string | undefined;
	/** Whether its turn is written: what a fork says before that is the past read back. */
	asked: boolean;
	answer: string;
}

/** A request, as the CLI's protocol has it. */
export interface AsideCall {
	readonly method: string;
	readonly params: unknown;
}

export abstract class AsideForks<Ask> {
	readonly #open = new Map<string, OpenAside>();
	/** Whose each fork is, those let go of too: a late word of one is still not the conversation's. */
	readonly #forks = new Map<string, string>();
	/** What to ask once the fork is there: of the questions this DevHub was asked. */
	readonly #asks = new Map<string, Ask>();

	constructor(private readonly to: AsideForksPorts) {}

	/** The CLI, as the person's sentences name it. */
	protected abstract readonly agent: string;
	/** What every request of the protocol has beside its id. */
	protected abstract readonly envelope: Readonly<Record<string, unknown>>;
	protected abstract forkCall(ask: Ask): AsideCall;
	protected abstract turnCall(ask: Ask, fork: string): AsideCall;
	/** How a fork is let go of; undefined: the CLI has no way. */
	protected abstract leaveCall(fork: string): AsideCall | undefined;
	/** The fork's name in the reply to `forkCall`. Throws `ProtocolMismatch`. */
	protected abstract forkIn(result: unknown): string;
	/** Why there is no answer, where the CLI refused the fork or its turn, with `said`. */
	protected abstract refused(
		step: Exclude<AsideStep, "leave">,
		said: string,
	): string;
	/** The CLI replied to `turnCall`: the turn's end, for one that says it there. Throws `ProtocolMismatch`. */
	protected turnReplied(_question: string, _result: unknown): void {}

	ask(question: string, ask: Ask): void {
		this.#asks.set(question, ask);
		this.#call(question, "fork", this.forkCall(ask));
	}

	/** A request DevHub wrote; whether it was about a question. */
	wrote(id: unknown): boolean {
		const at = asideRequestOf(id);
		if (at === undefined) return false;
		if (at.step === "fork")
			this.#open.set(at.question, {
				fork: undefined,
				asked: false,
				answer: "",
			});
		else if (at.step === "turn") {
			const open = this.#open.get(at.question);
			if (open !== undefined) open.asked = true;
		}
		return true;
	}

	/**
	 * The CLI's reply to a request; whether it was one about a question. One that
	 * cannot be read ends the question, and is thrown (`ProtocolMismatch`) to be
	 * said as any other line is.
	 */
	replied(
		id: unknown,
		reply: { readonly result: unknown } | { readonly refused: string },
	): boolean {
		const at = asideRequestOf(id);
		if (at === undefined) return false;
		const { question, step } = at;
		if (step === "leave") {
			if ("refused" in reply)
				console.warn(
					`[devhub] ${this.agent} keeps a side question's fork: ${reply.refused}`,
				);
		} else if ("refused" in reply)
			this.over(question, {
				kind: "failed",
				reason: this.refused(step, reply.refused),
			});
		else
			try {
				if (step === "turn") this.turnReplied(question, reply.result);
				else this.#forked(question, this.forkIn(reply.result));
			} catch (failure) {
				this.over(question, {
					kind: "failed",
					reason: `${this.agent} の答えを DevHub が読めませんでした。${ASK_IN_THE_CONVERSATION}`,
				});
				throw failure;
			}
		return true;
	}

	/** The process that had them is gone. */
	ended(): void {
		for (const [question, open] of [...this.#open]) {
			// There is nobody left to let go of it.
			open.fork = undefined;
			this.over(question, {
				kind: "failed",
				reason: `答えが届く前に ${this.agent} が止まりました。${ASK_IT_AGAIN}`,
			});
		}
		this.#forks.clear();
		this.#asks.clear();
	}

	/** Whose question the fork `named` is. */
	protected questionOf(named: unknown): string | undefined {
		return typeof named === "string" ? this.#forks.get(named) : undefined;
	}

	/** The oldest question whose fork is not named yet: a CLI may speak of a fork before it says which it is. */
	protected get forking(): string | undefined {
		return [...this.#open].find(([, each]) => each.fork === undefined)?.[0];
	}

	protected openOf(question: string): OpenAside | undefined {
		return this.#open.get(question);
	}

	/** `question`'s fork is there, as `fork`. */
	protected started(question: string, fork: string): void {
		this.#forks.set(fork, question);
		const open = this.#open.get(question);
		if (open !== undefined) open.fork = fork;
	}

	/** The turn ended as it should: its words are the answer. */
	protected done(question: string): void {
		const answer = this.#open.get(question)?.answer.trim() ?? "";
		this.over(
			question,
			answer === ""
				? { kind: "failed", reason: ASIDE_EMPTY }
				: { kind: "answered", answer },
		);
	}

	protected failed(question: string, said: string): void {
		this.over(question, {
			kind: "failed",
			reason: asideFailed(this.agent, said),
		});
	}

	/** It came to `outcome`, if it has not to another: it is told, and the fork let go of. */
	protected over(question: string, outcome: AsideOutcome): void {
		const open = this.#open.get(question);
		if (open === undefined) return;
		this.#open.delete(question);
		this.to.answered(question, outcome);
		const leave =
			open.fork === undefined ? undefined : this.leaveCall(open.fork);
		if (leave !== undefined) this.#call(question, "leave", leave);
	}

	protected write(line: string): void {
		this.to.write(line);
	}

	#forked(question: string, fork: string): void {
		this.started(question, fork);
		const ask = this.#asks.get(question);
		// Read back: whoever asked is gone, and nothing more is asked.
		if (ask === undefined) return;
		this.#asks.delete(question);
		// Given up on while it was forked.
		if (!this.#open.has(question)) return;
		this.#call(question, "turn", this.turnCall(ask, fork));
	}

	#call(question: string, step: AsideStep, call: AsideCall): void {
		this.to.write(
			JSON.stringify({
				...this.envelope,
				id: asideRequestId(question, step),
				...call,
			}),
		);
	}
}
