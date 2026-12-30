/**
 * A Workspace's layout, kept by DevHub: its tabs and panes are its layout tree
 * (`model/layoutTree.ts`, kept in the app model and persisted with the state),
 * and each pane shows a page of the Workspace's (`model/workspacePages.ts`),
 * which its kind has through that kind's port (`PageKindPort`).
 *
 * The Workspace's pages and what the kinds have are two facts that must agree:
 * a page that is gone (its program ended, its Agent stopped) leaves, its pane
 * with it, and one that ends with its pane and has none (a state file that did
 * not read, a crash between a spawn and the write) comes in as a tab of its
 * own. Every reading makes them agree (`pageAgreement.ts`), and an ending a kind
 * reports is taken out at once (`exited`).
 *
 * What each page is called is published here too, drawn or not: a page never
 * learns it from a view.
 */

import {
	mintId,
	type PageId,
	type PaneId,
	type PtyId,
	type SplitId,
	type TabId,
	type WorkspaceId,
} from "../../model/ids.js";
import { inTurn, turnsOver, type Turns } from "../../model/inTurn.js";
import {
	allowed,
	detach,
	divide,
	equalize,
	fixSize,
	focus,
	go,
	type IntoTab,
	joinTab,
	laidAt,
	lockedAt,
	move,
	moveTab,
	type MoveTo,
	noPane,
	nothingLaidOut,
	type PanePlace,
	remove,
	renameTab,
	resize,
	rotate,
	selectTab,
	swap,
	type TabPlace,
	uncover,
	unitOf,
	withoutPages,
	zoom,
} from "../../model/layoutTree.js";
import {
	focusedOf,
	held,
	type NewPane,
	paneHolding,
	paneIds,
	type PaneNode,
	paneShown,
	type SwitchWord,
	tabOnScreen,
	tabWith,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import {
	DEFAULT_AREA,
	gridSizeOf,
	type LayoutArea,
	type LayoutDirection,
	layOut,
	type PaneResize,
	type PaneSize,
} from "../../model/layoutPlaces.js";
import type { Page, PageKind } from "../../model/page.js";
import type { PageFaces } from "../../model/tabNames.js";
import {
	broadcastIn,
	havingPage,
	laidOut,
	openPage,
	pageOf,
	pageOfPty,
	pagesEnded,
	pagesOfKind,
	stripIn,
	turnTo,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import {
	drawnElsewhere,
	paneDrawing,
	takeRendering,
} from "../../model/layoutRenderings.js";
import { throwFailures } from "../../model/failure.js";
import { NewPages } from "./newPages.js";
import { PageAgreement } from "./pageAgreement.js";
import { endingPages, endingWith, PageKinds } from "./pageKinds.js";
import { panesOf } from "./panesRead.js";
import {
	EndRefused,
	type PageEntry,
	type AnyPageKindPort,
	type Pane,
	type PaneLayout,
	type PaneWhat,
	type SplitOptions,
	type NewTabOptions,
} from "./ports.js";
import type { AppModel } from "../../model/appModel.js";

export interface TreeLayoutHost {
	/**
	 * Settled once the pages can be asked for: a machine's terminals are
	 * programs, and none is started before the login shell's environment is
	 * there.
	 */
	started(): Promise<unknown>;
	readonly pages: AppModel["pages"];
	/**
	 * One that is not open has a folder nobody has found yet, so its Agents'
	 * panes are all it has: no other kind is asked for its pages there, or for a
	 * new one.
	 */
	opened(workspaceId: WorkspaceId): boolean;
	/** `ended`: its layout went with it, why. */
	setPages(
		workspaceId: WorkspaceId,
		pages: WorkspacePages,
		ended?: string,
	): void;
	readonly faces: AppModel["faces"];
	setFaces(workspaceId: WorkspaceId, faces: PageFaces): void;
	/** One nobody here laid out, found running: who has used it is not known. */
	takenIn(workspaceId: WorkspaceId, page: Page): void;
	/** It could not be made again in its pane, which leaves (`anew`): why. */
	notAnew(failure: unknown): void;
	/** Something DevHub did by a rule, told to the person once (a sentence). */
	tell(message: string): void;
}

export class TreeLayout implements PaneLayout {
	private readonly areas = new Map<WorkspaceId, LayoutArea>();
	/** Per Workspace: a spawn and its write are one step. */
	private readonly queues: Turns<string> = new Map();
	private readonly host: TreeLayoutHost;
	readonly kinds: PageKinds;
	private readonly newPages: NewPages;
	private readonly agreement: PageAgreement;

	constructor(host: TreeLayoutHost, ports: readonly AnyPageKindPort[]) {
		this.host = host;
		this.kinds = new PageKinds(ports, host.pages);
		const parts = {
			host,
			kinds: this.kinds,
			area: (workspaceId: WorkspaceId) => this.area(workspaceId),
		};
		this.newPages = new NewPages({
			...parts,
			called: (workspaceId, page, label) => {
				this.agreement.called(workspaceId, page, label);
			},
		});
		this.agreement = new PageAgreement({
			...parts,
			beingMade: (pageId) => this.newPages.beingMade(pageId),
		});
	}

	/** As its page last measured it. */
	area(workspaceId: WorkspaceId): LayoutArea {
		return this.areas.get(workspaceId) ?? DEFAULT_AREA;
	}

	setArea(workspaceId: WorkspaceId, area: LayoutArea): void {
		if (area.cols > 0 && area.rows > 0) this.areas.set(workspaceId, area);
	}

	pages(workspaceId: WorkspaceId): WorkspacePages {
		return this.host.pages(workspaceId);
	}

	private layout(workspaceId: WorkspaceId): WorkspaceLayout | undefined {
		return this.host.pages(workspaceId).layout;
	}

	/**
	 * As its requests so far leave it: for one that reads the layout (`pages`) to
	 * decide where its page goes.
	 */
	settled(workspaceId: WorkspaceId): Promise<void> {
		return turnsOver(this.queues, workspaceId);
	}

	/** The next request waits for it. */
	busy(workspaceId: WorkspaceId): boolean {
		return this.queues.has(workspaceId);
	}

	private serial<T>(
		workspaceId: WorkspaceId,
		step: () => Promise<T>,
	): Promise<T> {
		return inTurn(this.queues, workspaceId, step);
	}

	/**
	 * `step`, which asks for the pages: its turn is taken once they can be asked
	 * for (`started`), so the panes that are there are gone to and laid out
	 * meanwhile.
	 */
	private async reading<T>(
		workspaceId: WorkspaceId,
		step: () => Promise<T>,
	): Promise<T> {
		await this.host.started();
		return this.serial(workspaceId, step);
	}

	private op(
		workspaceId: WorkspaceId,
		op: (layout: WorkspaceLayout) => WorkspaceLayout | undefined,
	): Promise<void> {
		return this.serial(workspaceId, async () => {
			this.change(workspaceId, op);
		});
	}

	private change(
		workspaceId: WorkspaceId,
		op: (layout: WorkspaceLayout) => WorkspaceLayout | undefined,
	): void {
		const pages = this.host.pages(workspaceId);
		if (pages.layout === undefined) nothingLaidOut();
		this.host.setPages(workspaceId, laidOut(pages, op(pages.layout)));
	}

	held(workspaceId: WorkspaceId): readonly PageId[] {
		return held(this.layout(workspaceId));
	}

	known(workspaceId: WorkspaceId): readonly Pane[] | undefined {
		return this.agreement.known(workspaceId);
	}

	/**
	 * Settled once the page of a pane laid out before it (`laidFirst`) has been
	 * made, or was not: what draws the pane waits for this before it reads the
	 * page. So does one a run before this one laid out, which the Workspace's
	 * first reading makes again if it is gone (`anew`). At once for any other
	 * page.
	 *
	 * True, once, for a page this made and nothing has drawn yet: whoever draws
	 * it need not ask its kind whether it is there (a listing of the terminals,
	 * for a terminal's view).
	 */
	async made(workspaceId: WorkspaceId, page: Page): Promise<boolean> {
		if (
			!this.agreement.hasRead(workspaceId) &&
			!this.newPages.beingMade(page.id) &&
			this.kinds.of(page.content.kind).again !== undefined
		)
			// A reading that fails is said by whoever draws the page: it asks
			// the same server next.
			await this.list(workspaceId).catch(() => undefined);
		return this.newPages.drawable(page.id);
	}

	async list(workspaceId: WorkspaceId): Promise<readonly Pane[] | undefined> {
		return this.reading(workspaceId, async () => {
			const reading = await this.agreement.agreed(workspaceId);
			const pages = this.host.pages(workspaceId);
			if (pages.layout === undefined) return undefined;
			return panesOf(pages, this.area(workspaceId), ({ id }) =>
				reading.get(id),
			);
		});
	}

	relabel(
		workspaceIds: readonly WorkspaceId[],
		ptyId: PtyId,
		label: string,
	): void {
		this.agreement.relabel(workspaceIds, ptyId, label);
	}

	/**
	 * The tmux server the Workspaces' terminals ran in died, which its runtime
	 * tells the person (`TmuxServer.serverDied`): every terminal they had is lost
	 * with it.
	 */
	serverLost(workspaceIds: readonly WorkspaceId[]): void {
		for (const workspaceId of workspaceIds) {
			void this.serial(workspaceId, async () => {
				const pages = this.host.pages(workspaceId);
				const lost = pagesOfKind(pages, "terminal");
				if (lost.length === 0) return;
				const left = pagesEnded(pages, new Set(lost.map(({ id }) => id)));
				this.host.setPages(
					workspaceId,
					left,
					left.layout === undefined
						? `ターミナルが動いていた tmux サーバーが予期せず終了しました。ペーン ${String(lost.length)} 個と、その中のプログラムも一緒に終わりました。`
						: undefined,
				);
			});
		}
	}

	/**
	 * Agreed with its pages, and the focused pane's id; undefined: it holds
	 * nothing, and nothing is started for it.
	 */
	async ensure(workspaceId: WorkspaceId): Promise<PaneId | undefined> {
		return this.reading(workspaceId, async () => {
			await this.agreement.agreed(workspaceId);
			return focusedOf(this.layout(workspaceId));
		});
	}

	async split(
		workspaceId: WorkspaceId,
		besideId: PaneId,
		direction: LayoutDirection,
		options: SplitOptions & {
			/**
			 * An open, not a split asked for: where the tab is locked and no pane can
			 * be made, it opens over the pane instead.
			 */
			readonly orOver?: boolean;
		},
	): Promise<PaneId> {
		if (options.orOver === true) {
			const now = this.layout(workspaceId);
			if (now !== undefined && lockedAt(now, besideId))
				return this.push(workspaceId, besideId, options.what);
		}
		return this.serial(workspaceId, async () => {
			const area = this.area(workspaceId);
			const place: PanePlace = {
				kind: "beside",
				paneId: besideId,
				direction,
				...(options.size === undefined ? {} : { size: options.size }),
				area,
				...(options.bound === true ? { bound: true } : {}),
				focus: options.focus,
			};
			// Where it goes, worked out with a stand-in first: the new page is made
			// at the size of its pane. (A refusal — a pane bound already — comes
			// here, before anything is made.)
			const probe: NewPane = { id: mintId(), pageId: mintId() };
			const cells = layOut(
				laidAt(this.layout(workspaceId), probe, place),
				area,
			).find((one) => one.id === probe.id)!;
			return this.newPages.placed(
				workspaceId,
				options.what,
				gridSizeOf(cells),
				place,
				options.laid,
				options.fresh && { from: besideId, what: options.fresh },
			);
		});
	}

	/** Made at the pane's size. */
	async push(
		workspaceId: WorkspaceId,
		ontoId: PaneId,
		what: PaneWhat,
	): Promise<PaneId> {
		return this.serial(workspaceId, async () => {
			const layout = this.layout(workspaceId);
			if (layout === undefined) nothingLaidOut();
			if (paneShown(layout, ontoId) === undefined) noPane(ontoId);
			const cells = layOut(layout, this.area(workspaceId)).find(
				(one) => one.id === ontoId,
			);
			return this.newPages.placed(
				workspaceId,
				what,
				cells === undefined ? this.area(workspaceId) : gridSizeOf(cells),
				{ kind: "over", paneId: ontoId },
			);
		});
	}

	async turnTo(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		pageId: PageId,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const pages = this.host.pages(workspaceId);
			if (paneShown(pages.layout, paneId) === undefined) noPane(paneId);
			const entry = await this.kinds.mustHave(
				workspaceId,
				pageOf(pages, pageId),
			);
			this.turn(workspaceId, paneId, entry);
		});
	}

	/** The one way a pane with a strip is given another page of it. */
	private turn(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		{ page, label }: PageEntry,
		focused = false,
	): void {
		const turned = turnTo(
			havingPage(this.host.pages(workspaceId), page),
			paneId,
			page.id,
		);
		this.agreement.called(workspaceId, page, label);
		this.host.setPages(
			workspaceId,
			focused ? { ...turned, layout: focus(turned.layout!, paneId) } : turned,
		);
	}

	async detach(workspaceId: WorkspaceId, paneId: PaneId): Promise<void> {
		await this.op(workspaceId, (layout) =>
			detach(layout, paneId, this.area(workspaceId)),
		);
	}

	/**
	 * In a pane or not yet: read as the kind has it now, without the Workspace's
	 * turn, so that a request under way there is not waited for.
	 */
	async has(
		workspaceId: WorkspaceId,
		kind: PageKind,
		is: (page: PageEntry) => boolean,
	): Promise<boolean> {
		await this.host.started();
		if (!this.host.opened(workspaceId)) return false;
		return (await this.kinds.pages(workspaceId, kind)).some(is);
	}

	async holder(
		workspaceId: WorkspaceId,
		kind: PageKind,
		is: (page: PageEntry) => boolean,
	): Promise<PaneId | undefined> {
		return this.reading(workspaceId, async () => {
			const reading = await this.agreement.agreed(workspaceId);
			const found = [...reading.values()].find(
				(one) => one.page.content.kind === kind && is(one),
			);
			return found && paneHolding(this.layout(workspaceId), found.page.id)?.id;
		});
	}

	async newTab(
		workspaceId: WorkspaceId,
		options: NewTabOptions,
	): Promise<PaneId> {
		return this.reading(workspaceId, async () => {
			// This run's first reading comes before what it makes: what a
			// previous run left and is gone is said then, and a page made now
			// that ends before any other reading is never taken for one that
			// was not there when DevHub started (an empty Workspace's first
			// terminal is made here, with no reading before it).
			if (!this.agreement.hasRead(workspaceId))
				await this.agreement.agreed(workspaceId);
			// What the new tab is like: the pane the keyboard is in.
			const before = this.layout(workspaceId);
			const from = focusedOf(before);
			return this.newPages.placed(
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
		});
	}

	async selectTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void> {
		await this.op(workspaceId, (layout) => selectTab(layout, tabId));
	}

	async moveTab(workspaceId: WorkspaceId, to: TabPlace): Promise<void> {
		await this.op(workspaceId, (layout) => moveTab(layout, to));
	}

	async broadcast(
		workspaceId: WorkspaceId,
		tabId: TabId,
		to: SwitchWord,
	): Promise<boolean> {
		return this.serial(workspaceId, async () => {
			const pages = this.host.pages(workspaceId);
			const tab = pages.layout?.tabs.find((one) => one.id === tabId);
			if (tab === undefined) nothingLaidOut();
			const next = broadcastIn(pages, tab, to);
			this.host.setPages(workspaceId, next);
			return (
				next.layout?.tabs.find((one) => one.id === tabId)?.broadcast === true
			);
		});
	}

	async renameTab(workspaceId: WorkspaceId, name: string): Promise<void> {
		await this.op(workspaceId, (layout) => renameTab(layout, name));
	}

	async focus(workspaceId: WorkspaceId, paneId: PaneId): Promise<void> {
		await this.op(workspaceId, (layout) =>
			drawnAt(focus(layout, paneId), paneId),
		);
	}

	/**
	 * Show a page that lives in the Workspace, where `docs/panes.md`, "Opening a
	 * page", has it go. Its pane's id. Without `focus` (an Agent asking the person
	 * in its browser) the keys stay where they are.
	 */
	async show(
		workspaceId: WorkspaceId,
		wanted: Page,
		options: {
			readonly focus: boolean;
			/** Its tab's strips, and right of it. */
			readonly besideId?: PaneId;
			/** Where it is shown nowhere yet. */
			readonly ownTab?: true;
		} = { focus: true },
	): Promise<PaneId> {
		return this.serial(workspaceId, async () => {
			const entry = await this.kinds.mustHave(workspaceId, wanted);
			const { page, label } = entry;
			const pages = this.host.pages(workspaceId);
			const { layout } = pages;
			const there = layout && paneDrawing(layout, page.id);
			if (layout !== undefined && there !== undefined) {
				if (options.focus)
					this.change(workspaceId, (now) => focus(now, there.id));
				return there.id;
			}
			const besideTab =
				options.besideId === undefined
					? undefined
					: tabWith(layout, options.besideId);
			const tab = besideTab ?? tabOnScreen(layout);
			const strip = tab && stripIn(pages, tab, page.content.kind);
			if (strip !== undefined) {
				this.turn(workspaceId, strip.id, entry, options.focus);
				return strip.id;
			}
			const from = besideTab === undefined ? tab?.focusedId : options.besideId;
			// (A locked tab takes no pane: `laidAt` makes it in an ordinary one.)
			const { now, paneId } = openPage(
				pages,
				page,
				from === undefined || options.ownTab === true
					? { kind: "tab", focus: options.focus }
					: {
							kind: "beside",
							paneId: from,
							direction: "right",
							area: this.area(workspaceId),
							focus: options.focus,
						},
			);
			this.agreement.called(workspaceId, page, label);
			this.host.setPages(workspaceId, now);
			return paneId;
		});
	}

	/**
	 * Undo a `show`: the pages, `shown` as that left them, are again what they
	 * were before. Once anything else has moved, that stays as it is: the pane
	 * the `show` made goes, and the keys, if they are still where it put them, go
	 * back to the pane they were in.
	 */
	async putBack(
		workspaceId: WorkspaceId,
		shown: WorkspacePages,
		was: WorkspacePages,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const pages = this.host.pages(workspaceId);
			const now = pages.layout;
			if (now === shown.layout) {
				// A page it showed may have ended since.
				const gone = new Set(
					held(was.layout).filter((id) => pages.pages[id] === undefined),
				);
				this.host.setPages(
					workspaceId,
					laidOut(pages, was.layout && withoutPages(was.layout, gone)),
				);
				return;
			}
			if (now === undefined) return;
			const before = new Set(paneIds(was.layout));
			const made = paneIds(shown.layout).find((id) => !before.has(id));
			const left = made === undefined ? now : remove(now, made);
			const had = focusedOf(was.layout);
			this.host.setPages(
				workspaceId,
				laidOut(
					pages,
					left !== undefined &&
						had !== undefined &&
						paneShown(left, had) !== undefined &&
						focusedOf(now) === focusedOf(shown.layout)
						? focus(left, had)
						: left,
				),
			);
		});
	}

	async go(
		workspaceId: WorkspaceId,
		direction: LayoutDirection,
	): Promise<void> {
		await this.op(workspaceId, (layout) =>
			go(layout, direction, this.area(workspaceId)),
		);
	}

	async move(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		to: MoveTo,
	): Promise<void> {
		await this.op(workspaceId, (layout) => move(layout, paneId, to));
	}

	async joinTab(
		workspaceId: WorkspaceId,
		tabId: TabId,
		to: IntoTab,
	): Promise<void> {
		await this.op(workspaceId, (layout) => joinTab(layout, tabId, to));
	}

	async swap(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		otherId: PaneId,
	): Promise<void> {
		await this.op(workspaceId, (layout) => swap(layout, paneId, otherId));
	}

	async rotate(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		reverse: boolean,
	): Promise<void> {
		await this.op(workspaceId, (layout) => rotate(layout, paneId, reverse));
	}

	async resize(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		size: PaneResize,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const area = this.area(workspaceId);
			const cells = (one: PaneSize, whole: number): number =>
				one.kind === "percent"
					? Math.round((one.percent / 100) * whole)
					: one.cells;
			this.change(workspaceId, (layout) =>
				resize(
					layout,
					paneId,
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

	/** A border the page's pointer dragged. */
	async divide(
		workspaceId: WorkspaceId,
		splitId: SplitId,
		sizes: readonly number[],
	): Promise<void> {
		await this.op(workspaceId, (layout) => divide(layout, splitId, sizes));
	}

	async fix(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		to: SwitchWord,
	): Promise<boolean> {
		return this.serial(workspaceId, async () => {
			let fixed = false;
			this.change(workspaceId, (layout) => {
				const next = fixSize(layout, paneId, to, this.area(workspaceId));
				fixed = paneShown(next, paneId)?.fixed !== undefined;
				return next;
			});
			return fixed;
		});
	}

	/** Its page measured its area, and is on screen. */
	async shown(workspaceId: WorkspaceId, area: LayoutArea): Promise<void> {
		this.setArea(workspaceId, area);
		await this.ensure(workspaceId);
	}

	async equalize(workspaceId: WorkspaceId): Promise<void> {
		await this.op(workspaceId, equalize);
	}

	async zoom(workspaceId: WorkspaceId, paneId: PaneId): Promise<void> {
		await this.op(workspaceId, (layout) => zoom(layout, paneId));
	}

	async close(
		workspaceId: WorkspaceId,
		ids: readonly PaneId[],
		force: boolean,
		top = false,
		alone = false,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const pages = this.host.pages(workspaceId);
			const { layout } = pages;
			// A pane that leaves takes its bound partner with it, whole (the
			// set rule: all or none); one only uncovered (`top`, something
			// under it) stays, and so does its partner.
			const closing = new Map<PaneId, { pane: PaneNode; whole: boolean }>();
			for (const id of ids) {
				const pane = paneShown(layout, id);
				if (layout === undefined || pane === undefined) noPane(id);
				const whole = !top || pane.coveredIds.length === 0;
				if (!whole) {
					if (!closing.has(id)) closing.set(id, { pane, whole });
					continue;
				}
				for (const member of alone ? [id] : unitOf(layout, id))
					closing.set(member, {
						pane: paneShown(layout, member)!,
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
			// What may refuse is a page as it is now (the program in front of
			// a terminal's shell), which only its kind can say: the kinds that
			// have a page ending here are read, and no other. A close that
			// ends no terminal does not wait for the terminals to be listed.
			const kinds = new Set(
				[...closing.values()]
					.flatMap(({ pane, whole }) => endingPages(pages, pane, whole))
					.map(({ content }) => content.kind),
			);
			const reading = new Map<PageId, PageEntry>();
			for (const kind of kinds)
				for (const entry of await this.kinds.pages(workspaceId, kind))
					reading.set(entry.page.id, entry);
			const ending = [...closing.values()].flatMap(({ pane, whole }) =>
				endingWith(pages, pane, reading, whole),
			);
			const refused = force ? [] : this.kinds.refusals(workspaceId, ending);
			if (refused.length > 0)
				throw new EndRefused(
					refused.map(({ paneId, entry, reason }) => ({
						paneId,
						label: entry.label,
						reason,
					})),
				);
			// The layout first, now that nothing refuses: the panes leave in the
			// next frame, and their pages end behind them. One that then does
			// not end is a page with no pane, which the next reading takes in
			// as a tab (`agreed`), and the failure is said once the others ended.
			// The layout as it is now: a pane that left while its kind was read
			// has left.
			const now = this.host.pages(workspaceId);
			let next = now.layout;
			for (const { pane, whole } of closing.values()) {
				if (next === undefined) break;
				if (paneShown(next, pane.id) === undefined) continue;
				next = whole ? remove(next, pane.id) : uncover(next, pane.id);
			}
			this.host.setPages(workspaceId, laidOut(now, next));
			const failures: unknown[] = [];
			for (const { entry } of ending) {
				this.newPages.ended(entry.page.id);
				try {
					await this.kinds.end(workspaceId, entry.page, force);
				} catch (failure: unknown) {
					failures.push(failure);
				}
			}
			throwFailures(failures);
		});
	}

	/**
	 * A terminal's program ended by itself: the Workspace that shows it agrees
	 * with its kinds' pages again, so its panes leave at once, and one that stays
	 * after its program (`--keep`, or one that ended at once) is read as ended
	 * until it is closed.
	 */
	exited(
		workspaceIds: readonly WorkspaceId[],
		ptyId: PtyId,
		failed: (failure: unknown) => void,
	): void {
		for (const workspaceId of workspaceIds) {
			if (pageOfPty(this.host.pages(workspaceId), ptyId) === undefined)
				continue;
			void this.list(workspaceId).catch((failure: unknown) => {
				// Closed meanwhile (its terminals end with it): its panes went
				// with its layout, and nothing is left to agree.
				if (this.layout(workspaceId) !== undefined) failed(failure);
			});
		}
	}
}

/** A dimmed one takes the drawing. */
function drawnAt(layout: WorkspaceLayout, paneId: PaneId): WorkspaceLayout {
	return drawnElsewhere(layout).has(paneId)
		? takeRendering(layout, paneId)
		: layout;
}
