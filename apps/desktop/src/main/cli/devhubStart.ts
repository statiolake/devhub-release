import { type Result, ok, refused } from "../../model/result.js";
/**
 * DevHub's start, as whoever asks something of DevHub meanwhile meets it
 * (`docs/devhub-cli.md`, "While DevHub starts"). A request waits here, and only
 * here, so nothing behind the socket is ever asked before it is whole.
 */

import { limitLength } from "../../model/amounts.js";
import { InvariantViolation } from "../../model/invariant.js";
import { Refusal } from "../../model/refusal.js";
import { failureText } from "../../model/failure.js";

/**
 * The longest step of a start with a limit of its own is the login shell's
 * environment (`LOGIN_ENVIRONMENT_TIMEOUT_MS`); one not over by now hangs.
 */
export const START_LIMIT_MS = 60_000;

export interface StartWaiter {
	/** Aborts when it has gone: nothing is carried out for it. */
	readonly gone: AbortSignal;
	/** It waits from now on. Not told when DevHub is there. */
	readonly held: () => void;
}

type End<Made> = Result<Made, Refusal>;

export class DevhubStart<Made> {
	#end: End<Made> | undefined;
	readonly #waiting = new Set<(end: End<Made>) => void>();

	get over(): boolean {
		return this.#end !== undefined;
	}

	/**
	 * For whoever does not wait: undefined until the start is over, and where it
	 * failed.
	 */
	get made(): Made | undefined {
		return this.#end?.kind === "ok" ? this.#end.value : undefined;
	}

	done(made: Made): void {
		if (this.#end !== undefined)
			throw new InvariantViolation("DevHub's start ended twice");
		this.#finish(ok(made));
	}

	/**
	 * What fails once the start is done is not the start's: whoever waited has
	 * been answered.
	 */
	failed(error: unknown): void {
		if (this.#end !== undefined) return;
		this.#finish(
			refused(
				new Refusal(
					`DevHub を起動できなかったため、何もしていません。原因を直して DevHub を起動してから、もう一度実行してください。\n原因: ${failureText(error)}`,
				),
			),
		);
	}

	quit(): void {
		if (this.#end !== undefined) return;
		this.#finish(
			refused(
				new Refusal(
					"DevHub は起動の途中で終了しました。頼まれたことは何もしていません。DevHub を起動してから、もう一度実行してください。",
				),
			),
		);
	}

	#finish(end: End<Made>): void {
		this.#end = end;
		for (const settle of [...this.#waiting]) settle(end);
	}

	async ended(waiter: StartWaiter): Promise<Made> {
		const end = this.#end ?? (await this.#wait(waiter));
		if (end.kind === "refused") throw end.refusal;
		return end.value;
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
				settle(
					refused(
						new Refusal(
							"DevHub の起動を待つあいだに取りやめられたため、何もしていません。",
						),
					),
				);
			};
			const limit = setTimeout(() => {
				settle(
					refused(
						new Refusal(
							`DevHub の起動が ${limitLength(START_LIMIT_MS)}たっても終わらないため、待つのをやめました。何もしていません。DevHub のウインドウが開くのを確かめてから、もう一度実行してください。開かなければ、DevHub を終了して起動し直してください。`,
						),
					),
				);
			}, START_LIMIT_MS);
			this.#waiting.add(settle);
			gone.addEventListener("abort", left, { once: true });
			if (gone.aborted) left();
		});
	}
}
