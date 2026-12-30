/**
 * The operations on the model, one queue for them all: an intent is given to
 * the coordinator, what it emits is drained, the completions come back in, and
 * whoever asked is answered once the operation is over.
 */

import { STATE_FILE } from "../../model/stateFile.js";
import type { AppCoordinator, Effect } from "../../model/coordinator.js";
import {
	type IntentOutcome,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import {
	errorWireAt,
	NamedFailure,
	namedFailure,
} from "../../model/failure.js";
import { CLOSE_BUDGET_MS } from "./cleanupDeadline.js";
import { completionRefusal, refusedCompletion } from "./completionRefusal.js";
import { crash, isInvariantViolation } from "./invariant.js";
import { pagesClosed } from "./lifecycle.js";
import { retryAction } from "./noticeBoard.js";
import { type AgentId, mintId, type OperationId } from "../../model/ids.js";
import { noticeOf, type Notices } from "./notices.js";
import {
	type RunningDeadline,
	operationDeadline,
} from "./operationDeadline.js";
import type { SecretsWiring } from "./secretsWiring.js";

const INNER_WORK = "DevHub の内部処理";

export const RETRIED_AFTER_SIGNUP = "登録したあとの再試行";

/**
 * How long the page waits for a deferred operation before it is a failure.
 *
 * *Derived* from the cleanup budget, not chosen beside it. A shorter one would
 * be past before two unresponsive steps and any real work are, and its generic
 * `operation_timed_out` would take the place of `close_editor_unresponsive` or
 * `close_terminal_unknown`, the only ones that say *what* did not answer. The
 * margin is for the work either side of the steps.
 */
const OPERATION_TIMEOUT_MS = CLOSE_BUDGET_MS + 20_000;

const MAX_DRAIN_ROUNDS = 512;

interface OperationUnderWay {
	readonly promise: Promise<IntentOutcome>;
	readonly settle: (outcome: IntentOutcome) => void;
	readonly fail: (error: unknown) => void;
	readonly deadline: RunningDeadline;
}

export interface OperationsPorts {
	readonly coordinator: AppCoordinator;
	readonly notices: Notices;
	readonly secrets: SecretsWiring;
	/** Whether an Agent's start waits for the person's trust now. */
	readonly waitsForTrust: (agentId: AgentId) => boolean;
	/** The projection is to be sent, and all that follows it told. */
	readonly moved: () => void;
	readonly perform: (effect: Effect) => Promise<void>;
}

export class Operations {
	readonly #ports: OperationsPorts;

	#draining = false;
	/** Page requests still waiting on a deferred chain. */
	readonly #pendingRequests = new Map<OperationId, OperationUnderWay>();
	readonly #effectsInFlight = new Map<Promise<void>, Effect["kind"]>();

	constructor(ports: OperationsPorts) {
		this.#ports = ports;
	}

	/**
	 * An intent of DevHub's own, made here and now, with nobody waiting for what
	 * it goes on to. What refuses it is thrown to whoever raised it.
	 */
	apply(intent: UserIntent): void {
		try {
			this.#ports.coordinator.dispatchUser(intent, mintId<OperationId>());
		} finally {
			this.#drain();
		}
	}

	/** `apply`, for one nothing goes on from: a refusal is said to the person. */
	dispatchOwn(intent: UserIntent): void {
		try {
			this.apply(intent);
		} catch (error) {
			// Which intent is the program's word.
			console.error(`[devhub] own intent ${intent.kind} failed`);
			this.#ports.notices.sayFailure(INNER_WORK)(error);
		}
	}

	/**
	 * An intent somebody waits for: made before this returns, and answered once
	 * the operation it became is over; `began` is told that one before anything of
	 * it is carried out. A failure is drawn here, once, and rejects marked as
	 * drawn (`refusedCompletion`), always a `NamedFailure`.
	 *
	 * The answer is taken hold of before the chain is allowed to run: an effect
	 * that fails before it waits for anything completes inside the drain, and a
	 * waiter registered after that is one for an operation that already ended,
	 * which nothing settles.
	 */
	async dispatch(
		intent: UserIntent,
		began: (operation: OperationId) => void = () => undefined,
	): Promise<IntentOutcome> {
		let outcome: IntentOutcome;
		const operation = mintId<OperationId>();
		try {
			outcome = this.#ports.coordinator.dispatchUser(intent, operation);
		} catch (error) {
			this.#drain();
			const refusal = refusedCompletion(error, false);
			if (refusal.kind === "crash") throw namedFailure(error);
			if (refusal.publish)
				this.#ports.notices.report(noticeOf(refusal.publish));
			throw namedFailure(refusal.rejection);
		}
		const answer = this.#awaitOutcome(outcome);
		began(operation);
		this.#drain();
		return answer;
	}

	/**
	 * `said`: the notice its failure was already drawn as (`failOperation`), which
	 * the request's rejection carries to `askedAgain`.
	 */
	accept(event: ProviderEvent, said?: number): void {
		const id = event.token.operationId;
		try {
			const outcome = this.#ports.coordinator.acceptProviderEvent(event);
			this.settle(id, outcome);
		} catch (error) {
			const refusal = completionRefusal(event, error);
			if (refusal.kind === "crash") {
				crash(error);
				this.#reject(id, error);
			} else {
				// One for the want of a secret is drawn already, by the desk the reader
				// told (`SecretDesk.missing`).
				const drawn =
					refusal.publish === undefined || refusal.publish.secret !== undefined
						? said
						: this.#ports.notices.report(noticeOf(refusal.publish));
				if (
					drawn !== undefined &&
					typeof refusal.rejection === "object" &&
					refusal.rejection !== null
				)
					this.#ports.notices.drew(refusal.rejection, drawn);
				this.#reject(id, refusal.rejection);
			}
		}
		this.#drain();
	}

	/**
	 * Wait for a deferred operation to reach an answer. The model answers one act
	 * of the page ("close this workspace") with a chain: inspect, then maybe a
	 * confirmation, then cleanup, then a save. Every link keeps the operation's
	 * identity, so the page's call resolves to whatever that identity finally
	 * produced.
	 */
	#awaitOutcome(outcome: IntentOutcome): Promise<IntentOutcome> {
		if (outcome.kind !== "deferred") {
			return Promise.resolve(outcome);
		}
		const existing = this.#pendingRequests.get(outcome.operationId);
		if (existing) {
			return existing.promise;
		}
		let settle: (value: IntentOutcome) => void = () => undefined;
		let fail: (error: unknown) => void = () => undefined;
		const promise = new Promise<IntentOutcome>((resolve, reject) => {
			settle = resolve;
			fail = reject;
		});
		// An operation nothing ever completes becomes a visible failure, not a page
		// waiting forever.
		const id = outcome.operationId;
		const deadline = operationDeadline(
			OPERATION_TIMEOUT_MS,
			() => this.#waitingOnTrust(id) || this.#ports.coordinator.hasOwnTime(id),
			() => {
				this.#reject(id, new NamedFailure(errorWireAt("operation_timed_out")));
			},
		);
		this.#pendingRequests.set(id, {
			promise,
			settle,
			fail,
			deadline,
		});
		return promise;
	}

	#waitingOnTrust(id: OperationId): boolean {
		const agentId = this.#ports.coordinator.agentOf(id);
		return agentId !== undefined && this.#ports.waitsForTrust(agentId);
	}

	settle(id: OperationId, outcome: IntentOutcome): void {
		const pending = this.#pendingRequests.get(id);
		if (!pending) return;
		if (outcome.kind === "deferred") {
			if (outcome.operationId === id) {
				// The same operation, one link further along.
				return;
			}
			this.#pendingRequests.delete(id);
			this.#pendingRequests.set(outcome.operationId, pending);
			return;
		}
		this.#pendingRequests.delete(id);
		pending.deadline.cancel();
		pending.settle(outcome);
	}

	#reject(id: OperationId, error: unknown): void {
		const pending = this.#pendingRequests.get(id);
		if (!pending) return;
		this.#pendingRequests.delete(id);
		pending.deadline.cancel();
		pending.fail(namedFailure(error));
	}

	/**
	 * Move everything the coordinator has emitted since the last drain. Performing
	 * an effect can feed a completion back in, which emits more: the outer drain
	 * takes that in its next round, and the inner call just returns.
	 */
	#drain(): void {
		if (this.#draining) return;
		// The runtimes the effects would run on are being let go of, and there is no
		// page to draw on (`docs/process-model.md`, "Quitting").
		if (pagesClosed()) {
			this.#drainAfterPagesClosed();
			return;
		}
		this.#draining = true;
		try {
			// One dispatch settles in a handful of rounds. A chain that does not is a
			// cycle, which would spin the main thread: the app would stop answering
			// anything, its own window included.
			for (let round = 0; ; round += 1) {
				if (round > MAX_DRAIN_ROUNDS) {
					throw new Error(
						"the coordinator did not settle: an effect chain is cycling",
					);
				}
				const events = this.#ports.coordinator.take();
				if (events.length === 0) break;
				let moved = false;
				const effects: Effect[] = [];
				for (const event of events) {
					switch (event.kind) {
						case "snapshot":
							moved = true;
							break;
						case "error":
							this.#ports.notices.report(noticeOf(event.error.wire));
							break;
						case "effect":
							effects.push(event.effect);
							break;
						case "operation_completed":
							// A chain may end without a provider event of its own (a reconcile
							// superseded by a newer one): the request that started it is answered
							// here rather than left to time out.
							if (
								!this.#ports.coordinator.hasPending(event.token.operationId)
							) {
								this.settle(event.token.operationId, {
									kind: "noop",
									snapshot: this.#ports.coordinator.snapshot(),
								});
							}
							break;
					}
				}
				if (moved) this.#ports.moved();
				for (const effect of effects) {
					// Effects run in loops, so a kind that fails is one notice while it fails,
					// under its own key, and the next of its kind that succeeds ends it.
					const key = `effect:${effect.kind}`;
					const performed = this.#ports.perform(effect).then(
						() => {
							this.#ports.notices.resolve(key);
						},
						(error: unknown) => {
							if (isInvariantViolation(error)) {
								crash(error);
								return;
							}
							// Which effect is the program's word.
							console.error(`[devhub] effect ${effect.kind} failed`);
							this.#ports.notices.sayFailure(INNER_WORK, {
								key,
								kind: "effect",
							})(error);
						},
					);

					this.#effectsInFlight.set(performed, effect.kind);
					void performed.finally(() => {
						this.#effectsInFlight.delete(performed);
					});
				}
			}
		} finally {
			this.#draining = false;
		}
	}

	/** The events are taken and said, instead of performed or published. */
	#drainAfterPagesClosed(): void {
		for (const event of this.#ports.coordinator.take()) {
			if (event.kind === "effect" && event.effect.kind === "persist_state")
				// The state was written before the pages closed: a change after that is one
				// the quit does not keep. Said as the loss it may be, not as routine.
				console.warn(
					`[devhub] quit: the model moved after DevHub closed its pages; that change is not written to ${STATE_FILE}`,
				);
			else if (event.kind === "effect")
				console.log(
					`[devhub] quit: ${event.effect.kind} after DevHub closed its pages: not carried out`,
				);
			else if (event.kind === "error")
				this.#ports.notices.report(noticeOf(event.error.wire));
		}
	}

	/**
	 * Wait, at most `withinMs`, until no effect is under way, and name the ones
	 * still running then. Until none is, not for the ones under way when it began:
	 * an effect that ends moves the model, and the effects that move starts (a
	 * `persist_state` among them) are waited for as well.
	 */
	async effectsEnded(withinMs: number): Promise<void> {
		if (this.#effectsInFlight.size === 0) return;
		let timer: NodeJS.Timeout | undefined;
		let late = false;
		const deadline = new Promise<void>((resolve) => {
			timer = setTimeout(() => {
				late = true;
				resolve();
			}, withinMs);
		});
		while (this.#effectsInFlight.size > 0 && !late)
			await Promise.race([
				Promise.allSettled([...this.#effectsInFlight.keys()]),
				deadline,
			]);
		clearTimeout(timer);
		if (!late) return;
		const kinds = new Map<string, number>();
		for (const kind of this.#effectsInFlight.values())
			kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
		console.warn(
			`[devhub] quit: ${[...kinds].map(([kind, count]) => `${kind} ×${String(count)}`).join(", ")} still under way after ${String(withinMs)} ms; left to end with the runtimes`,
		);
	}

	/**
	 * A request the person made from the picker, whose failure's 再試行 asks it
	 * again: the same open, same place, same agent. Offered on the notice main
	 * drew the failure as; one main did not draw is the page's to say. A failure
	 * the retry meets is drawn like the first, with its own 再試行; one nothing
	 * drew is said here.
	 */
	async askedAgain<T>(request: () => Promise<T>): Promise<T> {
		try {
			return await this.onceRegistered(request);
		} catch (error: unknown) {
			const said = this.#ports.notices.drawnAs(error);
			if (said !== undefined)
				this.#ports.notices.board.offer(
					said,
					retryAction(() =>
						this.askedAgain(request).catch(
							this.#ports.notices.sayFailure("開く操作の再試行"),
						),
					),
				);
			throw error;
		}
	}

	/**
	 * A request of the person's, asked again by itself once the secret it was
	 * refused for the want of is registered: the notice that says the secret is
	 * missing (`SecretDesk`) is what offers to go on, so none offers a retry that
	 * would meet the same.
	 */
	async onceRegistered<T>(request: () => Promise<T>): Promise<T> {
		try {
			return await request();
		} catch (error: unknown) {
			const secret =
				error instanceof NamedFailure ? error.wire.secret : undefined;
			if (secret !== undefined)
				this.#ports.secrets.desk.then(secret, () => {
					void this.onceRegistered(request).catch(
						this.#ports.notices.sayFailure(RETRIED_AFTER_SIGNUP),
					);
				});
			throw error;
		}
	}
}
