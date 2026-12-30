/**
 * A Workspace's panes as a request reads them: its layout's panes, and what a
 * reading of the kinds' pages said of what each shows.
 */

import type { PageId } from "../../model/ids.js";
import { layOut, type LayoutArea } from "../../model/layoutPlaces.js";
import { allPanes, placeOfTab, tabWith } from "../../model/layoutShape.js";
import { drawnElsewhere } from "../../model/layoutRenderings.js";
import { unitOf } from "../../model/layoutTree.js";
import { type Page, PAGE_KIND } from "../../model/page.js";
import {
	pageOf,
	receivesBroadcast,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import type { PageEntry, Pane } from "./ports.js";

/** As one reading found them. */
export type PagesRead = ReadonlyMap<PageId, PageEntry>;

export function panesOf(
	pages: WorkspacePages,
	area: LayoutArea,
	/** Undefined: the pane is left out. */
	read: (page: Page) => PageEntry | undefined,
): readonly Pane[] {
	const { layout } = pages;
	if (layout === undefined) return [];
	const elsewhere = drawnElsewhere(layout);
	const nodes = new Map(allPanes(layout).map((one) => [one.id, one]));
	return layOut(layout, area).flatMap((where) => {
		const { id, tabId } = where;
		const node = nodes.get(id)!;
		const tab = tabWith(layout, id)!;
		const page = pageOf(pages, node.pageId);
		// A locked tab's panes are there whatever became of their pages (the
		// board, a leader not started): the keyboard is in one of them.
		const entry =
			read(page) ??
			(tab.locked === true
				? { page, label: tab.name ?? PAGE_KIND[page.content.kind].word }
				: undefined);
		if (entry === undefined) return [];
		const drawnAt = elsewhere.get(id);
		const boundTo = unitOf(layout, id).find((one) => one !== id);
		return [
			{
				...where,
				page,
				label: entry.label,
				...(entry.glyph === undefined ? {} : { glyph: entry.glyph }),
				...(entry.number === undefined ? {} : { number: entry.number }),
				...(drawnAt === undefined ? {} : { drawnAt }),
				tabPlace: placeOfTab(layout, tabId),
				tabActive: tabId === layout.activeId,
				active: tab.focusedId === id,
				...(tab.previousId === id ? { previous: true as const } : {}),
				zoomed: tab.zoomedId === id,
				...(boundTo === undefined ? {} : { boundTo }),
				...(tab.locked === true ? { locked: true as const } : {}),
				...(node.fixed === undefined ? {} : { fixed: true as const }),
				...(receivesBroadcast(pages, id) ? { broadcast: true as const } : {}),
				...(entry.program === undefined ? {} : { program: entry.program }),
			},
		];
	});
}
