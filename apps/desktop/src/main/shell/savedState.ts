/**
 * DevHub's own state as `state.json` keeps it: the model taken into it when the
 * model asks to be saved, what else changes in it, and a file that could not be
 * written.
 */

import type { AppModel, AppSnapshot } from "../../model/appModel.js";
import type { EffectOf } from "../../model/coordinator.js";
import type { ProviderEvent } from "../../model/intents.js";
import { applySnapshot } from "../../model/stateProjection.js";
import {
	droppedHeldAgents,
	droppedHeldNotice,
} from "../../model/snapshotKeys.js";
import type { JsonStateStore } from "../storage/stateStore.js";
import { StateError } from "../../model/stateReading.js";
import type { PersistedAppState } from "../../model/stateRecord.js";
import {
	errorWireAt,
	failureText,
	stateNotSaved,
	withDetail,
} from "../../model/failure.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import { SaveCoalescer } from "../storage/saveCoalescer.js";
import { noticeOf, type Notices } from "./notices.js";
import { heldSource } from "./snapshotKeys.js";
import { workspaceMachines } from "./workspaceMachines.js";

/**
 * A save of `state.json` that failed: one notice while saves fail, ended by
 * the next that lands (`SavedState.write`).
 */
const STATE_NOT_SAVED = "state_not_saved";

/**
 * What `state.json` keeps that the model does not hold: each is changed where
 * it comes about, through `SavedState` and no other way.
 */
type BesidesModel =
	| "agent_aliases"
	| "recently_closed"
	| "removed_worktrees"
	| "session_machines"
	| "session_names"
	| "shutdown"
	| "tmux";

/** The state for one that keeps something of its own in it. */
export type StateBesidesModel = Pick<
	SavedState,
	"change" | "changeNow" | "current"
>;

export interface SavedStatePorts {
	readonly store: JsonStateStore;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What of it is saved. */
	readonly snapshot: () => AppSnapshot;
	readonly notices: Notices;
	readonly accept: (event: ProviderEvent) => void;
	/** The model is about to be taken into the state, which is still what the last save left. */
	readonly beforeTaken: () => void;
	/** It is taken: the file is written with what this puts in the state. */
	readonly taken: () => void;
}

/** What `state.json` holds, and each way it is written. */
export class SavedState {
	readonly #ports: SavedStatePorts;
	#current: PersistedAppState;
	/**
	 * The model's saves, one running and one waiting at most: a burst of
	 * revisions (a busy Agent round) is one save after the one in progress,
	 * not one save each. See `saveCoalescer.ts`.
	 */
	readonly #saves = new SaveCoalescer(() => this.#takeModel());

	constructor(state: PersistedAppState, ports: SavedStatePorts) {
		this.#current = state;
		this.#ports = ports;
	}

	/** The state as the next write of the file has it. Changed by `change` alone. */
	get current(): Readonly<PersistedAppState> {
		return this.#current;
	}

	/**
	 * What the state keeps besides the model, changed: written with the next
	 * save, whoever asks for it.
	 */
	change<Key extends BesidesModel>(
		key: Key,
		next: (was: PersistedAppState[Key]) => PersistedAppState[Key],
	): void {
		this.#current[key] = next(this.#current[key]);
	}

	/**
	 * `change`, for one no save need follow: written now, if it changed
	 * anything. A failure is said under `STATE_NOT_SAVED` with 「再試行」, which
	 * writes the state as it is then (a whole file, written again).
	 */
	changeNow<Key extends BesidesModel>(
		key: Key,
		next: (was: PersistedAppState[Key]) => PersistedAppState[Key],
	): void {
		const was = this.#current[key];
		this.change(key, next);
		if (this.#current[key] !== was) this.#said(this.write());
	}

	/** The model as it is now, saved: once the save in progress is over. */
	saveModel(): Promise<void> {
		return this.#saves.request();
	}

	async persist({ token }: EffectOf<"persist_state">): Promise<void> {
		try {
			await this.saveModel();
		} catch (error) {
			// A save that did not happen is reported as degraded, so the model can
			// roll back a close that depended on it rather than believing it landed
			// — and the reason it did not happen goes with it, because a save that
			// says only "changes could not be saved" tells the reader neither
			// which file nor what went wrong with it.
			//
			// It is *not* also published here. Reporting it twice put two
			// different sentences for one failure on the page — this one, and the
			// coordinator's — and the page then had to pick, which it did by
			// showing whichever arrived last.
			this.#ports.accept({
				type: "state_persistence_failed",
				token,
				reason: this.#reasonOf(error),
			});
			return;
		}
		this.#ports.accept({ type: "state_persisted", token });
	}

	async #takeModel(): Promise<void> {
		noteMainActivity("state save");
		this.#ports.beforeTaken();
		const next = applySnapshot(this.#current, this.#ports.snapshot());
		// A held Agent's record goes with its Workspace: said, once.
		const dropped = droppedHeldAgents(this.#current, next);
		this.#current = next;
		if (dropped.length > 0) {
			const text = droppedHeldNotice(dropped);
			console.warn(`[devhub] ${text}`);
			this.#ports.notices.report(
				noticeOf(withDetail(errorWireAt("state_migrated"), text)),
			);
			for (const agentId of dropped)
				this.#ports.notices.resolve(heldSource(agentId));
		}
		this.#ports.taken();
		await this.write();
	}

	/**
	 * Write the state file, with the machines DevHub owns sessions on brought
	 * up to date.
	 *
	 * Every save goes through here, because "this DevHub has owned sessions on
	 * that machine" becomes true the moment a Workspace is open on it and there
	 * is no later moment at which anything else would notice. The list only
	 * grows here; the sweep is the one thing that shortens it, and only for a
	 * machine it found clean and unused.
	 */
	async write(): Promise<void> {
		this.change("session_machines", (was) => [
			...new Set([...was, ...workspaceMachines(this.#ports.model())]),
		]);
		await this.#ports.store.saveState(this.#current);
		// Saved: a save that failed before (`STATE_NOT_SAVED`) is over.
		this.#ports.notices.resolve(STATE_NOT_SAVED);
	}

	/**
	 * `saveModel` with nobody waiting for it: a failure is said as `changeNow`'s
	 * is, and not through `Notices.sayFailure`. It has its own words (the file,
	 * and why), and what is tried again is the write, not the model's taking.
	 */
	saveModelSaid(): void {
		this.#said(this.saveModel());
	}

	#said(saving: Promise<void>): void {
		saving.catch((error: unknown) => {
			this.#ports.notices.report(
				noticeOf(stateNotSaved(this.#reasonOf(error)), {
					key: STATE_NOT_SAVED,
					retry: () => {
						this.#said(this.write());
					},
				}),
			);
		});
	}

	/**
	 * What to tell the person about a save that did not happen.
	 *
	 * The store's own failures already name the file and the reason; anything
	 * else is a trouble in the projection, and saying which file it was going to
	 * and what threw is still more than the reader had before.
	 */
	#reasonOf(error: unknown): string {
		if (error instanceof StateError) {
			return error.describe(this.#ports.store.path);
		}
		return `${this.#ports.store.path}: ${failureText(error)}`;
	}
}
