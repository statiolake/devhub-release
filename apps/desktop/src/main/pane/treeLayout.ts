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
 * reports is taken out at once (`exited`).
 *
 * What each pane is called is published here too, for every pane whether
 * drawn or not: its page's label, from every reading, and anew as it
 * changes (`relabel`). A page never learns it from a view.
 *
 * Closing panes is one rule for every close: a kind may refuse to end a
 * page owned by its pane, with a reason (`PageKindPort.refusal`); then
 * nothing closes and every refusal is said (`EndRefused`), unless forced.
 *
 * Terminals whose programs were not seen to end are lost, and said so,
 * never replaced: when the machine's tmux server dies (`serverLost`), and
 * when the first reading of this run finds them gone (they went while
 * DevHub was not running). A Workspace whose whole layout was lost has none
 * and a sentence saying why (`Workspace.terminalEnded`), and nothing is
 * started in its pane until the person starts a terminal (`newTab`).
 */

import {
	DEFAULT_AREA,
	OWNED,
	allowed,
	landing,
	lockedAt,
	unitOf,
	covered,
	detach,
	divide,
	equalize,
	focus,
	go,
	holderOf,
	leaves,
	joinTab,
	move,
	moveTab,
	type MoveTo,
	layOut,
	putInNewTab,
	pop,
	push,
	remove,
	receivesBroadcast,
	renameTab,
	setBroadcast,
	renderings,
	resize,
	sidePane,
	splitPlace,
	retarget,
	paneIdsOf,
	rotate,
	selectTab,
	single,
	split,
	pageOf,
	swap,
	takeRendering,
	uncover,
	zoom,
	type LayoutArea,
	type LayoutTab,
	type PageKind,
	type PageRef,
	type PaneNode,
	type WorkspaceLayout,
} from "../../model/layoutTree.js";
import { mintPageId, type Direction } from "../../model/paneCommands.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
import {
	EndRefused,
	type PaneContext,
	type Variant,
	type EndRefusal,
	type FreshWhat,
	type Pane,
	type PaneLayout,
	type PaneSize,
	type PaneWhat,
	type PageKindPort,
	type PageEntry,
} from "./ports.js";

/** What the tree layout needs of the app. */
export interface TreeLayoutHost {
	/** The Workspace's layout in the app model; undefined: it has none. */
	layout(workspaceId: string): WorkspaceLayout | undefined;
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
	/** What the Workspace's panes are called, by id, written to the app model. */
	setLabels(workspaceId: string, labels: ReadonlyMap<string, string>): void;
	/** Something that should not happen, said where the person looks. */
	anomaly(message: string): void;
	/** Something DevHub did by a rule, told to the person once (a sentence). */
	tell(message: string): void;
}

/** A Workspace's pages, by kind, as one reading found them. */
type Reading = ReadonlyMap<PageKind, ReadonlyMap<string, PageEntry>>;

const key = (of: PageKind, page: string) => `${of}\u0000${page}`;

export class TreeLayout implements PaneLayout {
	private readonly areas = new Map<string, LayoutArea>();
	/** One change at a time per Workspace: a spawn and its write are one step. */
	private readonly queues = new Map<string, Promise<unknown>>();
	/** The Workspaces read once in this run: a pane gone at the first is lost. */
	private readonly read = new Set<string>();
	/**
	 * The Workspaces that start with a terminal and have not got it yet,
	 * the one fact a first terminal is started from (`begin`). `folder`: it
	 * was opened as a folder (`opened`), the terminal comes even beside a
	 * page that got there first. `empty`: it was seen holding nothing
	 * (`shown`, of one in `whenSeen`), the terminal comes if a reading
	 * still finds nothing.
	 */
	private readonly wanting = new Map<string, "folder" | "empty">();
	/**
	 * The Workspaces that get a terminal when they are next seen with
	 * nothing laid out: made or restored holding nothing (`empty`), or the
	 * person closed their last pane.
	 */
	private readonly whenSeen = new Set<string>();
	private readonly host: TreeLayoutHost;
	/** Each Workspace's panes' labels, as last published. */
	private readonly labels = new Map<string, ReadonlyMap<string, string>>();
	/** Each Workspace's pages as its last reading found them (`known`). */
	private readonly readings = new Map<string, Reading>();
	/**
	 * The pages being made for a pane laid out already (`placed`), by kind
	 * and page, each settled when its making is over, whichever way.
	 */
	private readonly making = new Map<string, Promise<void>>();
	/** Pages made here that nothing has drawn yet (`made`), by kind and page. */
	private readonly madeHere = new Set<string>();
	private readonly ports: ReadonlyMap<PageKind, PageKindPort>;

