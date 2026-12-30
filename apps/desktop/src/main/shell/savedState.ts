import type { AppModel, AppSnapshot } from "../../model/appModel.js";
import type { EffectOf } from "../../model/coordinator.js";
import {
	droppedHeldNotice,
	type SnapshotKeysKept,
} from "../../model/snapshotKeys.js";
import type { StateFile } from "../storage/stateFile.js";
import { StateError } from "../../model/stateReading.js";
import type { BesidesModel } from "../../model/stateRecord.js";
import { failureText, stateNotSaved } from "../../model/failure.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import { SaveCoalescer } from "../storage/saveCoalescer.js";
import { noticeOf, type Notices, noticeAbout } from "./notices.js";
import { heldSource } from "./snapshotKeys.js";
import { workspaceMachines } from "./workspaceMachines.js";
import type { Operations } from "./operations.js";

const STATE_NOT_SAVED = "state_not_saved";

/** What keeps something of its own in the state uses of it. */
export type StateBesidesModel = Pick<
	SavedState,
	"change" | "changeNow" | "current"
>;

export interface SavedStatePorts {
	readonly model: () => AppModel;
	readonly snapshot: () => AppSnapshot;
	readonly notices: Notices;
	readonly accept: Operations["accept"];
	/** The model is taken into the state; the file is written with what this adds. */
	readonly taken: () => void;
}

export class SavedState {
	readonly #ports: SavedStatePorts;
	readonly #file: StateFile;
	readonly #saves = new SaveCoalescer(() => this.#takeModel());

	constructor(file: StateFile, ports: SavedStatePorts) {
		this.#file = file;
		this.#ports = ports;
	}

	get current(): Readonly<BesidesModel> {
		return this.#file.besides;
	}

	get snapshotKeys(): SnapshotKeysKept {
		return this.#file.snapshotKeys();
	}

	change<Key extends keyof BesidesModel>(
		key: Key,
		next: (was: BesidesModel[Key]) => BesidesModel[Key],
	): void {
		this.#file.change(key, next);
	}

	/** `change`, for one no save need follow: written now, if it changed anything. */
	changeNow<Key extends keyof BesidesModel>(
		key: Key,
		next: (was: BesidesModel[Key]) => BesidesModel[Key],
	): void {
		const was = this.current[key];
		this.change(key, next);
		if (this.current[key] !== was) this.#said(this.write());
	}

	saveModel(): Promise<void> {
		return this.#saves.request();
	}

	async persist({ token }: EffectOf<"persist_state">): Promise<void> {
		try {
			await this.saveModel();
		} catch (error) {
			// Told to the model, so that it rolls back a close that depended on the
			// save, and with the reason: "changes could not be saved" alone says neither
			// which file nor what went wrong. Not drawn here too: the coordinator draws
			// it.
			this.#ports.accept({
				kind: "state_persistence_failed",
				token,
				reason: this.#reasonOf(error),
			});
			return;
		}
		this.#ports.accept({ kind: "state_persisted", token });
	}

	async #takeModel(): Promise<void> {
		noteMainActivity("state save");
		// A held Agent's record goes with its Workspace: said, once.
		const dropped = this.#file.take(this.#ports.snapshot());
		if (dropped.length > 0) {
			const text = droppedHeldNotice(dropped);
			console.warn(`[devhub] ${text}`);
			this.#ports.notices.report(noticeAbout("state_migrated", text));
			for (const agentId of dropped)
				this.#ports.notices.resolve(heldSource(agentId));
		}
		this.#ports.taken();
		await this.write();
	}

	/**
	 * Every save goes through here, and so brings the machines DevHub owns
	 * sessions on up to date: that becomes true the moment a Workspace is open on
	 * one, and nothing else notices. The list only grows here; the sweep alone
	 * shortens it, by a machine it found clean and unused.
	 */
	async write(): Promise<void> {
		this.change("session_machines", (was) => [
			...new Set([...was, ...workspaceMachines(this.#ports.model())]),
		]);
		await this.#file.write();
		this.#ports.notices.resolve(STATE_NOT_SAVED);
	}

	/**
	 * `saveModel` with nobody waiting for it. A failure is not said through
	 * `Notices.sayFailure`: it has its own words (the file, and why), and what is
	 * tried again is the write, not the model's taking.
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

	/** The store's own failures name the file already. */
	#reasonOf(error: unknown): string {
		if (error instanceof StateError) {
			return error.describe(this.#file.path);
		}
		return `${this.#file.path}: ${failureText(error)}`;
	}
}
