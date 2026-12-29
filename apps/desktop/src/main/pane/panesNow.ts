/**
 * A Workspace's panes as a request reads them, and the one its words name.
 */

import { pageText, sameKindPage } from "../../model/pageKinds.js";
import { actedTab } from "../../model/tabNames.js";
import { later } from "../../model/later.js";
import { nothingLaidOut } from "../../model/layoutTree.js";
import { severalNamed } from "../../model/severalNamed.js";
import { isFocused, panesOfTab } from "./ports.js";
import { type PaneSelector, paneWhere } from "../../model/paneCommands.js";
import { noTab } from "../../model/layoutTree.js";
import { Refusal } from "../../model/refusal.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import { type StandingAct, standing } from "../standing.js";
import type { PaneOwners } from "./owners.js";
import type { PaneCaller } from "./paneCall.js";
import type { PaneServicePorts } from "./paneService.js";
import type { Pane, PaneLayout } from "./ports.js";
import type { MachineId } from "../../model/machineId.js";
import { ringPlace } from "../../model/ringPlace.js";

/** How long another program in front of a terminal may be a passing one. */
const PASSING_MS = 1_000;

const noneHasKeyboard = (): Refusal =>
	new Refusal("キーボードを持つペーンがありません。");

export interface PanesNowPorts extends Pick<PaneServicePorts, "touched"> {
	readonly layout: Pick<PaneLayout, "list" | "known" | "held">;
	readonly owners: Pick<PaneOwners, "keepOnly">;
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

	/**
	 * `pane` read again, once the person was asked about it: the answer is for
	 * the program the question named, so with another in front of the
	 * terminal by now, or none, nothing is done. A shell runs a program for a
	 * moment as it draws its prompt, so another is one that stays.
	 */
	async asAsked(workspace: NamedWorkspace, pane: Pane): Promise<Pane> {
		const look = async (): Promise<Pane> => {
			const now = (await this.allPanes(workspace)).find(
				(one) => one.id === pane.id,
			);
			if (now === undefined)
				throw new Refusal(
					`${pane.id} は返事を待っている間に閉じました。何もしていません。`,
				);
			return now;
		};
		const then = pane.program?.command;
		let now = await look();
		for (
			let again = 0;
			again < 4 && now.program?.command !== then;
			again += 1
		) {
			await later(PASSING_MS / 4);
			now = await look();
		}
		const by = now.program?.command;
		if (then !== by)
			throw new Refusal(
				`${pane.id} で動いているものが、返事を待っている間に ${then ?? "なし"} から ${by ?? "なし"} に変わったため、何もしていません。いまの様子を見て (term capture ${pane.id})、まだ必要ならもう一度頼んでください。`,
			);
		return now;
	}

	/**
	 * An act on tab `tab` (absent: the one on screen) as one, decided on its
	 * `panes`: another tab there by then, or another pane in it, is not what
	 * was asked about.
	 */
	tabStands(
		workspace: NamedWorkspace,
		tab: number | undefined,
		panes: readonly Pane[],
	): StandingAct<void> {
		const asked = new Set(panes.map((one) => one.id));
		return standing(() => {
			const now = panesOfTab(this.#ports.layout.known(workspace.id) ?? [], tab);
			if (now.length === asked.size && now.every((one) => asked.has(one.id)))
				return;
			throw new Refusal(
				`${actedTab(tab)}のペーンが返事を待っている間に変わったため、何もしていません。いまのタブを確かめて、まだ必要ならもう一度頼んでください。`,
			);
		});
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
			const pane = panes.find(
				(one) => sameKindPage(one, selector) && one.drawnAt === undefined,
			);
			if (pane === undefined)
				throw new Refusal(
					`${selector.of} ${pageText(selector.page)} を表示しているペーンはありません (pane list で一覧できます)。`,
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
					return tab[ringPlace(at + 1, count)]!;
				case "prev":
					return tab[ringPlace(at - 1, count)]!;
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
