/**
 * A Workspace's layout, kept by DevHub (`ports.ts`, `PaneLayout`): its tabs
 * and panes are the Workspace's layout tree (`model/layoutTree.ts`, kept in
 * the app model, persisted with the state and drawn by its page), and each
 * pane shows a page of its kind, which that kind's port reads, makes and
 * ends (`PageKindPort`: a terminal's PTY, `terminalPages.ts`; an Agent,
 * a browser tab, …). Nothing of a backend's is here.
 *
 * The tree and the kinds' pages are two facts that must agree: a pane
 * whose page is gone (its program ended, its Agent stopped, its browser
 * tab closed) leaves the tree, and a page owned by its pane that the
 * tree does not hold (a state file that did not read, a crash between a
 * spawn and the write, an Agent started from the CLI) comes in as a tab of
 * its own. Every reading makes them agree (`list`), and an ending a kind
 * reports is taken out at once (`exited`). (`pageAgreement.ts`; the kinds are
 * `pageKinds.ts`, the making of a page `newPages.ts`.)
 *
 * What each pane is called is published here too, for every pane whether
 * drawn or not: its page's label, from every reading, and anew as it
 * changes (`relabel`). A page never learns it from a view.
 *
 * Closing panes is one rule for every close: a kind may refuse to end a
 * page owned by its pane, with a reason (`PageKindPort.refusal`); then
 * nothing closes and every refusal is said (`EndRefused`), unless forced.
 *
 * A terminal the first reading of this run finds gone went while DevHub was
 * not running, with the machine most likely: its pane is as the person left
 * it, and gets a new shell where the old one was (`anew`,
 * `PageKindPort.again`). When the machine's tmux server dies under a running
 * DevHub (`serverLost`), its terminals are lost, and said so: a Workspace
 * whose whole layout was lost has none and a sentence saying why
 * (`Workspace.terminalEnded`), and nothing is started in its pane until the
 * person starts a terminal (`newTab`).
 */

