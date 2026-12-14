/**
 * A Workspace's terminal laid out by DevHub (`ports.ts`, `TerminalLayout`):
 * its tabs and panes are the Workspace's layout tree (`model/layoutTree.ts`,
 * kept in the app model, persisted with the state and drawn by its page),
 * and each pane is a terminal resident: a PTY of the machine's PTY server
 * (`pty/ptyServer.ts`) of the same id, spawned here at the size its place
 * gives it. Nothing of the backend's is here.
 *
 * The tree and the PTYs are two facts that must agree: a pane whose PTY is
 * gone (its program ended, it was killed from outside) leaves the tree, and
 * a terminal PTY of the Workspace that the tree does not hold (a state file
 * that did not read, a crash between a spawn and the write) comes back as a
 * tab of its own. Every reading makes them agree (`list`), and an ending the
 * PTY stream reports is taken out at once (`exited`).
 */

import {
	DEFAULT_AREA,
	divide,
	equalize,
	focus,
	go,
	move,
	moveTab,
	newTab,
	place,
	remove,
	resize,
	residents,
	residentsOf,
	selectTab,
	single,
	split,
	zoom,
	type LayoutArea,
	type WorkspaceLayout,
} from "../../model/layoutTree.js";
import { mintResidentId, type Direction } from "../../model/paneCommands.js";
import type { PtyInfo, PtyServer, PtySpec } from "../pty/ptyServer.js";
import type {
	NewTerminal,
	PaneSize,
	TerminalLayout,
	TerminalPane,
} from "./ports.js";

/** What the tree layout needs of the app. */
export interface TreeLayoutHost {
	/** The Workspace's layout in the app model; undefined: it has none. */
	layout(workspaceId: string): WorkspaceLayout | undefined;
	/** Write it to the app model (undefined: it has none now). */
	setLayout(workspaceId: string, layout: WorkspaceLayout | undefined): void;
	/** The PTY server of the Workspace's machine. */
	ptys(workspaceId: string): Promise<PtyServer>;
	/** The Workspace's folder on its machine: where a pane starts. */
	root(workspaceId: string): string;
	/**
	 * Hear the PTYs of the Workspace's machine end (`exited`): asked once a
	 * PTY is there to hear, which is after a spawn or a reading that found one.
	 */
	watch(workspaceId: string): void;
}

export class TreeLayout implements TerminalLayout {
	private readonly areas = new Map<string, LayoutArea>();
	/** One change at a time per Workspace: a spawn and its write are one step. */
	private readonly queues = new Map<string, Promise<unknown>>();

	constructor(private readonly host: TreeLayoutHost) {}

	/** The Workspace's terminal area, in cells, as its page last measured it. */
	area(workspaceId: string): LayoutArea {
		return this.areas.get(workspaceId) ?? DEFAULT_AREA;
	}

	setArea(workspaceId: string, area: LayoutArea): void {
		if (area.cols > 0 && area.rows > 0) this.areas.set(workspaceId, area);
	}

