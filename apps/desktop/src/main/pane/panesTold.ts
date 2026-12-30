/**
 * What tells panes of one name from each other in a list of a Workspace's panes
 * (five shells of one tab, all 「bash · api」): only what differs among them is
 * said.
 */

import { type PaneId } from "../../model/ids.js";
import { DIRECTION_WORDS } from "../../model/layoutPlaces.js";
import { paneWhere } from "../../model/paneCommands.js";
import { type Pane, panesWith } from "./ports.js";
import { pathFrom } from "../../model/pathWithin.js";

/** By pane; none for one that reads as no other. */
export function panesTold(
	panes: readonly Pane[],
	/** Without this. */
	reads: (pane: Pane) => string,
	/** A folder in it is said from there. */
	root: string,
): ReadonlyMap<PaneId, string> {
	const said = new Map<PaneId, readonly string[]>();
	const facts: readonly ((pane: Pane) => string)[] = [
		({ program }) => program?.argv ?? program?.command ?? "",
		({ program }) => pathFrom(program?.cwd ?? "", root),
		(pane) => placeIn(pane, panesWith(panes, pane.tabId)),
	];
	const tell = (
		group: readonly Pane[],
		[fact, ...rest]: typeof facts,
	): void => {
		if (group.length < 2 || fact === undefined) return;
		const parts = Map.groupBy(group, fact);
		for (const [words, part] of parts) {
			if (parts.size > 1 && words !== "")
				for (const pane of part)
					said.set(pane.id, [...(said.get(pane.id) ?? []), words]);
			tell(part, rest);
		}
	};
	for (const alike of Map.groupBy(panes, reads).values()) tell(alike, facts);
	return new Map([...said].map(([id, words]) => [id, words.join(" · ")]));
}

/** Across before down. */
const SIDES = [
	["left", DIRECTION_WORDS.left],
	["right", DIRECTION_WORDS.right],
	["top", DIRECTION_WORDS.up],
	["bottom", DIRECTION_WORDS.down],
] as const;

/** 左上, 右, 中央. */
function placeIn(pane: Pane, tab: readonly Pane[]): string {
	const where = paneWhere(pane, tab);
	return (
		SIDES.filter(([side]) => where.includes(side))
			.map(([, word]) => word)
			.join("") || "中央"
	);
}
