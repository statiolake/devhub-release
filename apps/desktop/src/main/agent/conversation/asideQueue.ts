/**
 * The side questions of a conversation being answered: one after another, each
 * to an outcome (`docs/agent-gui.md`, "A question on the side").
 */

import type { KeeperPorts } from "./keeper.js";
import type { IdlePorts } from "./idleWatch.js";
import {
	asideLeft,
	type Aside,
	type AsideOutcome,
} from "../../../model/aside.js";
import { ASIDE_TIMEOUT_MS } from "../../../model/aside.js";
import { failureReason } from "../../failureReason.js";
import {
	ASIDE_TAKEN_AWAY,
	ASIDE_TIMED_OUT,
	asideMessage,
	pairsBefore,
	type AsidePorts,
} from "./aside.js";

/** What answering needs of the conversation the questions are about. */
export interface AsideQueuePorts
	extends AsidePorts,
		Pick<KeeperPorts, "clock" | "transcript">,
		Pick<IdlePorts, "unfollowed" | "failed"> {
	/** Put `message`, question `id`'s, to the session's own CLI, whose answer is an event. */
	readonly request: (id: string, message: string) => Promise<unknown>;
	/** Question `id` came to `outcome`, if it has none by now. */
	readonly settle: (id: string, outcome: AsideOutcome) => Promise<void>;
}

export class AsideQueue {
	readonly #ports: AsideQueuePorts;
	/** Settles once every question asked so far has been answered. */
	#answered: Promise<void> = Promise.resolve();
	#answering: string | undefined;
	/** Who waits for an outcome, to look again at each event. */
	readonly #waits = new Set<() => void>();

	constructor(ports: AsideQueuePorts) {
		this.#ports = ports;
	}

	/** It keeps the CLI up. */
	get busy(): boolean {
		return this.#answering !== undefined;
	}

	add(id: string): void {
		this.#answered = this.#answered
			.then(() => this.#answer(id))
			.catch((error: unknown) => this.#ports.failed(error));
	}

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

	look(): void {
		for (const look of [...this.#waits]) look();
	}

	#find(id: string): Aside | undefined {
		return this.#ports.transcript().asides.find((each) => each.id === id);
	}

	/** The one place that knows there are two ways (`AsideWay`). */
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
		const message = asideMessage(
			aside.question,
			pairsBefore(asides, id),
			session.aside?.tools ?? "none",
		);
		const answered = async (): Promise<AsideOutcome> => {
			if (session.aside?.way === "request") {
				await this.#ports.request(id, message);
				return this.outcome(id);
			}
			return this.#ports.fork({
				sessionId: session.sessionId!,
				model: session.model.current,
				effort: session.effort.current,
				message,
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
