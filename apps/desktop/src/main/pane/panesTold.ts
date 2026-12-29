/**
 * What tells panes of one name from each other in a list of a Workspace's
 * panes (five shells of one tab, all 「bash · api」): only what differs among
 * them is said, the program's command line first, then its folder, then
 * where in its tab the pane is.
 */

import type { PageId } from "../../model/pageId.js";
import { paneWhere } from "../../model/paneCommands.js";
import type { Pane } from "./ports.js";
import { pathFrom } from "../../model/pathWithin.js";
import { panesOfTab } from "./ports.js";

/** What each pane is told by, in words, by its id; none for one that reads as no other. */
export function panesTold(
	panes: readonly Pane[],
	/** What the pane's row reads without this. */
	reads: (pane: Pane) => string,
	/** The Workspace's folder: a folder in it is said from there. */
	root: string,
): ReadonlyMap<PageId, string> {
	const said = new Map<PageId, readonly string[]>();
	const facts: readonly ((pane: Pane) => string)[] = [
		({ program }) => program?.argv ?? program?.command ?? "",
		({ program }) => pathFrom(program?.cwd ?? "", root),
		(pane) => placeIn(pane, panesOfTab(panes, pane.tab)),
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

/** The sides of its tab a pane is at (`paneWhere`), as they are said, across before down. */
const SIDES = [
	["left", "左"],
	["right", "右"],
	["top", "上"],
	["bottom", "下"],
] as const;

/** Where in its tab a pane is: 左上, 右, 中央. */
function placeIn(pane: Pane, tab: readonly Pane[]): string {
	const where = paneWhere(pane, tab);
	return (
		SIDES.filter(([side]) => where.includes(side))
			.map(([, word]) => word)
			.join("") || "中央"
	);
}