import { inTurn, type Turns } from "../../model/inTurn.js";
import {
	noPane,
	allowed,
	detach,
	divide,
	equalize,
	fixSize,
	type FixWord,
	focus,
	go,
	joinTab,
	laidAt,
	lockedAt,
	move,
	moveTab,
	type MoveTo,
	nothingLaidOut,
	type PanePlace,
	pop,
	remove,
	renameTab,
	resize,
	showInView,
	rotate,
	selectTab,
	setBroadcast,
	swap,
	topOf,
	unitOf,
	zoom,
} from "../../model/layoutTree.js";
import {
	focusedOf,
	held,
	paneHolding,
	allPanes,
	paneIdsOf,
	type PaneNode,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import {
	type LayoutDirection,
	DEFAULT_AREA,
	layOut,
	type LayoutArea,
	type PaneSize,
} from "../../model/layoutPlaces.js";
import {
	type PageKind,
	type PageLook,
	pageHeld,
	VIEWS,
} from "../../model/pageKinds.js";
import { renderings, takeRendering } from "../../model/layoutRenderings.js";
import { mintPageId, type PageId } from "../../model/pageId.js";
import { NewPages } from "./newPages.js";
import { PageAgreement } from "./pageAgreement.js";
import { ownedBy, PageKinds } from "./pageKinds.js";
import { panesOf } from "./panesRead.js";
import {
	EndRefused,
	type FreshWhat,
	type LaidOut,
	type PageEntry,
	type PageKindPort,
	type Pane,
	type PaneLayout,
	type PaneWhat,
} from "./ports.js";

/** What the tree layout needs of the app. */
export interface TreeLayoutHost {
	/**
	 * Settled once the pages can be asked for: they are programs' (a machine's
	 * terminals), and none is started before the login shell's environment is
	 * there.
	 */
	started(): Promise<unknown>;
	/** The Workspace's layout in the app model; undefined: it has none. */
	layout(workspaceId: string): WorkspaceLayout | undefined;
	/**
	 * Whether it is open. One that is not has a folder nobody has found yet,
	 * so its Agents' panes are all it has: no other kind is asked for its
	 * pages there, or for a new one.
	 */
	opened(workspaceId: string): boolean;
	/**
	 * Write it to the app model (undefined: it has none now; `ended`: and
	 * its panes were lost, why).
	 */
	setLayout(
		workspaceId: string,
		layout: WorkspaceLayout | undefined,
		ended?: string,
	): void;
	/** Why the Workspace's layout was lost, while it has none. */
	ended(workspaceId: string): string | undefined;
	/** What the Workspace's panes are called, by id, but those the model names itself (`PageKindPort.nameOf`), written to the app model. */
	setLabels(
		workspaceId: string,
		labels: ReadonlyMap<string, string>,
		/** Of those drawn as other than their kind, the pages beneath too. */
		looks: ReadonlyMap<string, PageLook>,
	): void;
	/** A page could not be made again in its pane, which leaves (`anew`): why. */
	notAnew(failure: unknown): void;
	/** Something DevHub did by a rule, told to the person once (a sentence). */
	tell(message: string): void;
}

export class TreeLayout implements PaneLayout {
	private readonly areas = new Map<string, LayoutArea>();
	/** One change at a time per Workspace: a spawn and its write are one step. */
	private readonly queues: Turns<string> = new Map();
	private readonly host: TreeLayoutHost;
	readonly kinds: PageKinds;
	private readonly newPages: NewPages;
	private readonly agreement: PageAgreement;

	constructor(host: TreeLayoutHost, ports: readonly PageKindPort[]) {
		this.host = host;
		this.kinds = new PageKinds(ports);
		const parts = {
			host,
			kinds: this.kinds,
			area: (workspaceId: string) => this.area(workspaceId),
		};
		this.newPages = new NewPages({
			...parts,
			called: (workspaceId, pane, label) => {
				this.agreement.called(workspaceId, pane, label);
			},
		});
		this.agreement = new PageAgreement({
			...parts,
			beingMade: (of, page) => this.newPages.beingMade(of, page),
		});
	}

	/** The Workspace's area, in cells, as its page last measured it. */
	area(workspaceId: string): LayoutArea {
		return this.areas.get(workspaceId) ?? DEFAULT_AREA;
	}

	setArea(workspaceId: string, area: LayoutArea): void {
		if (area.cols > 0 && area.rows > 0) this.areas.set(workspaceId, area);
	}

	current(workspaceId: string): WorkspaceLayout | undefined {
		return this.host.layout(workspaceId);
	}

	/**
	 * The Workspace's tree as its requests so far leave it: asked by one
	 * that reads the tree (`current`) to decide where its page goes.
	 */
	async settled(workspaceId: string): Promise<void> {
		await this.serial(workspaceId, () => Promise.resolve());
	}

	private serial<T>(workspaceId: string, step: () => Promise<T>): Promise<T> {
		return inTurn(this.queues, workspaceId, step);
	}

	/**
	 * `step`, which asks for the pages, in its turn: a turn taken once they can
	 * be asked for (`started`), so the panes that are there are gone to and
	 * laid out meanwhile.
	 */
	private async reading<T>(
		workspaceId: string,
		step: () => Promise<T>,
	): Promise<T> {
		await this.host.started();
		return this.serial(workspaceId, step);
	}

	private change(
		workspaceId: string,
		op: (layout: WorkspaceLayout) => WorkspaceLayout | undefined,
	): void {
		const layout = this.host.layout(workspaceId);
		if (layout === undefined) nothingLaidOut();
		this.host.setLayout(workspaceId, op(layout));
	}

	held(workspaceId: string): readonly string[] {
		const layout = this.host.layout(workspaceId);
		return layout === undefined ? [] : held(layout).map((one) => one.id);
	}

	known(workspaceId: string): readonly Pane[] | undefined {
		return this.agreement.known(workspaceId);
	}

	/**
	 * Settled once the page of a pane laid out before it (`paneIsPage`)
	 * has been made, or was not: what draws the pane waits for this before
	 * it reads the page. So does one a run before this one laid out: the
	 * Workspace's first reading makes it again if it is gone (`anew`). At
	 * once for any other page.
	 *
	 * True, once, for a page this made and nothing has drawn yet: it is
	 * there, this Workspace's, and whoever draws it need not ask its kind
	 * whether it is (a listing of the terminals, for a terminal's view).
	 */
	async made(
		workspaceId: string,
		of: PageKind,
		page: string,
	): Promise<boolean> {
		if (
			!this.agreement.hasRead(workspaceId) &&
			!this.newPages.beingMade(of, page) &&
			this.kinds.of(of).again !== undefined
		)
			// A reading that fails is said by whoever draws the page: it asks
			// the same server next.
			await this.list(workspaceId).catch(() => undefined);
		return this.newPages.drawable(of, page);
	}

	async list(workspaceId: string): Promise<readonly Pane[] | undefined> {
		return this.reading(workspaceId, async () => {
			const reading = await this.agreement.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) return undefined;
			return panesOf(layout, this.area(workspaceId), reading);
		});
	}

	/** A page's label changed (`PageAgreement.relabel`). */
	relabel(
		workspaceIds: readonly string[],
		of: PageKind,
		page: string,
		label: string,
	): void {
		this.agreement.relabel(workspaceIds, of, page, label);
	}

	/**
	 * The tmux server the Workspaces' terminals ran in died, which its
	 * runtime tells the person (`TmuxServer.serverDied`): every terminal they
	 * had is lost with it. Their panes go, the whole tree with the sentence
	 * why in its place when nothing else is left; nothing is started in
	 * their panes.
	 */
	serverLost(workspaceIds: readonly string[]): void {
		for (const workspaceId of workspaceIds) {
			void this.serial(workspaceId, async () => {
				let layout = this.host.layout(workspaceId);
				if (layout === undefined) return;
				const lost = allPanes(layout).filter((one) => one.of === "terminal");
				if (lost.length === 0) return;
				for (const one of lost) layout = layout && remove(layout, one.id);
				this.agreement.unlabel(
					workspaceId,
					lost.map((one) => one.id),
				);
				this.host.setLayout(
					workspaceId,
					layout,
					layout === undefined
						? `ターミナルが動いていた tmux サーバーが予期せず終了しました。ペーン ${String(lost.length)} 個と、その中のプログラムも一緒に終わりました。`
						: undefined,
				);
			});
		}
	}

	/**
	 * The Workspace's page is seen (`shown`): its tree agreed with its
	 * pages, and the focused pane's id; undefined when it holds nothing —
	 * an empty Workspace stays empty: nothing is started for it.
	 */
	async ensure(workspaceId: string): Promise<PageId | undefined> {
		return this.reading(workspaceId, async () => {
			await this.agreement.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			return layout?.tabs[layout.active]!.focused;
		});
	}

	async split(
		workspaceId: string,
		of: PageId,
		direction: LayoutDirection,
		options: {
			readonly size?: PaneSize;
			readonly focus: boolean;
			readonly what: PaneWhat;
			readonly fresh?: FreshWhat;
			/** The new pane and `of` are bound: one unit (`unitOf`). */
			readonly bound?: boolean;
			/**
			 * An open, not a split asked for: where the tab is locked and no
			 * pane can be made, it opens over `of` instead.
			 */
			readonly orOver?: boolean;
			readonly laid?: LaidOut;
		},
	): Promise<PageId> {
		if (options.orOver === true) {
			const now = this.host.layout(workspaceId);
			if (now !== undefined && lockedAt(now, of))
				return this.push(workspaceId, of, options.what);
		}
		return this.serial(workspaceId, async () => {
			const area = this.area(workspaceId);
			const place: PanePlace = {
				kind: "beside",
				pane: of,
				direction,
				...(options.size === undefined ? {} : { size: options.size }),
				area,
				...(options.bound === true ? { bound: true } : {}),
				focus: options.focus,
			};
			// Where it goes, worked out with a stand-in of its kind first: the
			// new page is made at the size of its pane. (A refusal — a pane
			// bound already — comes here, before anything is made.)
			const probe = { id: mintPageId(), of: "terminal" } as const;
			const cells = layOut(
				laidAt(this.host.layout(workspaceId), probe, place),
				area,
			).find((one) => one.id === probe.id)!;
			const page = await this.newPages.placed(
				workspaceId,
				options.what,
				{ cols: cells.width, rows: cells.height },
				place,
				options.laid,
				options.fresh && { from: of, what: options.fresh },
			);
			return page.id;
		});
	}

	/**
	 * Something new over a pane (`push`): made at the pane's size, shown in
	 * its pane, what the pane showed kept under it. `onto` may be covered
	 * already: it goes over what covers it.
	 */
	async push(
		workspaceId: string,
		onto: string,
		what: PaneWhat,
	): Promise<PageId> {
		return this.serial(workspaceId, async () => {
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) nothingLaidOut();
			const over = topOf(layout, onto);
			const cells = layOut(layout, this.area(workspaceId)).find(
				(one) => one.id === over,
			);
			const page = await this.newPages.placed(
				workspaceId,
				what,
				cells === undefined
					? this.area(workspaceId)
					: { cols: cells.width, rows: cells.height },
				{ kind: "over", pane: onto },
			);
			return page.id;
		});
	}

	/** A view shows another of the Workspace's pages of its kind, and draws it. */
	async retarget(
		workspaceId: string,
		pane: PageId,
		page: string,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const layout = this.host.layout(workspaceId);
			const node = (layout === undefined ? [] : allPanes(layout)).find(
				(one) => one.id === pane,
			);
			if (node === undefined) noPane(pane);
			const { label } = await this.kinds.mustHave(workspaceId, node.of, page);
			this.change(workspaceId, (now) => showInView(now, pane, page));
			this.agreement.relabel([workspaceId], node.of, page, label);
		});
	}

	/** The top of a pane's stack becomes a pane of its own, to its right. */
	async detach(workspaceId: string, pane: PageId): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				detach(layout, pane, this.area(workspaceId)),
			);
		});
	}

	/**
	 * The pane that holds the page of a kind `is` says yes to: the one
	 * showing it, or the one it is under.
	 */
	async holder(
		workspaceId: string,
		of: PageKind,
		is: (page: PageEntry) => boolean,
	): Promise<PageId | undefined> {
		return this.reading(workspaceId, async () => {
			const reading = await this.agreement.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) return undefined;
			for (const page of reading.get(of)?.values() ?? [])
				if (is(page)) return paneHolding(layout, of, page.id);
			return undefined;
		});
	}

	async newTab(
		workspaceId: string,
		options: {
			readonly focus: boolean;
			readonly what: PaneWhat;
			readonly fresh?: FreshWhat;
			readonly laid?: LaidOut;
			readonly at?: number;
		},
	): Promise<PageId> {
		return this.reading(workspaceId, async () => {
			// This run's first reading comes before what it makes: what a
			// previous run left and is gone is said then, and a page made now
			// that ends before any other reading is never taken for one that
			// was not there when DevHub started (an empty Workspace's first
			// terminal is made here, with no reading before it).
			if (!this.agreement.hasRead(workspaceId))
				await this.agreement.agreed(workspaceId);
			// What the new tab is like: the pane the keyboard is in.
			const before = this.host.layout(workspaceId);
			const from = before?.tabs[before.active]?.focused;
			const page = await this.newPages.placed(
				workspaceId,
				options.what,
				this.area(workspaceId),
				{
					kind: "tab",
					focus: options.focus,
					...(options.at === undefined ? {} : { at: options.at }),
				},
				options.laid,
				options.fresh && { from, what: options.fresh },
			);
			return page.id;
		});
	}

	async selectTab(
		workspaceId: string,
		tab: number | "next" | "prev",
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				selectTab(layout, typeof tab === "number" ? tab - 1 : tab),
			);
		});
	}

	async moveTab(
		workspaceId: string,
		to: number | "next" | "prev",
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => {
				const count = layout.tabs.length;
				const at =
					typeof to === "number"
						? to - 1
						: (layout.active + (to === "next" ? 1 : count - 1)) % count;
				return moveTab(layout, at);
			});
		});
	}

	async broadcast(
		workspaceId: string,
		tab: number | undefined,
		to: "on" | "off" | "toggle",
	): Promise<boolean> {
		return this.serial(workspaceId, async () => {
			let on = false;
			this.change(workspaceId, (layout) => {
				const index = tab === undefined ? layout.active : tab - 1;
				const next = setBroadcast(layout, index, to);
				on = next.tabs[index]?.broadcast === true;
				return next;
			});
			return on;
		});
	}

	async renameTab(workspaceId: string, name: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => renameTab(layout, name));
		});
	}

	async focus(workspaceId: string, pane: PageId): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => drawnAt(focus(layout, pane), pane));
		});
	}

	/**
	 * Show one of the Workspace's pages with the keys: at the pane that
	 * draws it (or, dimmed everywhere, the first that shows it, which takes
	 * the drawing), else at a new pane right of the focused one, else —
	 * nothing laid out yet — in a tab of its own. `show_page:` and an
	 * Editor extension's `:{Ex}` open a page so, a link a browser tab. Its
	 * pane's id. Without `focus` (an Agent asking the person in its
	 * browser) the keys stay where they are.
	 */
	async show(
		workspaceId: string,
		of: PageKind,
		page: string,
		options: {
			readonly focus: boolean;
			/** The pane it is shown for: its tab's views, and right of it. */
			readonly beside?: PageId;
			/** Shown nowhere yet, it gets a tab of its own, as `newTab` gives it. */
			readonly ownTab?: true;
		} = { focus: true },
	): Promise<PageId> {
		return this.serial(workspaceId, async () => {
			const { label } = await this.kinds.mustHave(workspaceId, of, page);
			const layout = this.host.layout(workspaceId);
			const showing = (layout === undefined ? [] : allPanes(layout)).filter(
				(one) => one.of === of && pageHeld(one) === page,
			);
			const drawn = renderings(layout ?? { tabs: [], active: 0 });
			const there =
				showing.find((one) => drawn.get(one.id)?.kind === "live") ?? showing[0];
			if (layout !== undefined && there !== undefined) {
				const next = drawnAt(
					options.focus ? focus(layout, there.id) : layout,
					there.id,
				);
				if (next !== layout) this.host.setLayout(workspaceId, next);
				return there.id;
			}
			const made = { id: mintPageId(), of, page };
			const besideTab =
				layout === undefined || options.beside === undefined
					? undefined
					: layout.tabs.findIndex((one) =>
							paneIdsOf(one.root).includes(options.beside!),
						);
			const tab =
				besideTab === undefined || besideTab < 0
					? layout?.tabs[layout.active]
					: layout?.tabs[besideTab];
			if (layout !== undefined && tab !== undefined && VIEWS[of]) {
				const views = allPanes({ tabs: [tab], active: 0 }).filter(
					(one) => one.of === of,
				);
				const view =
					views.find((one) => one.id === tab.focused) ??
					[...views].sort((a, b) => (b.given ?? 0) - (a.given ?? 0))[0];
				if (view !== undefined) {
					const turned = showInView(layout, view.id, page);
					this.host.setLayout(
						workspaceId,
						options.focus ? focus(turned, view.id) : turned,
					);
					this.agreement.relabel([workspaceId], of, page, label);
					return view.id;
				}
			}
			const from =
				options.beside !== undefined &&
				tab !== undefined &&
				paneIdsOf(tab.root).includes(options.beside)
					? options.beside
					: tab?.focused;
			// (A locked tab takes no pane: `laidAt` makes it in an ordinary one.)
			this.host.setLayout(
				workspaceId,
				laidAt(
					layout,
					made,
					layout === undefined || from === undefined || options.ownTab === true
						? { kind: "tab", focus: options.focus }
						: {
								kind: "beside",
								pane: from,
								direction: "right",
								area: this.area(workspaceId),
								focus: options.focus,
							},
				),
			);
			this.agreement.relabel([workspaceId], of, page, label);
			return made.id;
		});
	}

	/**
	 * Undo a `show`: the tree, `shown` as that left it, is again what it
	 * was before. Once anything else in it has moved, that stays as it is:
	 * the pane the `show` made goes, and the keys, if they are still where
	 * it put them, go back to the pane they were in.
	 */
	async putBack(
		workspaceId: string,
		shown: WorkspaceLayout | undefined,
		was: WorkspaceLayout | undefined,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const now = this.host.layout(workspaceId);
			if (now === shown) {
				this.host.setLayout(workspaceId, was);
				// A view it turned to another page is called what it shows again.
				await this.agreement.agreed(workspaceId);
				return;
			}
			const before = new Set(
				(was === undefined ? [] : allPanes(was)).map((one) => one.id),
			);
			const made = (shown === undefined ? [] : allPanes(shown)).find(
				(one) => !before.has(one.id),
			);
			if (now === undefined) return;
			const has = (layout: WorkspaceLayout, pane: string) =>
				allPanes(layout).some((one) => one.id === pane);
			const left =
				made !== undefined && has(now, made.id) ? remove(now, made.id) : now;
			const had = focusedOf(was);
			this.host.setLayout(
				workspaceId,
				left !== undefined &&
					had !== undefined &&
					has(left, had) &&
					focusedOf(now) === focusedOf(shown)
					? focus(left, had)
					: left,
			);
		});
	}

	async go(workspaceId: string, direction: LayoutDirection): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				go(layout, direction, this.area(workspaceId)),
			);
		});
	}

	async move(workspaceId: string, pane: PageId, to: MoveTo): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				move(
					layout,
					pane,
					typeof to === "object" && "tab" in to
						? { ...to, tab: to.tab - 1 }
						: to,
				),
			);
		});
	}

	async joinTab(
		workspaceId: string,
		tab: number,
		side: LayoutDirection,
		of: PageId | undefined,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				joinTab(
					layout,
					tab - 1,
					of === undefined
						? { tab: layout.active, side }
						: { beside: of, side },
				),
			);
		});
	}

	async swap(workspaceId: string, pane: PageId, other: PageId): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => swap(layout, pane, other));
		});
	}

	async rotate(
		workspaceId: string,
		pane: PageId,
		reverse: boolean,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => rotate(layout, pane, reverse));
		});
	}

	async resize(
		workspaceId: string,
		pane: PageId,
		size: { readonly width?: PaneSize; readonly height?: PaneSize },
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const area = this.area(workspaceId);
			const cells = (one: PaneSize, whole: number): number =>
				"percent" in one ? Math.round((one.percent / 100) * whole) : one.cells;
			this.change(workspaceId, (layout) =>
				resize(
					layout,
					pane,
					{
						...(size.width === undefined
							? {}
							: { width: cells(size.width, area.cols) }),
						...(size.height === undefined
							? {}
							: { height: cells(size.height, area.rows) }),
					},
					area,
				),
			);
		});
	}

	/**
	 * A border the page's pointer dragged: the split at `path` of tab `tab`
	 * (0-based) shared out as `sizes`, in pixels (`layoutTree.ts`, `divide`).
	 */
	async divide(
		workspaceId: string,
		tab: number,
		path: readonly number[],
		sizes: readonly number[],
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => divide(layout, tab, path, sizes));
		});
	}

	/** Fix a pane's size, or free it (`pane fix`): whether it is fixed now. */
	async fix(workspaceId: string, pane: PageId, to: FixWord): Promise<boolean> {
		return this.serial(workspaceId, async () => {
			let fixed = false;
			this.change(workspaceId, (layout) => {
				const next = fixSize(layout, pane, to, this.area(workspaceId));
				fixed =
					allPanes(next).find((one) => one.id === pane)?.fixed !== undefined;
				return next;
			});
			return fixed;
		});
	}

	/**
	 * The Workspace's page measured its area (`setArea`) and is on screen:
	 * its tree is agreed with its pages (`ensure`).
	 */
	async shown(workspaceId: string, area: LayoutArea): Promise<void> {
		this.setArea(workspaceId, area);
		await this.ensure(workspaceId);
	}

	async equalize(workspaceId: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, equalize);
		});
	}

	async zoom(workspaceId: string, pane: PageId): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => zoom(layout, pane));
		});
	}

	async close(
		workspaceId: string,
		panes: readonly PageId[],
		force: boolean,
		top = false,
		alone = false,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const layout = this.host.layout(workspaceId);
			const all = layout === undefined ? [] : allPanes(layout);
			// A pane that leaves takes its bound partner with it, whole (the
			// set rule: all or none); one only uncovered (`top`, something
			// under it) stays, and so does its partner.
			const closing = new Map<string, { pane: PaneNode; whole: boolean }>();
			for (const id of panes) {
				const pane = all.find((leaf) => leaf.id === id);
				if (pane === undefined) noPane(id);
				const whole = !top || (pane.under ?? []).length === 0;
				if (!whole) {
					if (!closing.has(id)) closing.set(id, { pane, whole });
					continue;
				}
				for (const member of alone ? [id] : unitOf(layout!, id))
					closing.set(member, {
						pane: all.find((leaf) => leaf.id === member)!,
						whole: true,
					});
			}
			allowed(
				layout,
				"close",
				[...closing.values()]
					.filter((one) => one.whole)
					.map((one) => one.pane.id),
			);
			// A pane closed ends everything it holds, what it shows and what
			// that covers; `top`: only what it shows.
			const owned = [...closing.values()].flatMap(({ pane, whole }) =>
				ownedBy(pane, whole).map((one) => ({ one, pane: pane.id })),
			);
			// What may refuse is a page as it is now (the program in front of
			// a terminal's shell), which only its kind can say: the kinds that
			// have a page ending here are read, and no other. A close that
			// ends no terminal does not wait for the terminals to be listed.
			const reading = new Map<PageKind, ReadonlyMap<string, PageEntry>>();
			for (const of of new Set(owned.map(({ one }) => one.of)))
				reading.set(of, await this.kinds.pages(workspaceId, of));
			const ending = owned.flatMap(({ one, pane }) => {
				const page = reading.get(one.of)?.get(pageHeld(one));
				return page === undefined ? [] : [{ of: one.of, page, pane }];
			});
			const refused = force ? [] : this.kinds.refusals(workspaceId, ending);
			if (refused.length > 0)
				throw new EndRefused(
					refused.map(({ pane, page, reason }) => ({
						pane,
						label: page.label,
						reason,
					})),
				);
			// The tree first, now that nothing refuses: the panes leave in the
			// next frame, and their pages end behind them. One that then does
			// not end is a page with no pane, which the next reading takes in
			// as a tab (`agreed`), and the failure is said. The tree as it is
			// now: a pane that left while its kind was read has left.
			let next = this.host.layout(workspaceId);
			for (const { pane, whole } of closing.values()) {
				if (next === undefined) break;
				if (!allPanes(next).some((leaf) => leaf.id === pane.id)) continue;
				next = whole ? remove(next, pane.id) : pop(next, pane.id);
			}
			this.host.setLayout(workspaceId, next);
			for (const { of, page } of ending) {
				this.newPages.ended(of, page.id);
				await this.kinds.of(of).end(workspaceId, page.id);
			}
		});
	}

	/**
	 * A page ended by itself (a terminal's program, as its stream said):
	 * the trees that show it agree with the kinds' pages again, so its
	 * panes leave at once, and one that stays after its program (`--keep`, or
	 * one that ended at once) is read as ended until it is closed. A reading that fails is said.
	 */
	exited(
		workspaceIds: readonly string[],
		of: PageKind,
		page: string,
		failed: (failure: unknown) => void,
	): void {
		for (const workspaceId of workspaceIds) {
			const layout = this.host.layout(workspaceId);
			if (layout === undefined || paneHolding(layout, of, page) === undefined)
				continue;
			void this.list(workspaceId).catch((failure: unknown) => {
				// Closed meanwhile (its terminals end with it): its panes went
				// with its tree, and nothing is left to agree.
				if (this.host.layout(workspaceId) !== undefined) failed(failure);
			});
		}
	}
}

/** The page of `pane` drawn at `pane`: a dimmed one takes the drawing. */
function drawnAt(layout: WorkspaceLayout, pane: string): WorkspaceLayout {
	return renderings(layout).get(pane)?.kind === "dimmed"
		? takeRendering(layout, pane)
		: layout;
}
