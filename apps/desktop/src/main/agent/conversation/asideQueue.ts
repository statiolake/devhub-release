/**
 * The side questions of a conversation being answered (`model/aside.ts`): one
 * after another, each to an outcome, and told to who waits for it. The
 * questions themselves are the transcript's (`Transcript.asides`); what the
 * one that answers is told is `aside.ts`'s.
 */

import type { Clock } from "../../../model/clock.js";
import {
	asideLeft,
	type Aside,
	type AsideOutcome,
	type AsidePair,
} from "../../../model/aside.js";
import { ASIDE_TIMEOUT_MS } from "../../../model/aside.js";
import type { Transcript } from "../../../model/conversation.js";
import { failureReason } from "../../failureReason.js";
import {
	ASIDE_TAKEN_AWAY,
	ASIDE_TIMED_OUT,
	asideMessage,
	pairsBefore,
	type AsidePorts,
} from "./aside.js";

/** What answering needs of the conversation the questions are about. */
export interface AsideQueuePorts extends AsidePorts {
	readonly transcript: () => Transcript;
	readonly clock: Clock;
	/** Whether nothing follows the conversation any more: no answer comes. */
	readonly unfollowed: () => boolean;
	/** Put the question to the session's own CLI, whose answer is an event. */
	readonly request: (
		aside: Aside,
		history: readonly AsidePair[],
	) => Promise<unknown>;
	/** Question `id` came to `outcome`, if it has none by now. */
	readonly settle: (id: string, outcome: AsideOutcome) => Promise<void>;
	/** DevHub's own failure. */
	readonly failed: (error: unknown) => void;
}

export class AsideQueue {
	readonly #ports: AsideQueuePorts;
	/** Settles once every question asked so far has been answered. */
	#answered: Promise<void> = Promise.resolve();
	#answering: string | undefined;
	/** Told of each event, by who waits for an outcome. */
	readonly #waits = new Set<() => void>();

	constructor(ports: AsideQueuePorts) {
		this.#ports = ports;
	}

	/** A question is being answered now, which keeps the CLI up. */
	get busy(): boolean {
		return this.#answering !== undefined;
	}

	/** Have `id`, one of the transcript's, answered after those before it. */
	add(id: string): void {
		this.#answered = this.#answered
			.then(() => this.#answer(id))
			.catch((error: unknown) => this.#ports.failed(error));
	}

	/** What became of a question, once something has. */
	outcome(id: string): Promise<AsideOutcome> {
		return new Promise((resolve) => {
			const look = () => {
				const aside = this.#find(id);
				const outcome =
					aside === undefined
						? { kind: "failed" as const, reason: ASIDE_TAKEN_AWAY }
						: this.#ports.unfollowed()
							? asideLeft(aside).outcome
							: aside.outcome;
				if (outcome === undefined) return;
				this.#waits.delete(look);
				resolve(outcome);
			};
			this.#waits.add(look);
			look();
		});
	}

	/** Who waits for an outcome looks again: one may be there, or never come. */
	look(): void {
		for (const look of [...this.#waits]) look();
	}

	#find(id: string): Aside | undefined {
		return this.#ports.transcript().asides.find((each) => each.id === id);
	}

	/**
	 * Have `id` answered, the one place that knows there are two ways: the
	 * session's own CLI, whose answer is an event of its adapter's, or a fork
	 * of DevHub's, whose answer is kept as the question was. Always comes to an
	 * outcome, within `ASIDE_TIMEOUT_MS`.
	 */
	async #answer(id: string): Promise<void> {
		const { asides, session } = this.#ports.transcript();
		const aside = this.#find(id);
		// Taken away while it waited for the one before it.
		if (aside === undefined || this.#ports.unfollowed()) return;
		this.#answering = id;
		let disarm = () => {};
		const deadline = new Promise<AsideOutcome>((resolve) => {
			disarm = this.#ports.clock.after(ASIDE_TIMEOUT_MS, () =>
				resolve({ kind: "failed", reason: ASIDE_TIMED_OUT }),
			);
		});
		const history = pairsBefore(asides, id);
		const answered = async (): Promise<AsideOutcome> => {
			if (session.aside?.way === "request") {
				await this.#ports.request(aside, history);
				return this.outcome(id);
			}
			return this.#ports.fork({
				session: session.sessionId!,
				model: session.model.current,
				effort: session.effort.current,
				message: asideMessage(
					aside.question,
					history,
					session.aside?.tools ?? "none",
				),
			});
		};
		const outcome = await Promise.race([
			answered().catch(
				(error: unknown): AsideOutcome => ({
					kind: "failed",
					reason: failureReason(error, "a side question was not answered"),
				}),
			),
			deadline,
		]);
		disarm();
		this.#answering = undefined;
		await this.#ports.settle(id, outcome);
	}
}
