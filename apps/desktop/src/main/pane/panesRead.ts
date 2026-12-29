/**
 * A Workspace's panes as a request reads them: its tree's panes, and what a
 * reading of the kinds' pages said of what each shows.
 */

import { layOut, type LayoutArea } from "../../model/layoutPlaces.js";
import {
	allPanes,
	type PaneNode,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import {
	type PageKind,
	pageHeld,
	type PageName,
	kindPage,
} from "../../model/pageKinds.js";
import { receivesBroadcast, unitOf } from "../../model/layoutTree.js";
import { drawnElsewhere } from "../../model/layoutRenderings.js";
import type { PageEntry, Pane } from "./ports.js";

/** A Workspace's pages, by kind, as one reading found them. */
export type PagesRead = ReadonlyMap<PageKind, ReadonlyMap<PageName, PageEntry>>;

/** The panes as `pane` reads them: the tree's panes and their pages. */
export function panesOf(
	layout: WorkspaceLayout,
	area: LayoutArea,
	reading: PagesRead,
	/** What stands for a page the reading did not find; absent: its pane is left out. */
	unread?: (node: PaneNode) => PageEntry,
): readonly Pane[] {
	const elsewhere = drawnElsewhere(layout);
	const nodes = new Map(allPanes(layout).map((one) => [one.id, one]));
	return layOut(layout, area).flatMap((where) => {
		const node = nodes.get(where.id)!;
		const tab = layout.tabs[where.tab]!;
		// A locked tab's panes are there whatever became of their pages (the
		// board, a leader not started): the keyboard is in one of them.
		const page: PageEntry | undefined =
			reading.get(node.of)?.get(pageHeld(node)) ??
			(tab.locked === true
				? { id: pageHeld(node), label: tab.name ?? node.of }
				: unread?.(node));
		if (page === undefined) return [];
		const drawnAt = elsewhere.get(where.id);
		return [
			{
				id: where.id,
				...kindPage(node.of, pageHeld(node)),
				label: page.label,
				...(drawnAt === undefined ? {} : { drawnAt }),
				tab: where.tab,
				tabActive: where.tab === layout.active,
				active: tab.focused === where.id,
				...(tab.previous === where.id ? { previous: true as const } : {}),
				zoomed: tab.zoomed === where.id,
				...(() => {
					const partner = unitOf(layout, where.id).find(
						(one) => one !== where.id,
					);
					return partner === undefined ? {} : { bound: partner };
				})(),
				...(tab.locked === true ? { locked: true as const } : {}),
				...(node.fixed === undefined ? {} : { fixed: true as const }),
				...(receivesBroadcast(layout, where.id)
					? { broadcast: true as const }
					: {}),
				left: where.left,
				top: where.top,
				width: where.width,
				height: where.height,
				...(page.program === undefined ? {} : { program: page.program }),
			},
		];
	});
}
