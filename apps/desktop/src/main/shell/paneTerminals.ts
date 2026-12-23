/**
 * What a machine's terminals do to the panes they are in: one ends, moves or
 * is named anew, a server is lost with all of its own; and what is kept of a
 * terminal, let go of with it.
 */

import type { MachineId } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { TerminalGrant } from "../../model/grants.js";
import type { GrantStore } from "../../model/grantStore.js";
import { held } from "../../model/layoutShape.js";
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
	/** Where each terminal is. */
	readonly places: () => Pick<TerminalPlaces, "keepOnly" | "moved">;
	/** What each terminal is called. */
	readonly names: () => Pick<TerminalNames, "ended" | "label">;
	/** What each terminal lets Agents do with it. */
	readonly access: Pick<GrantStore<TerminalGrant>, "keepOnly">;
	readonly notices: Pick<Notices, "sayFailure">;
}

export class PaneTerminals {
	readonly #ports: PaneTerminalsPorts;

	constructor(ports: PaneTerminalsPorts) {
		this.#ports = ports;
	}

	/** A pane's terminal laid out before its PTY is made (`placed`). */
	made(target: TerminalTarget): Promise<boolean> {
		return target.kind === "page"
			? this.#ports.layout().made(target.workspaceId, "terminal", target.pageId)
			: Promise.resolve(false);
	}

	/** The machine's tmux server died. */
	serverLost(machine: MachineId): void {
		this.#ports.layout().serverLost(this.#on(machine));
	}

	/** A PTY's program ended, or its program, title or folder changed. */
	heard(machine: MachineId, event: MachinePtyEvent): void {
		const { layout, places, names, notices } = this.#ports;
		const onMachine = this.#on(machine);
		if (event.kind === "changed") {
			// Its program, title or folder changed: its pane is called anew.
			places().moved(event.id, event.facts.cwd);
			layout().relabel(
				onMachine,
				"terminal",
				event.id,
				names().label(event.id, event.facts),
			);
			return;
		}
		if (event.kind !== "exited") return;
		names().ended(event.id);
		// A pane's program ended: the layout that holds it takes it
		// out at once (one kept after its program stays, ended).
		layout().exited(onMachine, "terminal", event.id, (failure) => {
			notices.sayFailure("終了したターミナルを閉じる処理")(failure);
		});
	}

	/**
	 * What the person chose for a terminal lasts while the terminal is in a
	 * Workspace's tree, shown or under another page (`held`): the choices of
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
			model.workspaces.flatMap((workspace) => {
				const layout = model.terminalLayout(workspace.id);
				return layout === undefined ? [] : held(layout).map((one) => one.id);
			}),
		);
		this.#ports.access.keepOnly(there);
		this.#ports.places().keepOnly(there);
	}

	#on(machine: MachineId): readonly WorkspaceId[] {
		return this.#ports
			.model()
			.workspaces.filter((workspace) => workspace.machine === machine)
			.map((workspace) => workspace.id);
	}
}
