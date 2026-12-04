/**
 * Everything waiting for the person's trust, asked once.
 *
 * Each Agent that is about to start hands `ask` what it needs answered
 * (`agent/folderTrust.ts`). The first request opens the one question (the
 * picker page's `trust-review` sheet); a request that arrives while it is
 * open joins it, as more rows on the same sheet, keeping whatever the
 * person has already checked. Two Agents asking the same thing (one
 * repository, the same configuration) share one row, and one answer
 * settles both.
 *
 * The answer is the set of rows checked, each repository or folder row with
 * the scope chosen for it (the row alone, or everything under one of its
 * folders above). A row nobody checked is a no; so
 * is every row when the question is cancelled or closed some other way.
 * Every row starts unchecked: a person who presses Return without reading
 * has trusted nothing, which is the stance the native dialog this replaces
 * took with its default button, and a row that joins while the person's
 * hand is on Return can never be trusted by that keypress.
 */

import { hostname } from "node:os";
import type {
	TrustAnswerWire,
	TrustItemWire,
	TrustReviewEntryWire,
	TrustReviewWire,
} from "../../ipc/trust.js";
import type { TrustAnswer, TrustRequest } from "../agent/folderTrust.js";

/** Where the question is drawn. */
export interface TrustPresenter {
	/** Put the question up. */
	open(review: TrustReviewWire): void;
	/** It has more rows: redraw it in place, the person's checks kept. */
	update(review: TrustReviewWire): void;
	/** Take it down, answered. */
	close(): void;
}

interface Waiter {
	readonly keys: readonly string[];
	readonly resolve: (answers: readonly TrustAnswer[]) => void;
	readonly reject: (error: unknown) => void;
}

interface Batch {
	readonly id: string;
	readonly entries: Map<
		string,
		{ item: TrustItemWire; readonly requesters: string[] }
	>;
	readonly waiters: Waiter[];
}

export class TrustBroker {
	readonly #presenter: TrustPresenter;
	readonly #newId: () => string;
	#open: Batch | undefined;

	constructor(presenter: TrustPresenter, newId: () => string) {
		this.#presenter = presenter;
		this.#newId = newId;
	}

	/** The question for `request`'s items, with every other one waiting. */
	ask(request: TrustRequest): Promise<readonly TrustAnswer[]> {
		const opening = this.#open === undefined;
		const batch: Batch = this.#open ?? {
			id: this.#newId(),
			entries: new Map(),
			waiters: [],
		};
		this.#open = batch;
		for (const item of request.items) {
			const entry = batch.entries.get(item.key);
			if (entry === undefined) {
				batch.entries.set(item.key, {
					item,
					requesters: [request.requester],
				});
			} else {
				if (!entry.requesters.includes(request.requester))
					entry.requesters.push(request.requester);
				// A server one waiting Agent cannot start without is required,
				// whoever else is also waiting on it.
				if (
					entry.item.kind === "mcp-server" &&
					item.kind === "mcp-server" &&
					item.required &&
					!entry.item.required
				)
					entry.item = { ...entry.item, required: true };
			}
		}
		const answered = new Promise<readonly TrustAnswer[]>((resolve, reject) => {
			batch.waiters.push({
				keys: request.items.map((item) => item.key),
				resolve,
				reject,
			});
		});
		try {
			if (opening) this.#presenter.open(wire(batch));
			else this.#presenter.update(wire(batch));
		} catch (error: unknown) {
			// Nowhere to ask is not an answer: the batch goes, and every
			// Agent waiting on it fails with why.
			this.#open = undefined;
			for (const waiter of batch.waiters) waiter.reject(error);
			return answered;
		}
		return answered;
	}

	/**
	 * The person's answer: the rows they checked. A batch that is not the
	 * one open, a row it does not have, or a parent that is not one of the
	 * row's folders above, throws: an answer to a question nobody asked is
	 * not taken as a yes to anything.
	 */
	answer(batchId: string, checked: readonly TrustAnswerWire[]): void {
		const batch = this.#current(batchId);
		const answers = new Map<string, TrustAnswer>();
		for (const { key, parent } of checked) {
			const entry = batch.entries.get(key);
			if (entry === undefined) {
				throw new Error(`the trust question has no row ${JSON.stringify(key)}`);
			}
			if (
				parent !== undefined &&
				(entry.item.kind !== "unit" || !entry.item.ancestors.includes(parent))
			) {
				throw new Error(
					`${JSON.stringify(parent)} is not a folder the row ${JSON.stringify(key)} can be trusted under`,
				);
			}
			answers.set(
				key,
				parent === undefined ? { trusted: true } : { trusted: true, parent },
			);
		}
		this.#settle(batch, answers);
		this.#presenter.close();
	}

	/**
	 * The question went without an answer: Cancel, Escape, or closed under
	 * it. Everything in it is a no. A batch already settled is ignored: that
	 * is the close that follows an answer.
	 */
	cancelled(batchId: string): void {
		if (this.#open?.id !== batchId) return;
		this.#settle(this.#open, new Map());
	}

	/** The question as it is drawn now, for a test. */
	current(): TrustReviewWire | undefined {
		return this.#open === undefined ? undefined : wire(this.#open);
	}

	#current(batchId: string): Batch {
		const batch = this.#open;
		if (batch?.id !== batchId) {
			throw new Error(
				`the trust question ${JSON.stringify(batchId)} is not the one open`,
			);
		}
		return batch;
	}

	#settle(batch: Batch, checked: ReadonlyMap<string, TrustAnswer>): void {
		this.#open = undefined;
		for (const waiter of batch.waiters) {
			waiter.resolve(
				waiter.keys.map((key) => checked.get(key) ?? { trusted: false }),
			);
		}
	}
}

function wire(batch: Batch): TrustReviewWire {
	return {
		batchId: batch.id,
		hostname: hostname(),
		entries: [...batch.entries.values()].map(
			(entry): TrustReviewEntryWire => ({
				item: entry.item,
				requesters: [...entry.requesters],
			}),
		),
	};
}
