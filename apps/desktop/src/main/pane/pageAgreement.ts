/**
 * A Workspace's tree and its kinds' pages, made to agree and read
 * (`treeLayout.ts` says the rule): what the last reading found, and what
 * each pane is called.
 */

import {
	covered,
	held,
	type LayoutTab,
	allPanes,
	paneIdsOf,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import { layOut, type LayoutArea } from "../../model/layoutPlaces.js";
import {
	lockedAt,
	pop,
	putInNewTab,
	remove,
	showInView,
	uncover,
	unitOf,
} from "../../model/layoutTree.js";
import {
	OWNED,
	type PageKind,
	type PageLook,
	pageHeld,
	type PageRef,
	VIEWS,
} from "../../model/pageKinds.js";
import { mintPageId, type PageId } from "../../model/pageId.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
import {
	type EndingPage,
	ownedBy,
	pageKindKey,
	type PageKinds,
} from "./pageKinds.js";
import { panesOf, type PagesRead } from "./panesRead.js";
import type { PageEntry, Pane } from "./ports.js";
import type { TreeLayoutHost } from "./treeLayout.js";

/** What agreeing needs of the app (`TreeLayoutHost`). */
export type PageAgreementHost = Pick<
	TreeLayoutHost,
	"layout" | "opened" | "setLayout" | "setLabels" | "notAnew" | "tell"
>;

export class PageAgreement {
	readonly #host: PageAgreementHost;
	readonly #kinds: PageKinds;
	/** The Workspace's area, in cells. */
	readonly #area: (workspaceId: string) => LayoutArea;
	/** Whether a page is being made for a pane laid out already. */
	readonly #beingMade: (of: PageKind, page: string) => boolean;
	/** The Workspaces read once in this run: the first makes pages anew (`anew`). */
	readonly #read = new Set<string>();
	/** Said once a run, whatever number of Workspaces it is of (`anew`). */
	#saidAnew = false;
	/** Each Workspace's panes' labels, as last published. */
	readonly #labels = new Map<string, ReadonlyMap<string, string>>();
	/** And what those drawn as other than their kind are drawn as. */
	readonly #looks = new Map<string, ReadonlyMap<string, PageLook>>();
	/** Each Workspace's pages as its last reading found them (`known`). */
	readonly #readings = new Map<string, PagesRead>();

	constructor(ports: {
		readonly host: PageAgreementHost;
		readonly kinds: PageKinds;
		readonly area: (workspaceId: string) => LayoutArea;
		readonly beingMade: (of: PageKind, page: string) => boolean;
	}) {
		this.#host = ports.host;
		this.#kinds = ports.kinds;
		this.#area = ports.area;
		this.#beingMade = ports.beingMade;
	}

	/** Whether the Workspace was read in this run. */
	hasRead(workspaceId: string): boolean {
		return this.#read.has(workspaceId);
	}

	known(workspaceId: string): readonly Pane[] | undefined {
		const layout = this.#host.layout(workspaceId);
		if (layout === undefined) return undefined;
		const reading: PagesRead = this.#readings.get(workspaceId) ?? new Map();
		const labels = this.#labels.get(workspaceId);
		// A pane the reading did not find (made since) is a pane all the same.
		return panesOf(layout, this.#area(workspaceId), reading, (node) => ({
			id: pageHeld(node),
			label: labels?.get(node.id) ?? node.of,
		})).map((pane) => {
			// The reading's name is of when it was read; the model's, of now.
			const name = this.#kinds.nameOf(pane.of)?.(workspaceId, pane.page);
			return name === undefined ? pane : { ...pane, label: name };
		});
	}

	/**
	 * The tree and the kinds' pages made to agree, and read: panes
	 * whose page is gone leave; pages owned by their pane that the
	 * tree does not hold come in as tabs. The panes of a kind the model
	 * lays out are as it says (`PageKindPort.modelLays`).
	 */
	async agreed(workspaceId: string): Promise<PagesRead> {
		const first = !this.#read.has(workspaceId);
		const reading = new Map<PageKind, ReadonlyMap<string, PageEntry>>();
		for (const port of this.#kinds.all())
			reading.set(
				port.of,
				port.of === "agent" || this.#host.opened(workspaceId)
					? await this.#kinds.pages(workspaceId, port.of)
					: new Map(),
			);
		if (first && this.#host.opened(workspaceId))
			await this.anew(workspaceId, reading);
		let layout = this.#host.layout(workspaceId);
		const before = layout;
		// A kind this DevHub cannot read keeps its panes as they are.
		// One whose page is being made (`placed`) is there, as it will be.
		// Which panes a kind of the model's has is not agreed here.
		const there = (one: PageRef) =>
			this.#kinds.modelLays(one.of) ||
			reading.get(one.of)?.has(pageHeld(one)) !== false ||
			this.#beingMade(one.of, pageHeld(one));
		// What ended under a pane leaves it first, so a pane whose top is
		// gone shows what is still there under it, else leaves.
		for (const { ref } of layout === undefined ? [] : covered(layout))
			if (layout !== undefined && !there(ref)) layout = uncover(layout, ref.id);
		// A locked tab keeps its panes whatever became of their pages (the
		// page says so in its pane).
		// A pane that leaves because its page ended takes its bound partner
		// with it (the set rule), unless the partner's kind refuses.
		const partners: PageId[] = [];
		for (const one of layout === undefined ? [] : allPanes(layout)) {
			if (layout === undefined) break;
			if (there(one) || lockedAt(layout, one.id)) continue;
			// A view whose page ended (a browser view, its web tab closed)
			// shows another of its kind's: one no pane shows, else the last.
			const others = [...(reading.get(one.of)?.keys() ?? [])];
			if (VIEWS[one.of] && others.length > 0) {
				const shown = new Set(
					allPanes(layout)
						.filter((other) => other.of === one.of)
						.map(pageHeld),
				);
				layout = showInView(
					layout,
					one.id,
					others.filter((other) => !shown.has(other)).at(-1) ?? others.at(-1)!,
				);
				continue;
			}
			if (one.under === undefined)
				partners.push(
					...unitOf(layout, one.id).filter((other) => other !== one.id),
				);
			layout = pop(layout, one.id);
		}
		for (const id of partners) {
			const pane =
				layout === undefined
					? undefined
					: allPanes(layout).find((one) => one.id === id);
			if (layout === undefined || pane === undefined) continue;
			const ending = ownedBy(pane).flatMap((one): EndingPage[] => {
				const page = reading.get(one.of)?.get(pageHeld(one));
				return page === undefined ? [] : [{ of: one.of, page }];
			});
			const refused = this.#kinds.refusals(workspaceId, ending)[0];
			if (refused !== undefined) {
				// It stays, an ordinary pane now (`pop` left it unbound).
				this.#host.tell(
					`結ばれていたペーンが閉じましたが、「${refused.page.label}」は閉じると失われるか止まるものがあるため残しました。`,
				);
				continue;
			}
			for (const { of, page } of ending) {
				await this.#kinds.of(of).end(workspaceId, page.id);
				const pages = new Map(reading.get(of));
				pages.delete(page.id);
				reading.set(of, pages);
			}
			layout = remove(layout, id);
		}
		this.#read.add(workspaceId);
		const inTree = new Set(
			layout === undefined
				? []
				: held(layout).map((one) => pageKindKey(one.of, pageHeld(one))),
		);
		for (const [of, pages] of reading) {
			if (!OWNED[of] || this.#kinds.modelLays(of)) continue;
			layout = takeIn(
				layout,
				of,
				[...pages.values()].filter(
					(one) => !inTree.has(pageKindKey(of, one.id)),
				),
			);
		}
		if (layout !== before) this.#host.setLayout(workspaceId, layout);
		this.label(
			workspaceId,
			new Map(
				(layout === undefined ? [] : allPanes(layout)).flatMap((one) => {
					// A page whose name the model holds is not named again here.
					if (this.#kinds.nameOf(one.of) !== undefined) return [];
					const page = reading.get(one.of)?.get(pageHeld(one));
					// One being made is called what it was laid out as (`called`).
					const label =
						page?.label ??
						(this.#beingMade(one.of, pageHeld(one))
							? this.#labels.get(workspaceId)?.get(one.id)
							: undefined);
					return label === undefined ? [] : [[one.id, label] as const];
				}),
			),
		);
		this.#readings.set(workspaceId, reading);
		return reading;
	}

	/**
	 * This run's first reading: the pages that went while DevHub was not
	 * running are made again in their panes, by the kinds that can
	 * (`PageKindPort.again`), and are in `reading` as the kind reads them. One
	 * that cannot be is said, and its pane leaves as any whose page is gone.
	 */
	private async anew(
		workspaceId: string,
		reading: Map<PageKind, ReadonlyMap<string, PageEntry>>,
	): Promise<void> {
		const layout = this.#host.layout(workspaceId);
		if (layout === undefined) return;
		const area = this.#area(workspaceId);
		const places = layOut(layout, area);
		for (const port of this.#kinds.all()) {
			const gone = held(layout).filter(
				(one) =>
					one.of === port.of &&
					reading.get(one.of)?.has(pageHeld(one)) !== true,
			);
			if (port.again === undefined || gone.length === 0) continue;
			const made = await Promise.allSettled(
				gone.map((one) => {
					const place = places.find((pane) => pane.id === one.id);
					return port.again!(
						workspaceId,
						one.id,
						place === undefined
							? area
							: { cols: place.width, rows: place.height },
					);
				}),
			);
			const failed = made.filter((one) => one.status === "rejected");
			for (const one of failed) this.#host.notAnew(one.reason);
			if (failed.length === made.length) continue;
			reading.set(port.of, await this.#kinds.pages(workspaceId, port.of));
			if (this.#saidAnew) continue;
			this.#saidAnew = true;
			this.#host.tell(
				"DevHub が動いていないあいだに、ターミナルのプログラムは終了していました。同じ場所で新しいシェルを開きました。",
			);
		}
	}

	/**
	 * Publish the Workspace's labels, and what its pages are drawn as (read
	 * here: it changes only as a label does), when either changed.
	 */
	private label(
		workspaceId: string,
		labels: ReadonlyMap<string, string>,
	): void {
		const layout = this.#host.layout(workspaceId);
		const looks = new Map(
			(layout === undefined ? [] : held(layout)).flatMap((one) => {
				const look = this.#kinds.lookOf(workspaceId, one.of, pageHeld(one));
				return look === one.of ? [] : [[one.id, look] as const];
			}),
		);
		if (
			same(this.#labels.get(workspaceId), labels) &&
			same(this.#looks.get(workspaceId), looks)
		)
			return;
		this.#labels.set(workspaceId, labels);
		this.#looks.set(workspaceId, looks);
		this.#host.setLabels(workspaceId, labels, looks);
	}

	/**
	 * A page's label changed (a terminal's program, title or folder, as
	 * its stream said), or a pane was turned to the page: every pane showing
	 * it is called by it.
	 */
	relabel(
		workspaceIds: readonly string[],
		of: PageKind,
		page: string,
		label: string,
	): void {
		// The model holds these names, and they are not named again here.
		if (this.#kinds.nameOf(of) !== undefined) return;
		for (const workspaceId of workspaceIds) {
			const layout = this.#host.layout(workspaceId);
			if (layout === undefined) continue;
			const panes = allPanes(layout).filter(
				(one) => one.of === of && pageHeld(one) === page,
			);
			if (panes.length === 0) continue;
			const next = new Map(this.#labels.get(workspaceId));
			for (const one of panes) next.set(one.id, label);
			this.label(workspaceId, next);
		}
	}

	/** A pane about to be laid out for a page called `label`: its tab comes with its name. */
	called(workspaceId: string, pane: string, label: string): void {
		this.label(
			workspaceId,
			new Map(this.#labels.get(workspaceId)).set(pane, label),
		);
	}

	/** The panes `gone` left the tree: they are called nothing. */
	unlabel(workspaceId: string, gone: readonly string[]): void {
		this.label(
			workspaceId,
			new Map(
				[...(this.#labels.get(workspaceId) ?? [])].filter(
					([id]) => !gone.includes(id),
				),
			),
		);
	}
}

function same(
	before: ReadonlyMap<string, string> | undefined,
	now: ReadonlyMap<string, string>,
): boolean {
	return (
		before?.size === now.size &&
		[...now].every(([id, said]) => before.get(id) === said)
	);
}

/**
 * Pages owned by their pane that the tree does not hold, taken in:
 * terminals that were laid out before step 3 (`PageEntry.adopted`) as the
 * tabs they were in, in order, the one that was on screen on screen when
 * the tree had none; every other one a tab of its own.
 */
export function takeIn(
	layout: WorkspaceLayout | undefined,
	of: PageKind,
	strays: readonly { readonly id: string; readonly adopted?: AdoptedTab }[],
): WorkspaceLayout | undefined {
	const ids = new Set<string>(strays.map((pty) => pty.id));
	const tabs = new Map<string, AdoptedTab>();
	for (const pty of strays) {
		const tab = pty.adopted;
		if (tab === undefined || !paneIdsOf(tab.root).some((id) => id === pty.id))
			continue;
		tabs.set(`${tab.group}\u0000${String(tab.order)}`, tab);
	}
	const ordered = [...tabs.values()].sort((a, b) =>
		a.group < b.group ? -1 : a.group > b.group ? 1 : a.order - b.order,
	);
	const taken = new Set<string>();
	const made: LayoutTab[] = [];
	let shown: number | undefined;
	for (const tab of ordered) {
		let one: WorkspaceLayout | undefined = {
			tabs: [
				{
					root: tab.root,
					focused: tab.focused,
					...(tab.zoomed === undefined ? {} : { zoomed: tab.zoomed }),
				},
			],
			active: 0,
		};
		for (const id of paneIdsOf(tab.root))
			if (!ids.has(id) || taken.has(id)) one = one && remove(one, id);
		const kept = one?.tabs[0];
		if (kept === undefined) continue;
		for (const id of paneIdsOf(kept.root)) taken.add(id);
		if (tab.active && shown === undefined) shown = made.length;
		made.push(kept);
	}
	let next = layout;
	if (made.length > 0)
		next =
			next === undefined
				? { tabs: made, active: shown ?? 0 }
				: { ...next, tabs: [...next.tabs, ...made] };
	for (const pty of strays) {
		if (taken.has(pty.id)) continue;
		// A terminal's page is its pane's own id; any other kind's pane
		// is a new id showing it.
		const page: PageRef =
			of === "terminal"
				? { id: pty.id as PageId, of }
				: { id: mintPageId(), of, page: pty.id };
		next = putInNewTab(next, page, false);
	}
	return next;
}