	constructor(host: TreeLayoutHost, ports: readonly PageKindPort[]) {
		this.host = {
			...host,
			// Every write of a tree passes here: one left with nothing, and
			// nothing lost, gets a terminal when it is seen again.
			setLayout: (workspaceId, layout, ended) => {
				if (layout === undefined && ended === undefined)
					this.whenSeen.add(workspaceId);
				else this.whenSeen.delete(workspaceId);
				host.setLayout(workspaceId, layout, ended);
			},
		};
		this.ports = new Map(ports.map((port) => [port.of, port]));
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

	/** Every kind's variants, in the kinds' order: the picker's new rows. */
	variants(workspaceId: string): readonly Variant[] {
		return [...this.ports.values()]
			.filter((port) => port.make !== undefined)
			.flatMap(
				(port): readonly Variant[] =>
					port.variants?.(workspaceId) ?? [
						{ of: port.of, what: { kind: "new", of: port.of } },
					],
			);
	}

	/** Every kind's things from before, in the kinds' order. */
	async resumable(workspaceId: string): Promise<readonly Variant[]> {
		const each = await Promise.all(
			[...this.ports.values()].map(
				(port) => port.resumable?.(workspaceId) ?? Promise.resolve([]),
			),
		);
		return each.flat();
	}

	makeable(): readonly PageKind[] {
		return [...this.ports.values()]
			.filter((port) => port.make !== undefined)
			.map((port) => port.of);
	}

	async showable(workspaceId: string): Promise<
		readonly {
			readonly of: PageKind;
			readonly page: string;
			readonly label: string;
		}[]
	> {
		const out: { of: PageKind; page: string; label: string }[] = [];
		for (const port of this.ports.values()) {
			if (OWNED[port.of]) continue;
			for (const one of await port.pages(workspaceId))
				out.push({ of: port.of, page: one.id, label: one.label });
		}
		return out;
	}

	context(workspaceId: string, pane: Pane): PaneContext {
		return this.port(pane.of).context?.(workspaceId, pageOfPane(pane)) ?? {};
	}

	same(workspaceId: string, pane: Pane, tab: boolean): PaneWhat {
		const port = this.port(pane.of);
		if (port.same !== undefined)
			return port.same(workspaceId, pageOfPane(pane), tab);
		if (OWNED[pane.of])
			throw new Error(
				`a ${pane.of} does not say what another like it is ('--same').`,
			);
		return { kind: "existing", of: pane.of, page: pane.page };
	}

	private port(of: PageKind): PageKindPort {
		const port = this.ports.get(of);
		if (port === undefined)
			throw new Error(`a ${of} is not a kind this DevHub can pane.`);
		return port;
	}

	/**
	 * The Workspace was opened as a folder and holds nothing yet: it
	 * starts with its terminal. Recorded as the open is accepted, so what
	 * it starts with is the request's, not whichever came first after it:
	 * its page being measured (`shown`), or a page opened in it (a file
	 * right after the folder). A Workspace nobody opened this way starts
	 * with the page that is shown or taken in first, and no shell.
	 */
	opened(workspaceId: string): void {
		this.wanting.set(workspaceId, "folder");
	}

	/**
	 * The Workspace came into being, or was restored, holding nothing and
	 * not opened as a folder (for an Agent, unseen, Scratch's new day): it
	 * gets a terminal if it still holds nothing when its page is seen.
	 */
	empty(workspaceId: string): void {
		this.whenSeen.add(workspaceId);
	}

	/**
	 * The Workspace's tree as its requests so far leave it: asked by one
	 * that reads the tree (`current`) to decide where its page goes, so
	 * it decides on the terminal an opened folder starts with, not on the
	 * moment before it.
	 */
	async settled(workspaceId: string): Promise<void> {
		await this.serial(workspaceId, () => Promise.resolve());
	}

	/**
	 * The terminal an opened folder starts with (`opened`), before
	 * anything else of the Workspace's turn: alone, or left of a page a
	 * reading found there already, as that page would be right of it had
	 * it come a moment later.
	 */
	private async begin(workspaceId: string): Promise<void> {
		const why = this.wanting.get(workspaceId);
		if (why === undefined) return;
		this.wanting.delete(workspaceId);
		try {
			await this.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (
				this.host.ended(workspaceId) !== undefined ||
				(layout !== undefined &&
					(why === "empty" ||
						leaves(layout).some((one) => one.of === "terminal")))
			)
				return;
			await this.placed(
				workspaceId,
				{ kind: "new", of: "terminal" },
				this.area(workspaceId),
				(page) => {
					const now = this.host.layout(workspaceId);
					this.host.setLayout(
						workspaceId,
						now === undefined
							? single(page)
							: split(now, now.tabs[now.active]!.focused, "left", page, {
									focus: false,
								}),
					);
				},
			);
		} catch (failure: unknown) {
			this.host.anomaly(
				`The terminal the Workspace starts with could not be started: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
	}

	private serial<T>(workspaceId: string, step: () => Promise<T>): Promise<T> {
		const before = this.queues.get(workspaceId) ?? Promise.resolve();
		const turn = async () => {
			await this.begin(workspaceId);
			return step();
		};
		const next = before.then(turn, turn);
		this.queues.set(
			workspaceId,
			next.catch(() => undefined),
		);
		return next;
	}

	private change(
		workspaceId: string,
		op: (layout: WorkspaceLayout) => WorkspaceLayout | undefined,
	): void {
		const layout = this.host.layout(workspaceId);
		if (layout === undefined)
			throw new Error(
				"the Workspace has nothing laid out: 'pane tab new' starts a terminal",
			);
		this.host.setLayout(workspaceId, op(layout));
	}

	known(workspaceId: string): readonly Pane[] | undefined {
		const reading = this.readings.get(workspaceId);
		const layout = this.host.layout(workspaceId);
		if (reading === undefined || layout === undefined) return undefined;
		const labels = this.labels.get(workspaceId);
		// A pane the reading did not find (made since) is a pane all the same.
		return panesOf(layout, this.area(workspaceId), reading, (node) => ({
			id: pageOf(node),
			label: labels?.get(node.id) ?? node.of,
		}));
	}

	/**
	 * Settled once the page of a pane laid out before it (`paneIsPage`)
	 * has been made, or was not: what draws the pane waits for this before
	 * it reads the page. At once for any page not being made.
	 *
	 * True, once, for a page this made and nothing has drawn yet: it is
	 * there, this Workspace's, and whoever draws it need not ask its kind
	 * whether it is (a listing of the terminals, for a terminal's view).
	 */
	async made(of: PageKind, page: string): Promise<boolean> {
		await this.making.get(key(of, page));
		return this.madeHere.delete(key(of, page));
	}

	async list(workspaceId: string): Promise<readonly Pane[] | undefined> {
		return this.serial(workspaceId, async () => {
			const reading = await this.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) return undefined;
			return panesOf(layout, this.area(workspaceId), reading);
		});
	}

	/**
	 * The tree and every kind's pages made to agree, and read: panes
	 * whose page is gone leave; pages owned by their pane that the
	 * tree does not hold come in as tabs.
	 */
	private async agreed(workspaceId: string): Promise<Reading> {
		const reading = new Map<PageKind, ReadonlyMap<string, PageEntry>>();
		for (const port of this.ports.values())
			reading.set(
				port.of,
				new Map((await port.pages(workspaceId)).map((one) => [one.id, one])),
			);
		let layout = this.host.layout(workspaceId);
		const before = layout;
		const gone: string[] = [];
		// A kind this DevHub cannot read keeps its panes as they are.
		// One whose page is being made (`placed`) is there, as it will be.
		const there = (one: PageRef) =>
			reading.get(one.of)?.has(pageOf(one)) !== false ||
			this.making.has(key(one.of, pageOf(one)));
		// What ended under a pane leaves it first, so a pane whose top is
		// gone shows what is still there under it, else leaves.
		for (const { ref } of layout === undefined ? [] : covered(layout))
			if (layout !== undefined && !there(ref)) layout = uncover(layout, ref.id);
		// A locked tab keeps its panes whatever became of their pages (the
		// page says so in its pane).
		// A pane that leaves because its page ended takes its bound partner
		// with it (the set rule), unless the partner's kind refuses.
		const partners: string[] = [];
		for (const one of layout === undefined ? [] : leaves(layout)) {
			if (layout === undefined) break;
			if (there(one) || lockedAt(layout, one.id)) continue;
			// A view whose page ended (a browser view, its web tab closed)
			// shows another of its kind's: one no pane shows, else the last.
			const others = [...(reading.get(one.of)?.keys() ?? [])];
			if (this.ports.get(one.of)?.views === true && others.length > 0) {
				const shown = new Set(
					leaves(layout)
						.filter((other) => other.of === one.of)
						.map(pageOf),
				);
				layout = retarget(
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
			if (one.under === undefined) gone.push(one.id);
		}
		for (const id of partners) {
			const pane =
				layout === undefined
					? undefined
					: leaves(layout).find((one) => one.id === id);
			if (layout === undefined || pane === undefined) continue;
			const ending = [pane, ...(pane.under ?? [])].flatMap((one: PageRef) => {
				const page = OWNED[one.of]
					? reading.get(one.of)?.get(pageOf(one))
					: undefined;
				return page === undefined ? [] : [{ one, page }];
			});
			const refused = ending.find(
				({ one, page }) =>
					this.port(one.of).refusal(
						workspaceId,
						page,
						ending
							.filter((other) => other.one.of === one.of)
							.map((other) => other.page.id),
					) !== undefined,
			);
			if (refused !== undefined) {
				// It stays, an ordinary pane now (`pop` left it unbound).
				this.host.tell(
					`結ばれていたペーンが閉じましたが、「${refused.page.label}」は閉じると失われるものがあるため残しました。`,
				);
				continue;
			}
			for (const { one, page } of ending) {
				await this.port(one.of).end(workspaceId, page.id);
				const pages = new Map(reading.get(one.of));
				pages.delete(page.id);
				reading.set(one.of, pages);
			}
			layout = remove(layout, id);
		}
		const first = !this.read.has(workspaceId);
		this.read.add(workspaceId);
		const held = new Set(
			layout === undefined
				? []
				: [...leaves(layout), ...covered(layout).map((one) => one.ref)].map(
						(one) => key(one.of, pageOf(one)),
					),
		);
		for (const [of, pages] of reading) {
			if (!OWNED[of]) continue;
			layout = takeIn(
				layout,
				of,
				[...pages.values()].filter((one) => !held.has(key(of, one.id))),
			);
		}
		if (first && gone.length > 0) {
			const why = `${String(gone.length)} of its panes (${gone.join(", ")}) were not there when DevHub started: what they showed ended while DevHub was not running (a terminal's program, most likely with the tmux server it ran in).`;
			if (layout === undefined)
				this.host.setLayout(workspaceId, undefined, why);
			else {
				this.host.setLayout(workspaceId, layout);
				this.host.anomaly(why);
			}
		} else if (layout !== before) this.host.setLayout(workspaceId, layout);
		this.label(
			workspaceId,
			new Map(
				(layout === undefined ? [] : leaves(layout)).flatMap((one) => {
					const page = reading.get(one.of)?.get(pageOf(one));
					return page === undefined ? [] : [[one.id, page.label] as const];
				}),
			),
		);
		this.readings.set(workspaceId, reading);
		return reading;
	}

	/** Publish the Workspace's labels, when they changed. */
	private label(
		workspaceId: string,
		labels: ReadonlyMap<string, string>,
	): void {
		const before = this.labels.get(workspaceId);
		if (
			before !== undefined &&
			before.size === labels.size &&
			[...labels].every(([id, label]) => before.get(id) === label)
		)
			return;
		this.labels.set(workspaceId, labels);
		this.host.setLabels(workspaceId, labels);
	}

	/**
	 * A page's label changed (a terminal's program, title or folder, as
	 * its stream said): every pane showing it is called anew.
	 */
	relabel(
		workspaceIds: readonly string[],
		of: PageKind,
		page: string,
		label: string,
	): void {
		for (const workspaceId of workspaceIds) {
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) continue;
			const panes = leaves(layout).filter(
				(one) => one.of === of && pageOf(one) === page,
			);
			if (panes.length === 0) continue;
			const next = new Map(this.labels.get(workspaceId));
			for (const one of panes) next.set(one.id, label);
			this.label(workspaceId, next);
		}
	}

	/**
	 * The tmux server the Workspaces' terminals ran in died (`reason`, as
	 * the machine's PTY stream ended): every terminal they had is lost with
	 * it. Their panes go, the whole tree with the sentence why when
	 * nothing else is left; nothing is started in their panes.
	 */
	serverLost(workspaceIds: readonly string[], reason: string): void {
		for (const workspaceId of workspaceIds) {
			void this.serial(workspaceId, async () => {
				let layout = this.host.layout(workspaceId);
				if (layout === undefined) return;
				const lost = leaves(layout).filter((one) => one.of === "terminal");
				if (lost.length === 0) return;
				for (const one of lost) layout = layout && remove(layout, one.id);
				const why = `The tmux server its terminal ran in ended unexpectedly (${reason}): its ${String(lost.length)} pane(s) and the programs in them ended with it.`;
				this.label(
					workspaceId,
					new Map(
						[...(this.labels.get(workspaceId) ?? [])].filter(
							([id]) => !lost.some((one) => one.id === id),
						),
					),
				);
				if (layout === undefined)
					this.host.setLayout(workspaceId, undefined, why);
				else {
					this.host.setLayout(workspaceId, layout);
					this.host.anomaly(why);
				}
			});
		}
	}

	/**
	 * The Workspace's page is seen (`shown`): its first pane's id once the
	 * terminal it starts with, if it starts with one, is laid out (`begin`,
	 * from the recorded facts `wanting` and `whenSeen`: nothing is inferred
	 * here from an empty tree); undefined when it holds nothing.
	 */
	async ensure(workspaceId: string): Promise<string | undefined> {
		if (
			this.whenSeen.delete(workspaceId) &&
			!this.wanting.has(workspaceId) &&
			this.host.layout(workspaceId) === undefined
		)
			this.wanting.set(workspaceId, "empty");
		return this.serial(workspaceId, async () => {
			await this.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			return layout?.tabs[layout.active]!.focused;
		});
	}

	/**
	 * The page a new pane is, and the pane laid out (`place`): one of the
	 * Workspace's pages shown again, or a new page its kind makes at
	 * `size`. A kind whose page is its pane (`paneIsPage`) is laid out
	 * first and made after: what the person sees does not wait for the
	 * backend's round trips, and the pane leaves again if the making
	 * fails. Any other is laid out once its page is known. With `fresh`,
	 * what is made is said again from its pane of origin (`from`) as read
	 * just before: that pane's kind's pages, one reading.
	 */
	private async placed(
		workspaceId: string,
		what: PaneWhat,
		size: { readonly cols: number; readonly rows: number },
		place: (page: PageRef) => void,
		fresh?: { readonly from: string | undefined; readonly what: FreshWhat },
	): Promise<PageRef> {
		const id = mintPageId();
		const port = this.port(what.of);
		if (what.kind === "existing") {
			if (OWNED[what.of])
				throw new Error(
					`a ${what.of} is owned by its pane and never shown twice: 'pane focus' or 'pane move' its pane.`,
				);
			const known = (await port.pages(workspaceId)).some(
				(one) => one.id === what.page,
			);
			if (!known)
				throw new Error(
					`there is no ${what.of} ${what.page} in this Workspace.`,
				);
			const shown = { id, of: what.of, page: what.page };
			place(shown);
			return shown;
		}
		const make = port.make;
		if (make === undefined)
			throw new Error(
				`a ${what.of} is not made on demand: choose one the Workspace has ('pane split --choose').`,
			);
		const made = async (): Promise<string> => {
			let now: PaneWhat = what;
			if (fresh !== undefined) {
				// The pane of origin's kind and no other: the one read the new
				// page's folder waits for.
				const layout = this.host.layout(workspaceId);
				const origin =
					layout === undefined
						? undefined
						: leaves(layout).find((one) => one.id === fresh.from);
				const reading: Reading = new Map(
					origin === undefined
						? []
						: [
								[
									origin.of,
									new Map(
										(await this.port(origin.of).pages(workspaceId)).map(
											(one) => [one.id, one] as const,
										),
									),
								],
							],
				);
				now = fresh.what(
					layout === undefined
						? []
						: panesOf(layout, this.area(workspaceId), reading),
				);
				if (now.kind !== "new" || now.of !== what.of)
					throw new Error(
						`the new pane was laid out for a new ${what.of}, and is not one any more.`,
					);
			}
			return make(workspaceId, {
				pane: id,
				size,
				...(now.terminal === undefined ? {} : { terminal: now.terminal }),
				...(now.agent === undefined ? {} : { agent: now.agent }),
				...(now.editor === undefined ? {} : { editor: now.editor }),
			});
		};
		if (port.paneIsPage !== true) {
			const page = await made();
			const ref = page === id ? { id, of: what.of } : { id, of: what.of, page };
			place(ref);
			return ref;
		}
		const ref: PageRef = { id, of: what.of };
		// Before the pane is laid out: what draws it asks `made` at once.
		let settle = (): void => undefined;
		this.making.set(
			key(what.of, id),
			new Promise<void>((resolve) => {
				settle = resolve;
			}),
		);
		let there = false;
		try {
			place(ref);
			await made();
			there = true;
		} catch (failure: unknown) {
			// Laid out for a page that was never made: it leaves again (a
			// tab that takes no closing keeps it until the next reading).
			try {
				const layout = this.host.layout(workspaceId);
				const without = layout && pop(layout, id);
				if (without !== layout) this.host.setLayout(workspaceId, without);
			} catch {
				// The failure of the making is the one to say.
			}
			throw failure;
		} finally {
			this.making.delete(key(what.of, id));
			if (there) this.madeHere.add(key(what.of, id));
			settle();
		}
		return ref;
	}

	async split(
		workspaceId: string,
		of: string,
		direction: Direction,
		options: {
			readonly size?: PaneSize;
			readonly focus: boolean;
			readonly what: PaneWhat;
			readonly fresh?: FreshWhat;
			/** The new pane and `of` are bound: one unit (`unitOf`). */
			readonly bound?: boolean;
			/**
			 * At that edge of `of`'s tab, along the whole of it, not beside
			 * `of` alone: `size` is then of the tab.
			 */
			readonly edge?: boolean;
			/**
			 * An open, not a split asked for: where the tab is locked and no
			 * pane can be made, it opens over `of` instead.
			 */
			readonly orOver?: boolean;
			/**
			 * An open DevHub makes itself, not a split the person asked
			 * for: where no pane has room it is made as asked, never
			 * refused (`splitPlace`).
			 */
			readonly open?: boolean;
		},
	): Promise<string> {
		const now = this.host.layout(workspaceId);
		if (now !== undefined && lockedAt(now, of)) {
			if (options.orOver === true)
				return this.push(workspaceId, of, options.what);
			// A locked tab takes no pane: it is made in the nearest ordinary
			// tab, or a tab of its own (`landing`).
			if (options.bound === true)
				throw new Error("固定されたタブのペーンには、別のペーンを結べません。");
			const at = landing(now, of);
			if (at === undefined)
				return this.newTab(workspaceId, {
					focus: options.focus,
					what: options.what,
				});
			const { orOver: _orOver, ...rest } = options;
			const made = await this.split(workspaceId, at, direction, rest);
			if (options.focus)
				await this.serial(workspaceId, async () => {
					this.change(workspaceId, (layout) => focus(layout, made));
				});
			return made;
		}
		return this.serial(workspaceId, async () => {
			const area = this.area(workspaceId);
			const shaped = (
				layout: WorkspaceLayout,
				page: PageRef,
			): WorkspaceLayout => {
				const from = layOut(layout, area).find((one) => one.id === of);
				if (from === undefined) throw new Error(`there is no pane ${of}`);
				const extent =
					direction === "left" || direction === "right"
						? from.width
						: from.height;
				const size = options.size;
				const share =
					size === undefined || options.edge === true
						? undefined
						: "percent" in size
							? size.percent / 100
							: size.cells / extent;
				// Where the minimum pane lets it be made (`splitPlace`); a
				// bound pair and a pane along the tab's edge are placed as
				// asked.
				const at =
					options.bound === true || options.edge === true || size !== undefined
						? { of, direction }
						: splitPlace(
								layout,
								of,
								direction,
								0.5,
								area,
								options.open === true || options.orOver === true,
							);
				const beside = split(layout, at.of, at.direction, page, {
					...(share === undefined ? {} : { share }),
					focus: options.focus,
					...(options.bound === true ? { bound: true } : {}),
				});
				if (options.edge !== true) return beside;
				// One change of the tree: it is drawn once, where it ends up.
				const across = direction === "left" || direction === "right";
				const whole = across ? area.cols : area.rows;
				const edged = sidePane(move(beside, page.id, direction), page.id);
				if (size === undefined) return edged;
				const cells =
					"percent" in size
						? Math.round((size.percent / 100) * whole)
						: size.cells;
				return resize(
					edged,
					page.id,
					across ? { width: cells } : { height: cells },
					area,
				);
			};
			const layout = this.host.layout(workspaceId);
			if (layout === undefined)
				throw new Error(
					"the Workspace has nothing laid out: 'pane tab new' starts a terminal",
				);
			// Where it goes, worked out with a stand-in of its kind first: the
			// new page is made at the size of its pane. (A refusal — a locked
			// tab, a pane bound already — comes here, before anything is made.)
			const probe = { id: mintPageId(), of: "terminal" } as const;
			const cells = layOut(shaped(layout, probe), area).find(
				(one) => one.id === probe.id,
			)!;
			const page = await this.placed(
				workspaceId,
				options.what,
				{ cols: cells.width, rows: cells.height },
				// The tree as it is then: a making before it took time, and an
				// exit may have changed it.
				(page) => {
					this.change(workspaceId, (now) => shaped(now, page));
				},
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
	): Promise<string> {
		return this.serial(workspaceId, async () => {
			const top = (layout: WorkspaceLayout): string => {
				const over =
					covered(layout).find((one) => one.ref.id === onto)?.top ?? onto;
				if (!leaves(layout).some((one) => one.id === over))
					throw new Error(`there is no pane ${onto}`);
				return over;
			};
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) throw new Error(`there is no pane ${onto}`);
			const over = top(layout);
			const cells = layOut(layout, this.area(workspaceId)).find(
				(one) => one.id === over,
			);
			const page = await this.placed(
				workspaceId,
				what,
				cells === undefined
					? this.area(workspaceId)
					: { cols: cells.width, rows: cells.height },
				// The tree as it is then: a making before it took time.
				(page) => {
					this.change(workspaceId, (now) => push(now, top(now), page));
				},
			);
			return page.id;
		});
	}

	/** A view shows another of the Workspace's pages of its kind, and draws it. */
	async retarget(
		workspaceId: string,
		pane: string,
		page: string,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const layout = this.host.layout(workspaceId);
			const node = (layout === undefined ? [] : leaves(layout)).find(
				(one) => one.id === pane,
			);
			if (node === undefined) throw new Error(`there is no pane ${pane}`);
			const known = (await this.port(node.of).pages(workspaceId)).some(
				(one) => one.id === page,
			);
			if (!known)
				throw new Error(`there is no ${node.of} ${page} in this Workspace.`);
			this.change(workspaceId, (now) => retarget(now, pane, page));
		});
	}

	/** The top of a pane's stack becomes a pane of its own, to its right. */
	async detach(workspaceId: string, pane: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => detach(layout, pane));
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
	): Promise<string | undefined> {
		return this.serial(workspaceId, async () => {
			const reading = await this.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) return undefined;
			for (const page of reading.get(of)?.values() ?? [])
				if (is(page)) return holderOf(layout, of, page.id);
			return undefined;
		});
	}

