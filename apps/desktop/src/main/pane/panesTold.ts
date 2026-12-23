/**
 * What tells panes of one name from each other in a list of a Workspace's
 * panes (five shells of one tab, all 「bash · api」): only what differs among
 * them is said, the program's command line first, then its folder, then
 * where in its tab the pane is.
 */

import type { Pane } from "./ports.js";
import { pathBelow } from "../../model/pathWithin.js";

/** What each pane is told by, in words, by its id; none for one that reads as no other. */
export function panesTold(
	panes: readonly Pane[],
	/** What the pane's row reads without this. */
	reads: (pane: Pane) => string,
	/** The Workspace's folder: a folder in it is said from there. */
	root: string,
): ReadonlyMap<string, string> {
	const said = new Map<string, readonly string[]>();
	const facts: readonly ((pane: Pane) => string)[] = [
		({ program }) => program?.argv ?? program?.command ?? "",
		({ program }) => folderIn(program?.cwd ?? "", root),
		(pane) =>
			placeIn(
				pane,
				panes.filter((one) => one.tab === pane.tab),
			),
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

function folderIn(cwd: string, root: string): string {
	return pathBelow(cwd, root) || cwd;
}

/** Where in its tab a pane is, by the edges of the tab it reaches: 左上, 右, 中央. */
function placeIn(pane: Pane, tab: readonly Pane[]): string {
	const edges = {
		left: Math.min(...tab.map((one) => one.left)),
		top: Math.min(...tab.map((one) => one.top)),
		right: Math.max(...tab.map((one) => one.left + one.width)),
		bottom: Math.max(...tab.map((one) => one.top + one.height)),
	};
	const across = side(
		pane.left === edges.left,
		pane.left + pane.width === edges.right,
		["左", "右"],
	);
	const down = side(
		pane.top === edges.top,
		pane.top + pane.height === edges.bottom,
		["上", "下"],
	);
	return `${across}${down}` || "中央";
}

/** The side reached alone; neither word for one that reaches both or none. */
function side(
	first: boolean,
	last: boolean,
	[one, other]: readonly [string, string],
): string {
	if (first === last) return "";
	return first ? one : other;
}
