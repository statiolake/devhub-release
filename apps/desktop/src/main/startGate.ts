/**
 * What is asked while DevHub starts and has to wait, kept in the order it came
 * and carried out in that order as soon as a step of the start opens it: what
 * the pages ask at their door (`pageIpc.ts`) and what the model asks of the
 * world (`AppController.perform`). What each step opens is said on the step
 * (`shell/bootstrapShell.ts`), and nowhere else.
 *
 * So nothing behind either has to ask whether DevHub has started. A program
 * asked for by another way (a key's command, a new pane's terminal) starts in
 * the environment `childEnvironmentMade` hands over, and so once it is there:
 * nothing starts with the launcher's PATH.
 */

import type { Family } from "../ipc/calls.js";
import type { Effect } from "../model/coordinator.js";

/** A page's ask, by its channel and what it gives, or an effect of the model's. */
export type StartAsk =
	| { readonly channel: string; readonly given: readonly unknown[] }
	| { readonly effect: Effect["kind"] };

/** What of the pages' asks and the model's effects a step opens. */
export type Opened =
	| { readonly effect: Effect["kind"] }
	/** Each call of a family. */
	| { readonly family: Family }
	/** Some calls of one, where `when` takes what is given. */
	| {
			readonly channels: readonly string[];
			readonly when: (given: readonly unknown[]) => boolean;
	  };

/** Calls of `family` by their names; `when`: only given what it takes. */
export function callsOf<F extends Family>(
	family: F,
	names: readonly (keyof F & string)[],
	when: (given: readonly unknown[]) => boolean = () => true,
): Opened {
	return { channels: names.map((name) => family[name]!.channel), when };
}

function opens(opened: Opened, asked: StartAsk): boolean {
	if ("effect" in opened)
		return "effect" in asked && asked.effect === opened.effect;
	if ("effect" in asked) return false;
	return "family" in opened
		? Object.values(opened.family).some(
				(call) => call.channel === asked.channel,
			)
		: opened.channels.includes(asked.channel) && opened.when(asked.given);
}

export class StartGate {
	/** What is open, while DevHub starts; undefined: everything. */
	#opened: Opened[] | undefined;
	#held: { readonly asked: StartAsk; readonly run: () => void }[] = [];

	/** DevHub starts: from now on what no step has opened waits. */
	begin(): void {
		this.#opened ??= [];
	}

	/** What waited for `opened` goes now, in its order; `"everything"`: the start is over. */
	open(opened: readonly Opened[] | "everything"): void {
		if (opened === "everything") this.#opened = undefined;
		else this.#opened?.push(...opened);
		const held = this.#held;
		this.#held = held.filter(({ asked }) => !this.#isOpen(asked));
		for (const { asked, run } of held) if (this.#isOpen(asked)) run();
	}

	#isOpen(asked: StartAsk): boolean {
		return this.#opened?.some((one) => opens(one, asked)) ?? true;
	}

	/** Keep `run` until a step opens what is `asked`; false: it is open. */
	hold(asked: StartAsk, run: () => void): boolean {
		if (this.#isOpen(asked)) return false;
		this.#held.push({ asked, run });
		return true;
	}
}

/** This DevHub's start. */
export const startGate = new StartGate();
