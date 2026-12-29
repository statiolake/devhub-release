/**
 * DevHub's start, as whoever asks something of DevHub meanwhile meets it.
 *
 * The control socket is open before anything else of DevHub is there
 * (`shell/bootstrapShell.ts`), and what answers a request is made last. A
 * request that comes in between waits here, and only here, for the start to
 * end: it is then carried out as if it had just been asked, or refused with
 * why DevHub did not start: what failed, or that it was quit. So nothing
 * behind the socket is ever asked before it is whole.
 *
 * How a wait ends: with the start, at `START_LIMIT_MS`, or with the asking
 * command gone (Ctrl-C), whose request is dropped and never carried out.
 */

import { limitLength } from "../../model/amounts.js";
import { InvariantViolation } from "../../model/invariant.js";
import { Refusal } from "../../model/refusal.js";
import { failureText } from "../../model/failure.js";

/**
 * How long a request waits for the start. The longest step of a start with a
 * limit of its own is the login shell's environment
 * (`LOGIN_ENVIRONMENT_TIMEOUT_MS`); one not over by now hangs.
 */
export const START_LIMIT_MS = 60_000;

/** Whoever waits for the start. */
export interface StartWaiter {
	/** Aborts when it has gone: nothing is carried out for it. */
	readonly gone: AbortSignal;
	/** It waits from now on: told once, and not at all when DevHub is there. */
	readonly held: () => void;
}

type End<Made> = { readonly made: Made } | { readonly refusal: Refusal };

/** `Made`: what the start hands over to whoever waited, whole. */
export class DevhubStart<Made> {
	#end: End<Made> | undefined;
	readonly #waiting = new Set<(end: End<Made>) => void>();

	/** Whether it has ended, one way or the other. */
	get over(): boolean {
		return this.#end !== undefined;
	}

	/** What the start made, for whoever does not wait for it: undefined until then, and where it failed. */
	get made(): Made | undefined {
		return this.#end !== undefined && "made" in this.#end
			? this.#end.made
			: undefined;
	}

	/** DevHub has started, and this is what answers from now on. */
	done(made: Made): void {
		if (this.#end !== undefined)
			throw new InvariantViolation("DevHub's start ended twice");
		this.#finish({ made });
	}

	/**
	 * DevHub did not start. What fails once the start is done is not the
	 * start's: whoever waited has been answered.
	 */
	failed(error: unknown): void {
		if (this.#end !== undefined) return;
		this.#finish({
			refusal: new Refusal(
				`DevHub を起動できなかったため、何もしていません。原因を直して DevHub を起動してから、もう一度実行してください。\n原因: ${failureText(error)}`,
			),
		});
	}

	/**
	 * DevHub was quit before it had started. One quit after that is not the
	 * start's: whoever waited has been answered.
	 */
	quit(): void {
		if (this.#end !== undefined) return;
		this.#finish({
			refusal: new Refusal(
				"DevHub は起動の途中で終了しました。頼まれたことは何もしていません。DevHub を起動してから、もう一度実行してください。",
			),
		});
	}

	#finish(end: End<Made>): void {
		this.#end = end;
		for (const settle of [...this.#waiting]) settle(end);
	}

	/** What the start made, once it is over. Rejects with a refusal in words. */
	async ended(waiter: StartWaiter): Promise<Made> {
		const end = this.#end ?? (await this.#wait(waiter));
		if ("refusal" in end) throw end.refusal;
		return end.made;
	}

	#wait({ gone, held }: StartWaiter): Promise<End<Made>> {
		held();
		return new Promise((resolve) => {
			const settle = (end: End<Made>) => {
				this.#waiting.delete(settle);
				clearTimeout(limit);
				gone.removeEventListener("abort", left);
				resolve(end);
			};
			const left = () => {
				settle({
					refusal: new Refusal(
						"DevHub の起動を待つあいだに取りやめられたため、何もしていません。",
					),
				});
			};
			const limit = setTimeout(() => {
				settle({
					refusal: new Refusal(
						`DevHub の起動が ${limitLength(START_LIMIT_MS)}たっても終わらないため、待つのをやめました。何もしていません。DevHub のウインドウが開くのを確かめてから、もう一度実行してください。開かなければ、DevHub を終了して起動し直してください。`,
					),
				});
			}, START_LIMIT_MS);
			this.#waiting.add(settle);
			gone.addEventListener("abort", left, { once: true });
			if (gone.aborted) left();
		});
	}
}
