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
	| {
			readonly kind: "call";
			readonly channel: string;
			readonly given: readonly unknown[];
	  }
	| { readonly kind: "effect"; readonly effect: Effect["kind"] };

export type Opened =
	| { readonly kind: "everything" }
	| { readonly kind: "effect"; readonly effect: Effect["kind"] }
	| { readonly kind: "family"; readonly family: Family }
	/** Some calls of one, where `when` takes what is given. */
	| {
			readonly kind: "calls";
			readonly channels: readonly string[];
			readonly when: (given: readonly unknown[]) => boolean;
	  };

/** Opened by the start's last step. */
export const EVERYTHING: Opened = { kind: "everything" };

export function callsOf<F extends Family>(
	family: F,
	names: readonly (keyof F & string)[],
	when: (given: readonly unknown[]) => boolean = () => true,
): Opened {
	return {
		kind: "calls",
		channels: names.map((name) => family[name]!.channel),
		when,
	};
}

function opens(opened: Opened, asked: StartAsk): boolean {
	if (opened.kind === "everything") return true;
	if (opened.kind === "effect")
		return asked.kind === "effect" && asked.effect === opened.effect;
	if (asked.kind === "effect") return false;
	return opened.kind === "family"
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
	 * What waited for `opened` goes now, in the order it came.
	 */
	open(opened: readonly Opened[]): void {
		this.#opened?.push(...opened);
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