	async newTab(
		workspaceId: string,
		options: {
			readonly focus: boolean;
			readonly what: PaneWhat;
			readonly fresh?: FreshWhat;
		},
	): Promise<string> {
		return this.serial(workspaceId, async () => {
			// What the new tab is like: the pane the keyboard is in.
			const before = this.host.layout(workspaceId);
			const from = before?.tabs[before.active]?.focused;
			const page = await this.placed(
				workspaceId,
				options.what,
				this.area(workspaceId),
				(page) => {
					this.host.setLayout(
						workspaceId,
						putInNewTab(this.host.layout(workspaceId), page, options.focus),
					);
				},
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

	async focus(workspaceId: string, pane: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => {
				const focused = focus(layout, pane);
				return renderings(focused).get(pane)?.kind === "dimmed"
					? takeRendering(focused, pane)
					: focused;
			});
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
			readonly beside?: string;
		} = { focus: true },
	): Promise<string> {
		return this.serial(workspaceId, async () => {
			const known = (await this.port(of).pages(workspaceId)).some(
				(one) => one.id === page,
			);
			if (!known)
				throw new Error(`there is no ${of} ${page} in this Workspace.`);
			const layout = this.host.layout(workspaceId);
			const showing = (layout === undefined ? [] : leaves(layout)).filter(
				(one) => one.of === of && pageOf(one) === page,
			);
			const drawn = renderings(layout ?? { tabs: [], active: 0 });
			const there =
				showing.find((one) => drawn.get(one.id)?.kind === "live") ?? showing[0];
			if (layout !== undefined && there !== undefined) {
				const focused = options.focus ? focus(layout, there.id) : layout;
				const next =
					drawn.get(there.id)?.kind === "dimmed"
						? takeRendering(focused, there.id)
						: focused;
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
			if (
				layout !== undefined &&
				tab !== undefined &&
				this.port(of).views === true &&
				!OWNED[of]
			) {
				const views = leaves({ tabs: [tab], active: 0 }).filter(
					(one) => one.of === of,
				);
				const view =
					views.find((one) => one.id === tab.focused) ??
					[...views].sort((a, b) => (b.given ?? 0) - (a.given ?? 0))[0];
				if (view !== undefined) {
					const turned = retarget(layout, view.id, page);
					this.host.setLayout(
						workspaceId,
						options.focus ? focus(turned, view.id) : turned,
					);
					return view.id;
				}
			}
			const from =
				options.beside !== undefined &&
				tab !== undefined &&
				paneIdsOf(tab.root).includes(options.beside)
					? options.beside
					: tab?.focused;
			// (A locked tab takes no pane: `split` makes it in an ordinary one.)
			this.host.setLayout(
				workspaceId,
				layout === undefined || from === undefined
					? putInNewTab(layout, made, options.focus)
					: split(layout, from, "right", made, {
							focus: options.focus,
						}),
			);
			return made.id;
		});
	}

	async go(workspaceId: string, direction: Direction): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				go(layout, direction, this.area(workspaceId)),
			);
		});
	}

	async move(workspaceId: string, pane: string, to: MoveTo): Promise<void> {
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
		side: Direction,
		of: string | undefined,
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

	async swap(workspaceId: string, pane: string, other: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => swap(layout, pane, other));
		});
	}

	async rotate(
		workspaceId: string,
		pane: string,
		reverse: boolean,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => rotate(layout, pane, reverse));
		});
	}

	async resize(
		workspaceId: string,
		pane: string,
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
	 * (0-based) shared out as `weights` (`layoutTree.ts`, `divide`).
	 */
	async divide(
		workspaceId: string,
		tab: number,
		path: readonly number[],
		weights: readonly number[],
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => divide(layout, tab, path, weights));
		});
	}

	/**
	 * The Workspace's page measured its area (`setArea`) and is on screen:
	 * the terminal it starts with is started, if it has not got it (`ensure`).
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

	async zoom(workspaceId: string, pane: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => zoom(layout, pane));
		});
	}

	async close(
		workspaceId: string,
		panes: readonly string[],
		force: boolean,
		top = false,
		alone = false,
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			const layout = this.host.layout(workspaceId);
			const all = layout === undefined ? [] : leaves(layout);
			// A pane that leaves takes its bound partner with it, whole (the
			// set rule: all or none); one only uncovered (`top`, something
			// under it) stays, and so does its partner.
			const closing = new Map<string, { pane: PaneNode; whole: boolean }>();
			for (const id of panes) {
				const pane = all.find((leaf) => leaf.id === id);
				if (pane === undefined) throw new Error(`there is no pane ${id}`);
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
			const held = [...closing.values()].flatMap(({ pane, whole }) =>
				[pane, ...(whole ? (pane.under ?? []) : [])].flatMap((one: PageRef) =>
					OWNED[one.of] ? [{ one, pane }] : [],
				),
			);
			// What may refuse is a page as it is now (the program in front of
			// a terminal's shell), which only its kind can say: the kinds that
			// have a page ending here are read, and no other. A close that
			// ends no terminal does not wait for the terminals to be listed.
			const reading = new Map<PageKind, ReadonlyMap<string, PageEntry>>();
			for (const of of new Set(held.map(({ one }) => one.of)))
				reading.set(
					of,
					new Map(
						(await this.port(of).pages(workspaceId)).map((one) => [
							one.id,
							one,
						]),
					),
				);
			const ending = held.flatMap(({ one, pane }) => {
				const page = reading.get(one.of)?.get(pageOf(one));
				return page === undefined ? [] : [{ one, pane, page }];
			});
			if (!force) {
				const refusals: EndRefusal[] = ending.flatMap(({ one, pane, page }) => {
					const reason = this.port(one.of).refusal(
						workspaceId,
						page,
						ending
							.filter((other) => other.one.of === one.of)
							.map((other) => other.page.id),
					);
					return reason === undefined
						? []
						: [{ pane: pane.id, label: page.label, reason }];
				});
				if (refusals.length > 0) throw new EndRefused(refusals);
			}
			// The tree first, now that nothing refuses: the panes leave in the
			// next frame, and their pages end behind them. One that then does
			// not end is a page with no pane, which the next reading takes in
			// as a tab (`agreed`), and the failure is said. The tree as it is
			// now: a pane that left while its kind was read has left.
			let next = this.host.layout(workspaceId);
			for (const { pane, whole } of closing.values()) {
				if (next === undefined) break;
				if (!leaves(next).some((leaf) => leaf.id === pane.id)) continue;
				next = whole ? remove(next, pane.id) : pop(next, pane.id);
			}
			this.host.setLayout(workspaceId, next);
			for (const { one, page } of ending) {
				this.madeHere.delete(key(one.of, page.id));
				await this.port(one.of).end(workspaceId, page.id);
			}
		});
	}

	/**
	 * A page ended by itself (a terminal's program, as its stream said):
	 * the trees that show it agree with the kinds' pages again, so its
	 * panes leave at once, and one kept after its program (`--keep`) stays,
	 * read as ended, until it is closed. A reading that fails is said.
	 */
	exited(
		workspaceIds: readonly string[],
		of: PageKind,
		page: string,
		failed: (failure: unknown) => void,
	): void {
		for (const workspaceId of workspaceIds) {
			const layout = this.host.layout(workspaceId);
			if (layout === undefined || holderOf(layout, of, page) === undefined)
				continue;
			void this.list(workspaceId).catch(failed);
		}
	}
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
	const ids = new Set(strays.map((pty) => pty.id));
	const tabs = new Map<string, AdoptedTab>();
	for (const pty of strays) {
		const tab = pty.adopted;
		if (tab === undefined || !paneIdsOf(tab.root).includes(pty.id)) continue;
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
				? { id: pty.id, of }
				: { id: mintPageId(), of, page: pty.id };
		next = putInNewTab(next, page, false);
	}
	return next;
}

