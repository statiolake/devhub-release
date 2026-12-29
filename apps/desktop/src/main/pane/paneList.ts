/** `pane list`: every pane of every tab, as a line each and as data. */

import type { PageId } from "../../model/pageId.js";
import { isFocused, panesOfTab } from "./ports.js";
import {
	grantsWord,
	type HeldGrants,
	type TerminalGrant,
} from "../../model/grants.js";
import { paneWhere } from "../../model/paneCommands.js";
import { terminalAccessLine } from "../../model/terminalAccess.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import type { PaneOwners } from "./owners.js";
import { actorKey, type PaneAnswer, type PaneCaller } from "./paneCall.js";
import type { PaneRights } from "./paneRights.js";
import { paneLine } from "./paneWords.js";
import type { Pane } from "./ports.js";

export function paneList(
	ports: {
		readonly owners: Pick<PaneOwners, "owner">;
		readonly rights: Pick<PaneRights, "mayAct" | "ownerText">;
		readonly terminalAccess: {
			held(pane: PageId): HeldGrants<TerminalGrant>;
			defaults(): readonly TerminalGrant[];
		};
	},
	workspace: NamedWorkspace,
	panes: readonly Pane[],
	caller: PaneCaller,
): PaneAnswer {
	const mine = actorKey(caller.actor);
	const tabs = [...new Set(panes.map((pane) => pane.tab))].sort(
		(a, b) => a - b,
	);
	const described = panes.map((pane) => {
		const tabPanes = panesOfTab(panes, pane.tab);
		const owner = ports.owners.owner(pane.id);
		const program = pane.program;
		const terminal =
			program === undefined ? undefined : ports.terminalAccess.held(pane.id);
		return {
			id: pane.id,
			kind: pane.of,
			page: pane.page,
			label: pane.label,
			dimmed: pane.rendering.kind === "dimmed",
			tab: pane.tab,
			where: paneWhere(pane, tabPanes),
			onScreen: pane.tabActive,
			focused: isFocused(pane),
			zoomed: pane.zoomed,
			bound: pane.bound ?? null,
			locked: pane.locked === true,
			broadcast: pane.broadcast === true,
			fixed: pane.fixed === true,
			width: pane.width,
			height: pane.height,
			command: program?.command ?? null,
			argv: program?.argv ?? null,
			title: program?.title ?? null,
			cwd: program?.cwd ?? null,
			dead: program?.dead ?? false,
			exitStatus: program?.exitStatus ?? null,
			exitSignal: program?.exitSignal ?? null,
			owner: owner ?? "person",
			yours: owner === mine || (mine === undefined && owner === undefined),
			mayAct: ports.rights.mayAct(caller, pane),
			// What its terminal lets Agents do: a pane with a program only.
			agentAccess: terminal?.on ?? null,
			// Which of them the person set on it; the others are the default.
			agentAccessSetHere: terminal?.here ?? null,
		};
	});
	const defaults = ports.terminalAccess.defaults();
	const lines = [
		`${workspace.name}: ${panes.length === 0 ? "ペーンなし (pane tab new でターミナルを始められます)" : `タブ ${String(tabs.length)} 個`}。ターミナルがエージェントに許可していることは、ターミナルごと (各行の「許可」。pane access <pane> で詳しく)。設定 (新しいターミナルと、マスターがそのターミナルで変えていない許可): ${terminalAccessLine(defaults)}`,
	];
	for (const tab of tabs) {
		const inTab = described.filter((pane) => pane.tab === tab);
		lines.push(
			`t${String(tab)}${inTab[0]?.onScreen === true ? " (表示中)" : ""}${inTab.some((pane) => pane.broadcast) ? " (ブロードキャスト: 1 つのターミナルへの入力がすべてに送られる)" : ""}`,
		);
		for (const pane of inTab)
			lines.push(
				`  ${pane.id}  ${pane.where.padEnd(13)} ${pane.focused ? "*" : " "} ${paneLine(panes.find((p) => p.id === pane.id)!).padEnd(24)}${pane.fixed ? " (サイズ固定)" : ""} ${pane.cwd ?? ""}  ${pane.yours ? "あなたのもの" : ports.rights.ownerText(ports.owners.owner(pane.id))}${!pane.yours && pane.mayAct ? " (あなたに共有)" : ""}${pane.agentAccess === null ? "" : `  許可: ${grantsWord(pane.agentAccess)}`}`,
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