	private serial<T>(workspaceId: string, step: () => Promise<T>): Promise<T> {
		const before = this.queues.get(workspaceId) ?? Promise.resolve();
		const next = before.then(step, step);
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
				"the Workspace has no terminal: 'pane show terminal' starts it",
			);
		this.host.setLayout(workspaceId, op(layout));
	}

	async list(
		workspaceId: string,
	): Promise<readonly TerminalPane[] | undefined> {
		return this.serial(workspaceId, async () => {
			const ptys = await this.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (layout === undefined) return undefined;
			return panesOf(layout, this.area(workspaceId), ptys);
		});
	}

	/**
	 * The tree and the PTYs made to agree, and the PTYs read: panes whose PTY
	 * is gone leave, PTYs the tree does not hold come in as tabs.
	 */
	private async agreed(
		workspaceId: string,
	): Promise<ReadonlyMap<string, PtyInfo>> {
		const server = await this.host.ptys(workspaceId);
		const listing = await server.list();
		const ptys = new Map(
			listing.ptys
				.filter(
					(pty) => pty.kind === "terminal" && pty.workspaceId === workspaceId,
				)
				.map((pty) => [pty.id, pty]),
		);
		let layout = this.host.layout(workspaceId);
		const before = layout;
		for (const { id } of layout === undefined ? [] : residents(layout)) {
			if (!ptys.has(id) && layout !== undefined) layout = remove(layout, id);
		}
		for (const id of ptys.keys()) {
			if (layout === undefined) layout = single(id);
			else if (!residents(layout).some((one) => one.id === id))
				layout = newTab(layout, id, false);
		}
		if (layout !== before) this.host.setLayout(workspaceId, layout);
		if (ptys.size > 0) this.host.watch(workspaceId);
		return ptys;
	}

	/**
	 * Start the Workspace's terminal if it has none: one pane, the login
	 * shell, in the Workspace's folder. Its first pane's id.
	 */
	async ensure(workspaceId: string): Promise<string> {
		return this.serial(workspaceId, async () => {
			await this.agreed(workspaceId);
			const layout = this.host.layout(workspaceId);
			if (layout !== undefined) return layout.tabs[layout.active]!.focused;
			const id = mintResidentId();
			await this.spawn(
				workspaceId,
				id,
				{ command: [], keep: false },
				this.area(workspaceId),
			);
			this.host.setLayout(workspaceId, single(id));
			return id;
		});
	}

	private async spawn(
		workspaceId: string,
		id: string,
		terminal: NewTerminal,
		size: { readonly cols: number; readonly rows: number },
	): Promise<void> {
		const [file, ...args] = terminal.command;
		const spec: PtySpec = {
			id,
			owner: { kind: "terminal" },
			workspaceId,
			root: terminal.cwd ?? this.host.root(workspaceId),
			...(file === undefined ? {} : { command: { file, args, env: {} } }),
			size: { cols: Math.max(2, size.cols), rows: Math.max(2, size.rows) },
			keepAfterExit: terminal.keep,
		};
		await (await this.host.ptys(workspaceId)).spawn(spec);
		this.host.watch(workspaceId);
	}

	async split(
		workspaceId: string,
		of: string,
		direction: Direction,
		options: {
			readonly size?: PaneSize;
			readonly focus: boolean;
			readonly terminal: NewTerminal;
		},
	): Promise<string> {
		return this.serial(workspaceId, async () => {
			const area = this.area(workspaceId);
			const id = mintResidentId();
			const shaped = (layout: WorkspaceLayout): WorkspaceLayout => {
				const from = place(layout, area).find((one) => one.id === of);
				if (from === undefined) throw new Error(`there is no pane ${of}`);
				const extent =
					direction === "left" || direction === "right"
						? from.width
						: from.height;
				const size = options.size;
				const share =
					size === undefined
						? undefined
						: "percent" in size
							? size.percent / 100
							: size.cells / extent;
				return split(layout, of, direction, id, {
					...(share === undefined ? {} : { share }),
					focus: options.focus,
				});
			};
			const layout = this.host.layout(workspaceId);
			if (layout === undefined)
				throw new Error(
					"the Workspace has no terminal: 'pane show terminal' starts it",
				);
			const placed = place(shaped(layout), area).find((one) => one.id === id)!;
			await this.spawn(workspaceId, id, options.terminal, {
				cols: placed.width,
				rows: placed.height,
			});
			// The tree as it is now: the spawn took time, and an exit may have
			// changed it.
			this.change(workspaceId, shaped);
			return id;
		});
	}

	async newTab(
		workspaceId: string,
		options: { readonly focus: boolean; readonly terminal: NewTerminal },
	): Promise<string> {
		return this.serial(workspaceId, async () => {
			const id = mintResidentId();
			await this.spawn(
				workspaceId,
				id,
				options.terminal,
				this.area(workspaceId),
			);
			const layout = this.host.layout(workspaceId);
			this.host.setLayout(
				workspaceId,
				layout === undefined ? single(id) : newTab(layout, id, options.focus),
			);
			return id;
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

	async moveTab(workspaceId: string, to: number): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => moveTab(layout, to - 1));
		});
	}

	async focus(workspaceId: string, pane: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) => focus(layout, pane));
		});
	}

	async go(workspaceId: string, direction: Direction): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				go(layout, direction, this.area(workspaceId)),
			);
		});
	}

	async move(
		workspaceId: string,
		pane: string,
		to: Direction | "new-tab" | { readonly tab: number },
	): Promise<void> {
		await this.serial(workspaceId, async () => {
			this.change(workspaceId, (layout) =>
				move(layout, pane, typeof to === "object" ? { tab: to.tab - 1 } : to),
			);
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
	 * The Workspace's terminal page measured its area (`setArea`) and is on
	 * screen: its terminal is started if it has none (`ensure`).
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

	async closed(workspaceId: string, pane: string): Promise<void> {
		await this.serial(workspaceId, async () => {
			const layout = this.host.layout(workspaceId);
			if (layout !== undefined)
				this.host.setLayout(workspaceId, remove(layout, pane));
		});
	}

	/**
	 * A PTY's program ended (the PTY stream said so): the tree that holds it
	 * agrees with the PTYs again, so a pane whose PTY went leaves at once,
	 * and one kept after its program (`--keep`) stays, read as ended, until
	 * it is closed. A reading that fails is said.
	 */
	exited(
		workspaceIds: readonly string[],
		id: string,
		failed: (failure: unknown) => void,
	): void {
		for (const workspaceId of workspaceIds) {
			const layout = this.host.layout(workspaceId);
			if (layout === undefined || !residentsIn(layout).includes(id)) continue;
			void this.list(workspaceId).catch(failed);
		}
	}
}

/**
 * A Workspace closed: every terminal PTY of its own ended, and nothing
 * else of the machine's (another Workspace's panes, an Agent's CLI). Its
 * tree goes with the Workspace in the model.
 */
export async function endWorkspaceTerminals(
	server: PtyServer,
	workspaceId: string,
): Promise<void> {
	const listing = await server.list();
	for (const pty of listing.ptys)
		if (pty.kind === "terminal" && pty.workspaceId === workspaceId)
			await server.kill(pty.id);
}

function residentsIn(layout: WorkspaceLayout): readonly string[] {
	return layout.tabs.flatMap((tab) => residentsOf(tab.root));
}

/** The panes as `pane` reads them: the tree's places and the PTYs' state. */
export function panesOf(
	layout: WorkspaceLayout,
	area: LayoutArea,
	ptys: ReadonlyMap<string, PtyInfo>,
): readonly TerminalPane[] {
	return place(layout, area).flatMap((where) => {
		const pty = ptys.get(where.id);
		if (pty === undefined) return [];
		const tab = layout.tabs[where.tab]!;
		return [
			{
				id: where.id,
				tab: where.tab + 1,
				tabActive: where.tab === layout.active,
				active: tab.focused === where.id,
				zoomed: tab.zoomed === where.id,
				left: where.left,
				top: where.top,
				width: where.width,
				height: where.height,
				command: pty.command,
				argv: pty.argv,
				title: pty.title,
				cwd: pty.cwd,
				dead: pty.exited !== undefined,
				exitStatus: pty.exited?.status,
				exitSignal: pty.exited?.signal,
			},
		];
	});
}
