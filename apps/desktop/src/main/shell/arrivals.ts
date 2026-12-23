/**
 * The person went to a Workspace, or to one of its Agents: by a click, a
 * chord, the command line or an open. Whatever stands on its machine is
 * theirs to see (`MachineReach.wentTo`), and what its row says is read again
 * if it is old.
 */

import type { AppModel } from "../../model/appModel.js";
import type { Workspace } from "../../model/workspace.js";
import type { MachineReach } from "./machineReach.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";

export interface ArrivalsPorts {
	readonly model: () => Pick<
		AppModel,
		"selection" | "selectedWorkspaceId" | "workspace"
	>;
	readonly machines: () => Pick<MachineReach, "wentTo">;
	readonly repositories: () => Pick<RepositoryStatusWatcher, "looked">;
}

export class Arrivals {
	readonly #ports: ArrivalsPorts;
	/** Where the selection was last. */
	#seen: string | undefined;

	constructor(ports: ArrivalsPorts) {
		this.#ports = ports;
	}

	/**
	 * The projection changed: where the selection moved onto a Workspace or
	 * an Agent, that is where the person went. On a move, not on every
	 * projection.
	 */
	follow(): void {
		const { context } = this.#ports.model().selection;
		const key =
			context.kind === "workspace"
				? `workspace:${context.workspaceId}`
				: context.kind === "agent"
					? `agent:${context.agentId}`
					: undefined;
		if (key === this.#seen) return;
		this.#seen = key;
		const workspace = this.#selected();
		if (workspace === undefined) return;
		this.#ports.machines().wentTo(workspace.location);
		// What its row says is read again if it is old: somebody opened it.
		void this.#ports.repositories().looked(workspace.id);
	}

	/**
	 * Chosen again where it already was: the selection did not move, and the
	 * person still went there.
	 */
	chosen(): void {
		const workspace = this.#selected();
		if (workspace !== undefined)
			this.#ports.machines().wentTo(workspace.location);
	}

	#selected(): Workspace | undefined {
		const model = this.#ports.model();
		const id = model.selectedWorkspaceId();
		return id === undefined ? undefined : model.workspace(id);
	}
}
