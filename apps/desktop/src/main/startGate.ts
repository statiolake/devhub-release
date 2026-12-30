/**
 * What is asked while DevHub starts and has to wait
 * (`docs/window-and-pages.md`, "What starts a program waits for the login
 * shell"). What each step opens is said on the step
 * (`shell/bootstrapShell.ts`), and nowhere else.
 */

import type { Family } from "../ipc/calls.js";
import type { Effect } from "../model/coordinator.js";

/** A page's ask, by its channel and what it gives, or an effect of the model's. */
export type StartAsk =
	| { readonly channel: string; readonly given: readonly unknown[] }
	| { readonly effect: Effect["kind"] };

export type Opened =
	| { readonly effect: Effect["kind"] }
	| { readonly family: Family }
	/** Some calls of one, where `when` takes what is given. */
	| {
			readonly channels: readonly string[];
			readonly when: (given: readonly unknown[]) => boolean;
	  };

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

	begin(): void {
		this.#opened ??= [];
	}

	/**
	 * What waited for `opened` goes now, in the order it came; `"everything"`: the
	 * start is over.
	 */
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

export const startGate = new StartGate();
