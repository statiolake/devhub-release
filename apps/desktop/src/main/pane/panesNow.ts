/**
 * A Workspace's panes as a request reads them, and the one its words name.
 */

import { nothingLaidOut } from "../../model/layoutTree.js";
import { severalNamed } from "../../model/severalNamed.js";
import { isFocused, panesOfTab } from "./ports.js";
import { type PaneSelector, paneWhere } from "../../model/paneCommands.js";
import { noTab } from "../../model/layoutTree.js";
import { Refusal } from "../../model/refusal.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import type { PaneOwners } from "./owners.js";
import type { PaneCaller } from "./paneCall.js";
import type { Pane, PaneLayout } from "./ports.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";

const noneHasKeyboard = (): Refusal =>
	new Refusal("キーボードを持つペーンがありません。");

export interface PanesNowPorts {
	readonly layout: Pick<PaneLayout, "list" | "known" | "held">;
	readonly owners: Pick<PaneOwners, "keepOnly">;
	touched(workspaceId: WorkspaceId, pane: Pane, agentId: AgentId): void;
}

export class PanesNow {
	readonly #ports: PanesNowPorts;

	constructor(ports: PanesNowPorts) {
		this.#ports = ports;
	}

	/**
	 * The Workspace's panes, read now; none is an empty list (nothing laid
	 * out). What `pane list` answers with, and what the commands that act
	 * on a pane refuse on when it is empty (`panesOf`).
	 */
	async allPanes(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = (await this.#ports.layout.list(workspace.id)) ?? [];
		this.keepOwners(workspace);
		return panes;
	}

	/**
	 * The records of who opened which pane, kept to the pages the
	 * Workspace's tree holds as it is now (`PaneLayout.held`), read after
	 * the reading that brought the tree in line with its pages: the panes
	 * shown and the ones covered. A terminal under an Editor window is not
	 * among the panes listed, and whoever opened it still did when it shows
	 * again.
	 */
	private keepOwners(workspace: NamedWorkspace): void {
		this.#ports.owners.keepOnly(
			workspace.id,
			this.#ports.layout.held(workspace.id),
		);
	}

	/** The Workspace's panes, for a command that acts on one: refused when there is none. */
	async panesOf(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = await this.allPanes(workspace);
		if (panes.length === 0) nothingLaidOut(workspace.name);
		return panes;
	}

	/**
	 * The Workspace's panes as the tree has them (`PaneLayout.known`): no
	 * round trip, so what their pages are may be as old as the last
	 * reading. With nothing laid out, that reading.
	 */
	async shown(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = this.#ports.layout.known(workspace.id);
		if (panes === undefined || panes.length === 0)
			return this.panesOf(workspace);
		this.keepOwners(workspace);
		return panes;
	}

	/** The pane `selector` names; an Agent naming it touches its page. */
	find(
		selector: PaneSelector,
		panes: readonly Pane[],
		caller: PaneCaller,
		workspace: NamedWorkspace,
	): Pane {
		const pane = paneNamed(selector, panes, caller, workspace.machine);
		this.touch(workspace, pane, caller);
		return pane;
	}

	/** An Agent acting on a pane touches its page; anyone else, nothing. */
	touch(workspace: NamedWorkspace, pane: Pane, caller: PaneCaller): void {
		if (caller.actor.kind === "agent")
			this.#ports.touched(workspace.id, pane, caller.actor.agentId);
	}
}

function paneNamed(
	selector: PaneSelector,
	panes: readonly Pane[],
	caller: PaneCaller,
	/** The Workspace's machine: a terminal named on another is not its. */
	machine: MachineId,
): Pane {
	switch (selector.kind) {
		case "id": {
			const pane = panes.find((one) => one.id === selector.id);
			if (pane === undefined)
				throw new Refusal(
					`このワークスペースにペーン ${selector.id} はありません (pane list で一覧できます)。`,
				);
			return pane;
		}
		case "focused": {
			const pane = panes.find(isFocused);
			if (pane === undefined) throw noneHasKeyboard();
			return pane;
		}
		case "page": {
			const shows = panes.filter(
				(one) => one.of === selector.of && one.page === selector.page,
			);
			const pane =
				shows.find((one) => one.rendering.kind === "live") ?? shows[0];
			if (pane === undefined)
				throw new Refusal(
					`${selector.of} ${selector.page} を表示しているペーンはありません (pane list で一覧できます)。`,
				);
			return pane;
		}
		case "relative": {
			const tab = panesOfTab(panes);
			const at = tab.findIndex((one) => one.active);
			if (at < 0) throw noneHasKeyboard();
			const count = tab.length;
			switch (selector.which) {
				case "next":
					return tab[(at + 1) % count]!;
				case "prev":
					return tab[(at + count - 1) % count]!;
				case "first":
					return tab[0]!;
				case "last":
					return tab[count - 1]!;
				case "back": {
					const pane = tab.find((one) => one.previous === true);
					if (pane === undefined)
						throw new Refusal(
							"back: このタブでほかにキーボードを持ったペーンがありません。",
						);
					return pane;
				}
			}
			throw new Refusal(`${String(selector.which)} のペーンはありません。`);
		}
		case "self": {
			const pane =
				caller.selfTty === undefined ||
				caller.selfTty === "" ||
				(caller.machine !== undefined && caller.machine !== machine)
					? undefined
					: panes.find((one) => one.program?.tty === caller.selfTty);
			if (pane === undefined)
				throw new Refusal(
					caller.actor.kind === "agent"
						? "self: エージェント自身のペーンはこのワークスペースのペーンではありません。ペーンの id を渡すか、term run / pane split で自分のものを作ってください。"
						: "self: この devhub はこのワークスペースのペーンで動いていません。",
				);
			return pane;
		}
		case "position": {
			const tabPanes = panesOfTab(panes, selector.tab);
			if (tabPanes.length === 0) noTab(selector.tab!);
			const matches = tabPanes.filter(
				(one) => paneWhere(one, tabPanes) === selector.where,
			);
			if (matches.length === 1) return matches[0]!;
			const listed = tabPanes
				.map((one) => `${one.id} ${paneWhere(one, tabPanes)}`)
				.join(", ");
			throw new Refusal(
				matches.length === 0
					? `そこの ${selector.where} にペーンはありません: ${listed}。`
					: severalNamed(
							selector.where,
							`${String(matches.length)} 個のペーン`,
							listed,
						),
			);
		}
	}
}
