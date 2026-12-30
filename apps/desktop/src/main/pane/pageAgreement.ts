/**
 * A Workspace's pages and what their kinds have, made to agree
 * (`treeLayout.ts` says the rule) and read.
 */

import { byCodeUnit } from "../../model/nameOrder.js";
import {
	mintId,
	type PageId,
	type PtyId,
	type TabId,
	type WorkspaceId,
} from "../../model/ids.js";
import {
	allPanes,
	held,
	pagesHeld,
	paneIds,
	paneShown,
} from "../../model/layoutShape.js";
import { gridSizeOf, layOut } from "../../model/layoutPlaces.js";
import {
	putInNewTab,
	remove,
	selectTab,
	unitOf,
	withoutPages,
} from "../../model/layoutTree.js";
import { type Page, PAGE_KIND, type PageKind } from "../../model/page.js";
import { type PageFaces, sameFaces } from "../../model/tabNames.js";
import {
	havingPage,
	laidOut,
	pageOf,
	pageOfPty,
	pagesEnded,
	pagesOf,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
import { endingWith, type PageKinds } from "./pageKinds.js";
import { panesOf, type PagesRead } from "./panesRead.js";
import { entryFace, type PageEntry, type Pane } from "./ports.js";
import type { NewPages } from "./newPages.js";
import type { TreeLayout, TreeLayoutHost } from "./treeLayout.js";

/** Of `TreeLayoutHost`. */
export type PageAgreementHost = Pick<
	TreeLayoutHost,
	| "pages"
	| "opened"
	| "setPages"
	| "faces"
	| "setFaces"
	| "takenIn"
	| "notAnew"
	| "tell"
>;

export class PageAgreement {
	readonly #host: PageAgreementHost;
	readonly #kinds: PageKinds;
	/** In cells. */
	readonly #area: TreeLayout["area"];
	readonly #beingMade: NewPages["beingMade"];
	/** In this run: the first reading makes pages anew (`anew`). */
	readonly #read = new Set<WorkspaceId>();
	/** Once a run, whatever number of Workspaces it is of. */
	#saidAnew = false;
	/** As its last reading found them (`known`). */
	readonly #readings = new Map<WorkspaceId, PagesRead>();

	constructor(ports: {
		readonly host: PageAgreementHost;
		readonly kinds: PageKinds;
		readonly area: TreeLayout["area"];
		readonly beingMade: NewPages["beingMade"];
	}) {
		this.#host = ports.host;
		this.#kinds = ports.kinds;
		this.#area = ports.area;
		this.#beingMade = ports.beingMade;
	}

	/** In this run. */
	hasRead(workspaceId: WorkspaceId): boolean {
		return this.#read.has(workspaceId);
	}

	known(workspaceId: WorkspaceId): readonly Pane[] | undefined {
		const pages = this.#host.pages(workspaceId);
		if (pages.layout === undefined) return undefined;
		const reading = this.#readings.get(workspaceId);
		const faces = this.#host.faces(workspaceId);
		// A page the reading did not find (made since) is a page all the same, and
		// what the reading called one is of when it was read.
		return panesOf(pages, this.#area(workspaceId), (page) => ({
			...(reading?.get(page.id) ?? { page }),
			label:
				this.#kinds.nameOf(page) ??
				faces[page.id]?.label ??
				PAGE_KIND[page.content.kind].word,
		}));
	}

	/**
	 * Made to agree, and read. The panes of a kind the model lays out are as it
	 * says (`Making`), and a kind this DevHub cannot ask keeps its pages.
	 */
	async agreed(workspaceId: WorkspaceId): Promise<PagesRead> {
		const first = !this.#read.has(workspaceId);
		const opened = this.#host.opened(workspaceId);
		const reading = new Map<PageId, PageEntry>();
		const asked = new Set<PageKind>();
		for (const { kind } of this.#kinds.all()) {
			if (kind !== "agent" && !opened) continue;
			for (const entry of await this.#kinds.pages(workspaceId, kind))
				reading.set(entry.page.id, entry);
			asked.add(kind);
		}
		if (first && opened) await this.#anew(workspaceId, reading);
		const agreeing = ({ content }: Page) =>
			asked.has(content.kind) &&
			this.#kinds.of(content.kind).making?.kind !== "by-model";
		const before = this.#host.pages(workspaceId);
		const ended = new Set(
			pagesOf(before)
				.filter(
					(one) =>
						agreeing(one) && !reading.has(one.id) && !this.#beingMade(one.id),
				)
				.map((one) => one.id),
		);
		let now = ended.size === 0 ? before : pagesEnded(before, ended);
		const ends: Page[] = [];
		for (const id of partnersLeft(before, now)) {
			const pane = paneShown(now.layout, id);
			if (now.layout === undefined || pane === undefined) continue;
			const ending = endingWith(now, pane, reading);
			const refused = this.#kinds.refusals(workspaceId, ending)[0];
			if (refused !== undefined) {
				// It stays, an ordinary pane now.
				this.#host.tell(
					`結ばれていたペーンが閉じましたが、「${refused.entry.label}」は閉じると失われるか止まるものがあるため残しました。`,
				);
				continue;
			}
			for (const { entry } of ending) {
				ends.push(entry.page);
				reading.delete(entry.page.id);
			}
			now = laidOut(now, remove(now.layout, id));
		}
		this.#read.add(workspaceId);
		const strays = [...reading.values()].filter(
			({ page }) => now.pages[page.id] === undefined && agreeing(page),
		);
		const taken = strays.filter(({ page }) => endsWithItsPane(page));
		for (const { page } of strays)
			if (!endsWithItsPane(page)) now = havingPage(now, page);
		if (taken.length > 0) now = takeIn(now, taken);
		if (now !== before) this.#host.setPages(workspaceId, now);
		for (const { page } of taken) this.#host.takenIn(workspaceId, page);
		const faces = this.#host.faces(workspaceId);
		this.#setFaces(
			workspaceId,
			Object.fromEntries(
				pagesOf(now).flatMap((page) => {
					const entry = reading.get(page.id);
					// One being made is called what it was laid out as (`called`).
					const face = entry === undefined ? faces[page.id] : entryFace(entry);
					return face === undefined ||
						this.#kinds.namesItself(page.content.kind)
						? []
						: [[page.id, face] as const];
				}),
			),
		);
		this.#readings.set(workspaceId, reading);
		// Behind the layout, as a close ends them (`TreeLayout.close`): nothing is
		// waited for between reading it and writing it.
		for (const page of ends) await this.#kinds.end(workspaceId, page, false);
		return reading;
	}

	/**
	 * This run's first reading: the pages that went while DevHub was not running
	 * are made again (`PageKindPort.again`), and are in `reading` as the kind
	 * reads them. One that cannot be is said, and its pane leaves as any whose
	 * page is gone.
	 */
	async #anew(
		workspaceId: WorkspaceId,
		reading: Map<PageId, PageEntry>,
	): Promise<void> {
		const pages = this.#host.pages(workspaceId);
		if (pages.layout === undefined) return;
		const area = this.#area(workspaceId);
		const places = layOut(pages.layout, area);
		const gone = allPanes(pages.layout).flatMap((pane) =>
			pagesHeld(pane)
				.filter((id) => !reading.has(id))
				.map((id) => ({ page: pageOf(pages, id), paneId: pane.id })),
		);
		for (const port of this.#kinds.all()) {
			const its = gone.filter(({ page }) => page.content.kind === port.kind);
			if (port.again === undefined || its.length === 0) continue;
			const made = await Promise.allSettled(
				its.map(({ page, paneId }) => {
					const place = places.find((one) => one.id === paneId);
					return port.again!(
						workspaceId,
						page,
						place === undefined ? area : gridSizeOf(place),
					);
				}),
			);
			const failed = made.filter((one) => one.status === "rejected");
			for (const one of failed) this.#host.notAnew(one.reason);
			if (failed.length === made.length) continue;
			for (const entry of await this.#kinds.pages(workspaceId, port.kind))
				reading.set(entry.page.id, entry);
			if (this.#saidAnew) continue;
			this.#saidAnew = true;
			this.#host.tell(
				"DevHub が動いていないあいだに、ターミナルのプログラムは終了していました。同じ場所で新しいシェルを開きました。",
			);
		}
	}

	#setFaces(workspaceId: WorkspaceId, faces: PageFaces): void {
		if (!sameFaces(this.#host.faces(workspaceId), faces))
			this.#host.setFaces(workspaceId, faces);
	}

	/** Said before the page is laid out, too: its tab comes with its name. */
	called(workspaceId: WorkspaceId, { id, content }: Page, label: string): void {
		// The model holds these names, and they are not named again here.
		if (this.#kinds.namesItself(content.kind)) return;
		const faces = this.#host.faces(workspaceId);
		this.#setFaces(workspaceId, {
			...faces,
			[id]: { label, glyph: faces[id]?.glyph ?? content.kind },
		});
	}

	/** A terminal's label changed, in whichever of the Workspaces has it. */
	relabel(
		workspaceIds: readonly WorkspaceId[],
		ptyId: PtyId,
		label: string,
	): void {
		for (const workspaceId of workspaceIds) {
			const page = pageOfPty(this.#host.pages(workspaceId), ptyId);
			if (page !== undefined) this.called(workspaceId, page, label);
		}
	}
}

const endsWithItsPane = ({ content }: Page): boolean =>
	PAGE_KIND[content.kind].livesIn === "pane";

/** The panes that were bound to one that has gone: all of a unit goes, or none. */
function partnersLeft({ layout }: WorkspacePages, now: WorkspacePages) {
	if (layout === undefined) return [];
	const left = new Set(paneIds(now.layout));
	return paneIds(layout)
		.filter((id) => !left.has(id))
		.flatMap((id) => unitOf(layout, id).filter((one) => left.has(one)));
}

/**
 * With pages that end with their pane and have none: terminals an earlier
 * DevHub laid out (`PageEntry.adopted`) as the tabs they were in, in order, the
 * one that was on screen on screen when there was no layout; every other one a
 * tab of its own.
 */
export function takeIn(
	of: WorkspacePages,
	strays: readonly Pick<PageEntry, "page" | "adopted">[],
): WorkspacePages {
	const left = new Map(strays.map(({ page }) => [page.id, page] as const));
	const adopted = new Map<TabId, AdoptedTab>();
	for (const { adopted: one } of strays)
		if (one !== undefined) adopted.set(one.tab.id, one);
	let now: WorkspacePages = {
		pages: {
			...of.pages,
			...Object.fromEntries(strays.map(({ page }) => [page.id, page])),
		},
		layout: of.layout,
	};
	let shown: TabId | undefined;
	for (const { tab, active } of [...adopted.values()].sort(
		(a, b) => byCodeUnit(a.group, b.group) || a.order - b.order,
	)) {
		const layout = { tabs: [tab], activeId: tab.id };
		const gone = new Set(held(layout).filter((id) => !left.has(id)));
		const kept = withoutPages(layout, gone);
		if (kept === undefined) continue;
		for (const id of held(kept)) left.delete(id);
		if (active && of.layout === undefined) shown ??= tab.id;
		now = {
			pages: now.pages,
			layout:
				now.layout === undefined
					? kept
					: { ...now.layout, tabs: [...now.layout.tabs, ...kept.tabs] },
		};
	}
	if (shown !== undefined && now.layout !== undefined)
		now = { ...now, layout: selectTab(now.layout, shown) };
	for (const { id } of left.values())
		now = {
			pages: now.pages,
			layout: putInNewTab(now.layout, { id: mintId(), pageId: id }, false),
		};
	return now;
}
