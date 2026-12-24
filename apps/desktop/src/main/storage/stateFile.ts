/**
 * What `state.json` holds, as the next write of it has it: the model as it was
 * last taken into it, what DevHub keeps beside the model, and what of a file
 * the model did not take. The record it is stored in goes no further than
 * here; who runs on the state asks for what it needs of it, in the domain's
 * own types.
 */

import type { AppSnapshot } from "../../model/appModel.js";
import { agentId, type AgentId } from "../../model/ids.js";
import {
	droppedHeldAgents,
	snapshotKeysOf,
	type SnapshotKeysKept,
} from "../../model/snapshotKeys.js";
import { applySnapshot } from "../../model/stateProjection.js";
import type {
	BesidesModel,
	PersistedAppState,
} from "../../model/stateRecord.js";
import type { JsonStateStore } from "./stateStore.js";

export class StateFile {
	readonly #store: Pick<JsonStateStore, "path" | "saveState">;
	#record: PersistedAppState;
	/** The Agents the file named as this DevHub started. */
	readonly agentsAtStart: readonly AgentId[];

	constructor(
		store: Pick<JsonStateStore, "path" | "saveState">,
		record: PersistedAppState,
	) {
		this.#store = store;
		this.#record = record;
		this.agentsAtStart = record.workspaces.flatMap((workspace) =>
			workspace.agents.map((agent) => agentId(agent.agent_id)),
		);
	}

	get path(): string {
		return this.#store.path;
	}

	/** What is kept beside the model. Changed by `change` alone. */
	get besides(): Readonly<BesidesModel> {
		return this.#record;
	}

	change<Key extends keyof BesidesModel>(
		key: Key,
		next: (was: BesidesModel[Key]) => BesidesModel[Key],
	): void {
		const besides: BesidesModel = this.#record;
		besides[key] = next(besides[key]);
	}

	/** What its Agents' launch snapshots say of keys. */
	snapshotKeys(): SnapshotKeysKept {
		return snapshotKeysOf(this.#record);
	}

	/** The model as `snapshot` has it, taken in. The held Agents that went with their Workspace. */
	take(snapshot: AppSnapshot): readonly string[] {
		const next = applySnapshot(this.#record, snapshot);
		const dropped = droppedHeldAgents(this.#record, next);
		this.#record = next;
		return dropped;
	}

	write(): Promise<void> {
		return this.#store.saveState(this.#record);
	}
}