/** The panes as `pane` reads them: the tree's panes and their pages. */
export function panesOf(
	layout: WorkspaceLayout,
	area: LayoutArea,
	reading: Reading,
	/** What stands for a page the reading did not find; absent: its pane is left out. */
	unread?: (node: PaneNode) => PageEntry,
): readonly Pane[] {
	const shown = renderings(layout);
	const nodes = new Map(leaves(layout).map((one) => [one.id, one]));
	return layOut(layout, area).flatMap((where) => {
		const node = nodes.get(where.id)!;
		const tab = layout.tabs[where.tab]!;
		// A locked tab's panes are there whatever became of their pages (the
		// board, a leader not started): the keyboard is in one of them.
		const page =
			reading.get(node.of)?.get(pageOf(node)) ??
			(tab.locked === true
				? { id: pageOf(node), label: tab.name ?? node.of }
				: unread?.(node));
		if (page === undefined) return [];
		return [
			{
				id: where.id,
				of: node.of,
				page: pageOf(node),
				label: page.label,
				rendering: shown.get(where.id) ?? { kind: "live" },
				tab: where.tab + 1,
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

/** A pane's page as its kind's port reads it. */
function pageOfPane(pane: Pane): PageEntry {
	return {
		id: pane.page,
		label: pane.label,
		...(pane.program === undefined ? {} : { program: pane.program }),
	};
}
