/** `pane list`: every pane of every tab, as a line each and as data. */

import type { GrantStore } from "../../model/grantStore.js";
import { isPageOf } from "../../model/page.js";
import { tabNumber } from "../../model/tabNames.js";
import type { PtyId } from "../../model/ids.js";
import { isFocused, panesWith, type Pane } from "./ports.js";
import {
	grantsWord,
	type TerminalGrant,
	GRANTS_NAME,
} from "../../model/grants.js";
import { paneWhere } from "../../model/paneCommands.js";
import { terminalAccessLine } from "../../model/terminalAccess.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import { ownerOf, ownerText, type PaneOwners, sameOwner } from "./owners.js";
import { type PaneAnswer, type PaneCaller } from "./paneCall.js";
import type { PaneRights } from "./paneRights.js";
import { endData, kindTyped, pageTyped, paneLine } from "./paneWords.js";

export function paneList(
	ports: {
		readonly owners: Pick<PaneOwners, "owner">;
		readonly rights: Pick<PaneRights, "mayAct" | "ownerText">;
		readonly terminalAccess: Pick<
			GrantStore<TerminalGrant, PtyId>,
			"held" | "defaults"
		>;
	},
	workspace: NamedWorkspace,
	panes: readonly Pane[],
	caller: PaneCaller,
): PaneAnswer {
	const mine = ownerOf(caller.actor);
	const tabs = [...new Set(panes.map((pane) => tabNumber(pane.tabPlace)))].sort(
		(a, b) => a - b,
	);
	const described = panes.map((pane) => {
		const tabPanes = panesWith(panes, pane.tabId);
		const owner = ports.owners.owner(pane.page.id);
		const program = pane.program;
		const terminal =
			isPageOf(pane.page, "terminal") && program !== undefined
				? ports.terminalAccess.held(pane.page.content.ptyId)
				: undefined;
		return {
			id: pane.id,
			kind: kindTyped(pane),
			page: pageTyped(pane),
			label: pane.label,
			dimmed: pane.drawnAt !== undefined,
			tab: tabNumber(pane.tabPlace),
			where: paneWhere(pane, tabPanes),
			onScreen: pane.tabActive,
			focused: isFocused(pane),
			zoomed: pane.zoomed,
			bound: pane.boundTo ?? null,
			locked: pane.locked === true,
			broadcast: pane.broadcast === true,
			fixed: pane.fixed === true,
			width: pane.width,
			height: pane.height,
			command: program?.command ?? null,
			argv: program?.argv ?? null,
			title: program?.title ?? null,
			cwd: program?.cwd ?? null,
			dead: program?.ended !== undefined,
			...endData(program?.ended),
			owner: owner === undefined ? "person" : ownerText(owner),
			yours: sameOwner(owner, mine),
			mayAct: ports.rights.mayAct(caller, pane),
			// What its terminal lets Agents do: a pane with a program only.
			agentAccess: terminal?.on ?? null,
			// Which of them the person set on it; the others are the default.
			agentAccessSetHere: terminal?.here ?? null,
		};
	});
	const defaults = ports.terminalAccess.defaults();
	const lines = [
		`${workspace.name}: ${panes.length === 0 ? "ペーンなし (pane tab new でターミナルを始められます)" : `タブ ${String(tabs.length)} 個`}。ターミナルがエージェントに許可していることは、ターミナルごと (各行の「${GRANTS_NAME}」。pane access <pane> で詳しく)。設定 (新しいターミナルと、マスターがそのターミナルで変えていない許可): ${terminalAccessLine(defaults)}`,
	];
	for (const tab of tabs) {
		const inTab = described.filter((pane) => pane.tab === tab);
		lines.push(
			`t${String(tab)}${inTab[0]?.onScreen === true ? " (表示中)" : ""}${inTab.some((pane) => pane.broadcast) ? " (ブロードキャスト: 1 つのターミナルへの入力がすべてに送られる)" : ""}`,
		);
		for (const pane of inTab)
			lines.push(
				`  ${pane.id}  ${pane.where.padEnd(13)} ${pane.focused ? "*" : " "} ${paneLine(panes.find((p) => p.id === pane.id)!).padEnd(24)}${pane.fixed ? " (サイズ固定)" : ""} ${pane.cwd ?? ""}  ${
					pane.yours
						? "あなたのもの"
						: ports.rights.ownerText(
								ports.owners.owner(
									panes.find((one) => one.id === pane.id)!.page.id,
								),
							)
				}${!pane.yours && pane.mayAct ? " (あなたに共有)" : ""}${pane.agentAccess === null ? "" : `  ${GRANTS_NAME}: ${grantsWord(pane.agentAccess)}`}`,
			);
	}
	return {
		message: lines.join("\n"),
		data: {
			workspaceId: workspace.id,
			tabs: tabs.length,
			defaultAgentAccess: defaults,
			panes: described,
		},
		output: true,
	};
}
