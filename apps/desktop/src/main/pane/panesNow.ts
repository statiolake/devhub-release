import { PAGE_KIND } from "../../model/page.js";
import type { TabId, WorkspaceId } from "../../model/ids.js";
import { type LayoutTab, tabOnScreen } from "../../model/layoutShape.js";
import { pageTyped } from "./paneWords.js";
import { tabPlace } from "../../model/tabNames.js";
import { later } from "../../model/later.js";
import {
	nothingLaidOut,
	tabAtPlace,
	type TabPlace,
} from "../../model/layoutTree.js";
import { severalNamed } from "../../model/severalNamed.js";
import {
	isFocused,
	panesOnScreen,
	panesWith,
	type Pane,
	type PaneLayout,
} from "./ports.js";
import {
	type PaneSelector,
	paneWhere,
	type TabSelector,
} from "../../model/paneCommands.js";
import { Refusal } from "../../model/refusal.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import { type StandingAct, standing } from "../standing.js";
import type { PaneOwners } from "./owners.js";
import { type PaneCaller, askedOn } from "./paneCall.js";
import type { PaneServicePorts } from "./paneService.js";
import type { MachineId } from "../../model/machineId.js";
import { ringPlace } from "../../model/ringPlace.js";

/** Another program in front of a terminal may be a passing one. */
const PASSING_MS = 1_000;

const noneHasKeyboard = (): Refusal =>
	new Refusal("キーボードを持つペーンがありません。");

export interface PanesNowPorts extends Pick<PaneServicePorts, "touched"> {
	readonly layout: Pick<PaneLayout, "list" | "known" | "held" | "pages">;
	readonly owners: Pick<PaneOwners, "keepOnly">;
}

export class PanesNow {
	readonly #ports: PanesNowPorts;

	constructor(ports: PanesNowPorts) {
		this.#ports = ports;
	}

	/**
	 * Read now; none is an empty list, on which the commands that act on a pane
	 * refuse (`panesOf`).
	 */
	async allPanes(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = (await this.#ports.layout.list(workspace.id)) ?? [];
		this.keepOwners(workspace);
		return panes;
	}

	/**
	 * After the reading that brought the tree in line with its pages. A terminal
	 * under an Editor window is not among the panes listed, and whoever opened it
	 * still did when it shows again (`PaneLayout.held`).
	 */
	private keepOwners(workspace: NamedWorkspace): void {
		this.#ports.owners.keepOnly(
			workspace.id,
			this.#ports.layout.held(workspace.id),
		);
	}

	/** Refused when there is none. */
	async panesOf(workspace: NamedWorkspace): Promise<readonly Pane[]> {
		const panes = await this.allPanes(workspace);
		if (panes.length === 0) nothingLaidOut(workspace.name);
		return panes;
	}

	/**
	 * As the tree has them (`PaneLayout.known`). With nothing laid out, a
	 * reading.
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
	 * the program the question named, so with another in front of the terminal by
	 * now, or none, nothing is done. A shell runs a program for a moment as it
	 * draws its prompt, so another is one that stays.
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
	 * An act on a tab as one, decided on its `panes`: another pane in it is not
	 * what was asked about.
	 */
	tabStands(
		workspace: NamedWorkspace,
		tabId: TabId,
		panes: readonly Pane[],
	): StandingAct<void> {
		const asked = new Set(panes.map((one) => one.id));
		return standing(() => {
			const now = panesWith(
				this.#ports.layout.known(workspace.id) ?? [],
				tabId,
			);
			if (now.length === asked.size && now.every((one) => asked.has(one.id)))
				return;
			throw new Refusal(
				`${panes[0] === undefined ? "その" : tabPlace(panes[0].tabPlace)} のペーンが返事を待っている間に変わったため、何もしていません。いまのタブを確かめて、まだ必要ならもう一度頼んでください。`,
			);
		});
	}

	find(
		selector: PaneSelector,
		panes: readonly Pane[],
		caller: PaneCaller,
		workspace: NamedWorkspace,
	): Pane {
		const pane = paneNamed(selector, panes, caller, workspace.machine, (tab) =>
			this.tab(workspace.id, tab),
		);
		this.touch(workspace, pane, caller);
		return pane;
	}

	/** Refused when there is none. */
	tab(workspaceId: WorkspaceId, selector: TabSelector): LayoutTab {
		const { layout } = this.#ports.layout.pages(workspaceId);
		if (layout === undefined) nothingLaidOut();
		const tab =
			selector.kind === "id"
				? layout.tabs.find((one) => one.id === selector.id)
				: selector.kind === "on-screen"
					? tabOnScreen(layout)
					: tabAtPlace(layout, placeNamed(selector));
		if (tab === undefined)
			throw new Refusal(
				`そのタブはありません (タブは ${String(layout.tabs.length)} 個。pane list で一覧できます)。`,
			);
		return tab;
	}

	/** An Agent acting on it touches its page; anyone else, nothing. */
	touch(workspace: NamedWorkspace, pane: Pane, caller: PaneCaller): void {
		if (caller.actor.kind === "agent")
			this.#ports.touched(workspace.id, pane, caller.actor.agentId);
	}
}

/** A tab as it is typed: 1 is the first. */
export const placeNamed = (
	selector: Exclude<TabSelector, { readonly kind: "id" | "on-screen" }>,
): TabPlace =>
	selector.kind === "number"
		? { kind: "place", at: selector.number - 1 }
		: selector;

const LISTED = "(pane list で一覧できます)";

function paneNamed(
	selector: PaneSelector,
	panes: readonly Pane[],
	caller: PaneCaller,
	/** A terminal named on another machine is not the Workspace's. */
	machine: MachineId,
	tabNamed: (selector: TabSelector) => LayoutTab,
): Pane {
	switch (selector.kind) {
		case "id": {
			const pane = panes.find((one) => one.id === selector.id);
			if (pane === undefined)
				throw new Refusal(
					`このワークスペースにペーン ${selector.id} はありません ${LISTED}。`,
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
				(one) => one.page.id === selector.pageId && one.drawnAt === undefined,
			);
			if (pane === undefined)
				throw new Refusal(
					`そのページを表示しているペーンはありません ${LISTED}。`,
				);
			return pane;
		}
		case "page-called": {
			const { typed } = PAGE_KIND[selector.pageKind];
			const pane = panes.find(
				(one) =>
					one.drawnAt === undefined &&
					one.page.content.kind === selector.pageKind &&
					pageTyped(one) === selector.label,
			);
			if (pane === undefined)
				throw new Refusal(
					`${String(typed)} ${selector.label} を表示しているペーンはありません ${LISTED}。`,
				);
			return pane;
		}
		case "relative": {
			const tab = panesOnScreen(panes);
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
				!askedOn(caller, machine)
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
			const tabPanes = panesWith(panes, tabNamed(selector.tab).id);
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
