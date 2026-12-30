/**
 * The person went to a Workspace, or to one of its Agents: by a click, a chord,
 * the command line or an open.
 */

import type { AppModel } from "../../model/appModel.js";
import {
	sameContext,
	type NavigationContext,
} from "../../model/navigationContext.js";
import type { MachineReach } from "./machineReach.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";

export interface ArrivalsPorts {
	readonly model: () => Pick<AppModel, "selection" | "selectedWorkspace">;
	readonly machines: () => Pick<MachineReach, "wentTo">;
	readonly repositories: () => Pick<RepositoryStatusWatcher, "looked">;
}

export class Arrivals {
	readonly #ports: ArrivalsPorts;
	#seen: NavigationContext = { kind: "orchestrator" };

	constructor(ports: ArrivalsPorts) {
		this.#ports = ports;
	}

	follow(): void {
		const { context } = this.#ports.model().selection;
		if (sameContext(context, this.#seen)) return;
		this.#seen = context;
		this.#went();
	}

	/**
	 * Chosen again where it already was: the selection did not move, and the
	 * person still went there.
	 */
	chosen(): void {
		this.#went();
	}

	#went(): void {
		const workspace = this.#ports.model().selectedWorkspace();
		if (workspace === undefined) return;
		this.#ports.machines().wentTo(workspace.location);
		void this.#ports.repositories().looked(workspace.id);
	}
}
