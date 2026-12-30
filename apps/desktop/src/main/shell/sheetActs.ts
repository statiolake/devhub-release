/**
 * What an answer to a sheet set going: a clone, a new project, a worktree.
 *
 * The sheet waits for it, and the person need not: Escape or a press outside
 * takes the sheet away at any moment and stops nothing. Whether the person
 * still waits is asked when the work gets somewhere, and decides who says its
 * failure (the sheet, under the field that answers it, or a notice here) and
 * whether it takes the person along (`SheetAct.left`): a Workspace opened for
 * somebody who has gone on to other work does not take the window from them.
 */

import type { OpenModal } from "../../ipc/modals.js";
import { cloneDirectoryName } from "../../model/projects.js";
import {
	errorWords,
	NamedFailure,
	namedFailure,
	withSummary,
} from "../../model/failure.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticeOf } from "./notices.js";

export interface SheetActsPorts {
	readonly sheets: () => readonly Pick<OpenModal, "id" | "request">[];
	readonly report: (notice: BoardNotice) => void;
}

export interface SheetAct {
	readonly left: boolean;
}

export interface SheetActWords {
	readonly failed: string;
	/** Asking again is safe and may go otherwise. */
	readonly again?: true;
}

/** By the repository's name: its URL can carry a token. */
export function cloneWords(url: string): SheetActWords {
	return {
		failed: `${cloneDirectoryName(url) ?? "リポジトリ"} をクローンできませんでした。`,
		again: true,
	};
}

export class SheetActs {
	readonly #ports: SheetActsPorts;
	readonly #running = new Set<{ goneBack: boolean }>();

	constructor(ports: SheetActsPorts) {
		this.#ports = ports;
	}

	/**
	 * The person went back from a step that was running, in a sheet that stays. A
	 * sheet does one thing at a time, so what is running is what was left.
	 */
	goneBack(): void {
		for (const running of this.#running) running.goneBack = true;
	}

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

	#said<T>(
		words: SheetActWords,
		work: (act: SheetAct) => Promise<T>,
		error: unknown,
	): NamedFailure {
		const failure = namedFailure(error);
		const { wire } = failure;
		// The want of a secret has a notice of its own (`SecretDesk`).
		if (wire.reported === true || wire.secret !== undefined) return failure;
		// A failure of git's or the disk's names itself in its summary, which is the
		// reason here.
		const said = withSummary(
			{
				...wire,
				code: wire.code === "request_refused" ? "operation_failed" : wire.code,
				detail: errorWords(failure),
			},
			words.failed,
		);
		this.#ports.report(
			noticeOf(
				said,
				words.again === true
					? {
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
