/**
 * What a machine's terminals do to the panes they are in, and what is kept of a
 * terminal, let go of with it.
 */

import { workspacesOn } from "./workspaceMachines.js";
import type { PtyId, WorkspaceId } from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import type { TerminalGrant } from "../../model/grants.js";
import type { GrantStore } from "../../model/grantStore.js";
import { pagesOfKind } from "../../model/workspacePages.js";
import type { TerminalNames } from "../pane/terminalNames.js";
import type { TerminalPlaces } from "../pane/terminalPlaces.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import type { MachinePtyEvent } from "../ptyHost/protocol.js";
import type { TerminalTarget } from "../terminal/ports.js";
import { type Notices } from "./notices.js";

export interface PaneTerminalsPorts {
	readonly model: () => AppModel;
	readonly layout: () => Pick<
		TreeLayout,
		"exited" | "made" | "relabel" | "serverLost"
	>;
	readonly places: () => Pick<TerminalPlaces, "keepOnly" | "moved">;
	readonly names: () => Pick<TerminalNames, "ended" | "label">;
	readonly access: Pick<GrantStore<TerminalGrant, PtyId>, "keepOnly">;
	readonly notices: Pick<Notices, "sayFailure">;
}

export class PaneTerminals {
	readonly #ports: PaneTerminalsPorts;

	constructor(ports: PaneTerminalsPorts) {
		this.#ports = ports;
	}

	made(target: TerminalTarget): Promise<boolean> {
		return target.kind === "page"
			? this.#ports.layout().made(target.workspaceId, target.page)
			: Promise.resolve(false);
	}

	serverLost(machine: MachineId): void {
		this.#ports.layout().serverLost(this.#on(machine));
	}

	heard(machine: MachineId, event: MachinePtyEvent): void {
		const { layout, places, names, notices } = this.#ports;
		const onMachine = this.#on(machine);
		if (event.kind === "changed") {
			places().moved(event.id, event.facts.cwd);
			layout().relabel(
				onMachine,
				event.id,
				names().label(event.id, event.facts),
			);
			return;
		}
		if (event.kind !== "exited") return;
		names().ended(event.id);
		layout().exited(onMachine, event.id, (failure) => {
			notices.sayFailure("終了したターミナルを閉じる処理")(failure);
		});
	}

	/**
	 * What the person chose for a terminal lasts while the terminal is in a
	 * Workspace's pages, shown or under another page: the choices of
	 * every other go, so a terminal that comes later, or comes back, starts
	 * from the settings' default and inherits nothing.
	 *
	 * Read off the trees whenever the projection changes, never told at one
	 * way a pane ends: closed from the window or by a command, its program
	 * ended, its server lost, its Workspace closed, and whatever way is added
	 * next, all leave the trees.
	 */
	forgetEnded(): void {
		const model = this.#ports.model();
		const there = new Set(
			model.workspaces.flatMap((workspace) =>
				pagesOfKind(model.pages(workspace.id), "terminal").map(
					({ content }) => content.ptyId,
				),
			),
		);
		this.#ports.access.keepOnly(there);
		this.#ports.places().keepOnly(there);
	}

	#on(machine: MachineId): readonly WorkspaceId[] {
		return workspacesOn(this.#ports.model(), machine);
	}
}
