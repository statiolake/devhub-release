/**
 * What an answer to a sheet set going: a clone, a new project, a worktree.
 *
 * The sheet waits for it, and the person need not. Escape or a press outside
 * takes the sheet away at any moment and stops nothing. Whether the person
 * still waits is asked when the work gets somewhere, not told to it at the
 * start, and decides two things:
 *
 * - **How it ends.** While the sheet stands, its failure is the sheet's to
 *   say, under the field that answers it. Once it was left there is no such
 *   place, and it is said here, by a notice.
 * - **Whether it takes the person along** (`SheetAct.left`, the caller's to
 *   read). A Workspace opened for somebody who has gone on to other work is
 *   opened where it does not take the window from them.
 */

import type { ModalRequest } from "../../ipc/modals.js";
import { cloneDirectoryName } from "../../model/projects.js";
import {
	NamedFailure,
	namedFailure,
	withSummary,
} from "../../model/failure.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticeOf } from "./notices.js";

export interface SheetActsPorts {
	/** The sheets that have the keyboard, newest last (`Modals.shown`). */
	readonly sheets: () => readonly {
		readonly id: string;
		readonly request: ModalRequest;
	}[];
	readonly report: (notice: BoardNotice) => void;
}

/** One piece of work under way, as it asks about the sheet it was asked from. */
export interface SheetAct {
	/** The person no longer waits for it. */
	readonly left: boolean;
}

export interface SheetActWords {
	/** What did not happen, when it fails: a whole sentence for a notice. */
	readonly failed: string;
	/** Asking again is safe and may go otherwise: the notice offers 再試行. */
	readonly again?: true;
}

/**
 * A clone that failed. By the repository's name and not its URL, which can
 * carry a token.
 */
export function cloneWords(url: string): SheetActWords {
	return {
		failed: `${cloneDirectoryName(url) ?? "リポジトリ"} をクローンできませんでした。`,
		again: true,
	};
}

export class SheetActs {
	readonly #ports: SheetActsPorts;
	/** Those running, each with whether the person went back from it. */
	readonly #running = new Set<{ goneBack: boolean }>();

	constructor(ports: SheetActsPorts) {
		this.#ports = ports;
	}

	/**
	 * The person went back from a step that was running, in a sheet that stays
	 * (`leaveSheetAct`). A sheet does one thing at a time, so what is running
	 * is what was left.
	 */
	goneBack(): void {
		for (const running of this.#running) running.goneBack = true;
	}

	/** Do `work` for the sheet that asked, and say its failure once nobody waits. */
	async run<T>(
		words: SheetActWords,
		work: (act: SheetAct) => Promise<T>,
	): Promise<T> {
		const sheet = this.#ports.sheets().at(-1)?.id;
		const running = { goneBack: false };
		this.#running.add(running);
		const left = () =>
			running.goneBack ||
			!this.#ports.sheets().some((standing) => standing.id === sheet);
		try {
			return await work({
				get left() {
					return left();
				},
			});
		} catch (error: unknown) {
			if (!left()) throw error;
			throw this.#said(words, work, error);
		} finally {
			this.#running.delete(running);
		}
	}

	/** The failure as the page is told it: said already, so not said there too. */
	#said<T>(
		words: SheetActWords,
		work: (act: SheetAct) => Promise<T>,
		error: unknown,
	): NamedFailure {
		const failure = namedFailure(error);
		const { wire } = failure;
		// The want of a secret has a notice of its own (`SecretDesk`).
		if (wire.reported === true || wire.secret !== undefined) return failure;
		// A failure of git's or the disk's names itself in its summary: that is
		// the reason here, under what did not happen.
		const said = withSummary(
			{
				...wire,
				// Its title says what was being done and did not come about.
				code: wire.code === "request_refused" ? "operation_failed" : wire.code,
				detail: wire.detail ?? wire.summary,
			},
			words.failed,
		);
		this.#ports.report(
			noticeOf(
				said,
				words.again === true
					? {
							// Nobody waits in a sheet for this one either.
							retry: () =>
								work({ left: true }).catch((again: unknown) => {
									this.#said(words, work, again);
								}),
						}
					: {},
			),
		);
		return new NamedFailure({ ...said, reported: true }, { cause: error });
	}
}
