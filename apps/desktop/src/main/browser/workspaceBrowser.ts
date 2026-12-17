/**
 * One Workspace's browser: its tabs, each a `<webview>` in the window's
 * document (`webviews.ts`) in DevHub's profile (or an incognito one of its
 * own), which tab is in front, its control (who has it) and its log
 * (`docs/browser.md`). Shared by the Workspace's Agents, as its terminal is.
 *
 * A tab's page runs sandboxed and isolated, with no preload and no DevHub
 * channel: it is somebody else's document. Its zoom is the document's CSS
 * `zoom` of its `<webview>` (`zoom.ts`, `guests`). It is never throttled in the
 * background, and never taken out of the document's layout (`webviews.ts`,
 * rules a and b): an Agent drives a tab the person is not looking at —
 * another tab, the terminal's tab, another Workspace — and a page whose
 * timers or `requestAnimationFrame` stopped, or a screenshot of a page that
 * is not painted, is a page that does not do what it says.
 *
 * A tab is made in two steps. DevHub decides it (`make`): it has an id and a
 * partition, and the document is told to make its `<webview>` (`guests`).
 * The document says when the guest is there (`attachGuest`). Once its
 * element's own empty page has settled (measured: a guest sent elsewhere
 * while that first `about:blank` is still loading crashes, its renderer
 * gone with SIGSEGV; sent before it commits, the load is aborted by it), it
 * is a tab of the person's — in the strip, in front, shown with the address
 * it is loading — and the page it is made for is loaded in it. The person
 * waits for nothing more: a server's time to its first byte is the page's
 * own, drawn as it loads (#330). It is handed to Agents — their lists,
 * their listeners, the CDP endpoint — only once that first page has
 * committed, or its load ended without (`firstPageEnded`): a debugger
 * attached while the first page loads crashes it too. Each step is bounded
 * by `FIRST_PAGE_MS`. When the document starts over (a reload, a crash),
 * every tab is made again the same way, on the page it had
 * (`documentRestarted`).
 *
 * A tab lives in a container. Container 0 is the full session (DevHub's kept
 * profile). Containers 1, 2, 3 … are secret: each an in-memory profile of its
 * own (not `persist:`), shared by every tab in it and by their popups; its
 * cookies and storage are cleared when the last tab in it closes, and its
 * number is free again. Which kinds are on is `allowed()` (`[browser]` in the
 * settings, the full session per Workspace).
 *
 * A popup — `window.open`, a `target=_blank` link — opens as a tab of the
 * same browser, beside its opener, in its container; it does not keep
 * `window.opener`, since a guest is made by its element and never by
 * Chromium's popup. A popup with features (`window.open(url, name,
 * "width=…")`, the shape an OAuth sign-in takes, which posts its result back
 * to its opener) opens in a small window of its own over DevHub's, which
 * keeps it (`webviews.ts`, rule f). That window's page is a tab too
 * (`popupWindow`): an Agent signs in through it as through any tab, and a
 * script hears it as its opener's popup.
 */

import { applyHolds, operatedTabs } from "./agentHold.js";
import { AuditLog } from "./audit.js";
import { AgentCursor } from "./agentCursor.js";
import { CommentPins } from "./commentPins.js";
import { BrowserControl } from "./control.js";
import { DebuggerMux, pageGoneWords } from "./debuggerMux.js";
import { pageNavigable } from "./session.js";
import { linkTabAction } from "./tabReuse.js";
import type {
	BrowserDownload,
	BrowserFileChooser,
	BrowserTab,
	FileRequest,
	WorkspaceBrowser,
} from "./types.js";
import type { BrowserZoomStep } from "./zoom.js";
import { electron } from "../electron.js";
import { isKeyInteraction, isPointerInteraction } from "../shell/keyboard.js";
import { popupDisposition, popupWindowOptions } from "./webviews.js";
import type { CursorState, DrawnPin } from "../../ipc/contract.js";
import {
	CONTAINER_NAME,
	FULL_SESSION_NAME,
} from "../../model/browserContainer.js";

/** A profile tabs are made in: the session, and the partition that names it. */
export interface BrowserProfile {
	readonly session: Electron.Session;
	readonly partition: string;
}

export interface WorkspaceBrowserOptions {
	readonly workspaceId: string;
	/**
	 * The id its first new tab takes: past the ids of the tabs kept from the
	 * last run, which are opened again with theirs.
	 */
	readonly firstId?: number;
	readonly profile: BrowserProfile;
	/** The in-memory profile of secret container `container` (1, 2, 3 …). */
	incognitoProfile(container: number): BrowserProfile;
	/**
	 * The profile of the local folder at real path `root`, which serves
	 * `file:` inside it and nothing else (`localFiles.ts`).
	 */
	localProfile(root: string): BrowserProfile;
	readonly audit: AuditLog;
	/** Whether Agents' access is on (the mode is not OFF) as this browser is made. */
	readonly agentsOn: boolean;
	/**
	 * Something the pane draws moved: a tab, a title, a load, who has it,
	 * which tab is in front or what is in its page's place, the guests the
	 * document is to make.
	 */
	changed(): void;
	/** Whether this Workspace's browser page is on screen now. */
	onScreen(): boolean;
	/** What the document draws over the tab in front: the Agent's cursor, or the comments' pins. */
	overlay(
		part:
			| {
					readonly cursor: CursorState;
					readonly glideMs: number;
					readonly glide: number;
			  }
			| { readonly pins: readonly DrawnPin[] },
	): void;
	/** The window a popup with features opens over (`webviews.ts`, rule f). */
	popupParent(): Electron.BaseWindow | undefined;
	/**
	 * A page the person follows asked to leave the web for another scheme
	 * (`mailto:`, an app's): ask the person, and open it in the system when
	 * they say yes. One an Agent follows never gets here (`handOut`).
	 */
	external(url: string): void;
	/** Keys the pane answers itself, on a tab's page (`browserKeys.ts`). */
	keys(tab: BrowserTab, event: Electron.Event, input: Electron.Input): void;
	/** The mouse's side button released over a tab's page: Back or Forward in it. */
	history(tab: BrowserTab, direction: "back" | "forward"): void;
	/**
	 * A press (`press`) or a key of the person's in a tab's page: one no
	 * Agent operates (an operated page takes none, `operator`).
	 */
	personInput(tab: BrowserTab, press: boolean): void;
	/** An Agent acts on a tab (`AgentBrowser.touch`): it operates it from now. */
	touched(tab: BrowserTab, agentId: string): void;
	/**
	 * The Agent operating a tab, by id, or nobody: its turn acted on it
	 * (`model/appModel.ts` `touches`). A popup is its opener's
	 * (`operatedTabs`).
	 */
	operator(tab: BrowserTab): string | undefined;
	/**
	 * The factor a document of a tab in `where` is drawn at: its Workspace's
	 * (or its secret container's) for the site of `url` (`zoom.ts`).
	 */
	zoomFor(where: ZoomPlace, url: string): number;
	/** The person asked the page to zoom: Ctrl and the wheel, or a pinch. */
	zoomStep(tab: BrowserTab, step: BrowserZoomStep): void;
	/** Files between pages and this Mac, as the person allows (`BrowserHost`). */
	readonly files: BrowserFilePorts;
}

/** Files an Agent names for a page, to be approved (`BrowserFilePorts.approve`). */
export interface FileApproval {
	readonly agent: { readonly id: string; readonly label: string };
	readonly tab: BrowserTab;
	/** Absolute paths on this Mac. */
	readonly paths: readonly string[];
	/** Whether the input takes more than one file. */
	readonly multiple: boolean;
	readonly gone?: AbortSignal;
}

/** What a browser needs of the host for files sent to a page. */
export interface BrowserFilePorts {
	/**
	 * The files Agent `agent` may send to a page, as the person allows:
	 * asked of them, or held to the Workspace's folder when they left it to
	 * Agents. A refusal says why none may.
	 */
	approve(request: FileApproval): Promise<readonly string[]>;
	/**
	 * The person's own file chooser, while an Agent has the page (Chromium's
	 * dialog is held then): DevHub's open dialog, and the files they choose
	 * set in the input.
	 */
	personChooses(tab: BrowserTab, chooser: BrowserFileChooser): void;
}

export const FULL_SESSION = 0;

/** What a mouse button of Electron's `input-event` means in a page's history, or nothing. */
export function sideButtonDirection(
	button: string | undefined,
): "back" | "forward" | undefined {
	return button === "back" || button === "forward" ? button : undefined;
}

/** Where a tab's zoom is kept: its container, and the profile it is in. */
export interface ZoomPlace {
	readonly container: number;
	readonly session: Electron.Session;
}

interface Tab extends BrowserTab {
	readonly partition: string;
	/**
	 * The address DevHub last sent it to, for the time before Chromium says
	 * (`getURL` is "" until a navigation is under way): a second click on a
	 * link finds the tab the first one opened (`tabReuse.ts`).
	 */
	requested?: string;
	/**
	 * The page it last committed, kept as it commits: read when the page has
	 * gone with the document and can no longer say (`documentRestarted`).
	 */
	committed?: string;
	/**
	 * It was made for a page (a `target=_blank` link, a link clicked in
	 * DevHub, an Agent's `newTab`) and no page has committed in it yet: its
	 * empty page is its element's, not anything of its own (`handOut`).
	 */
	awaitingFirstPage?: true;
}

/**
 * The menu of a right click on a link: Open in System Browser, for an
 * `http` or `https` link only (anything else — `mailto:`, `file:`,
 * `javascript:` — is never handed to the system). Empty when there is
 * nothing to offer.
 */
export function linkMenuTemplate(
	linkURL: string,
	openExternal: (url: string) => void,
): Electron.MenuItemConstructorOptions[] {
	let parsed: URL;
	try {
		parsed = new URL(linkURL);
	} catch {
		return [];
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
	return [
		{
			label: "リンクをシステムブラウザで開く",
			click: () => {
				openExternal(parsed.href);
			},
		},
	];
}

/** A tab DevHub decided on, whose guest the document has not made yet. */
interface PendingTab {
	readonly id: number;
	readonly partition: string;
	readonly session: Electron.Session;
	readonly container: number;
	/** The zoom its first page is drawn at, from its first frame. */
	readonly zoom: number;
	readonly openerId?: number;
	/** Where in the strip it goes: its index there, when it had one. */
	readonly at?: number;
	readonly activate: boolean;
	/**
	 * It was a tab, made again by the id it had (the document started over,
	 * or DevHub's last run): still that tab to whatever names it.
	 */
	readonly again: boolean;
	/** The page it is made for, loaded once it is a tab (`attachGuest`). */
	readonly first?: {
		readonly url: string;
		readonly options?: Electron.LoadURLOptions;
	};
	/**
	 * Its guest, once the document has made it and until its empty page has
	 * settled (`attachGuest`): not a tab yet.
	 */
	settling?: Electron.WebContents;
	/** It is a tab: `committed` and `loaded` settle as its first page does (`Made`). */
	readonly attached: (made: Made) => void;
	/** It will not be a tab: why, by name. */
	readonly failed: (error: Error) => void;
}

/**
 * When an opened tab is handed back: once its page has loaded (`loaded`,
 * what an Agent's verb waits for); once its first page has committed, when
 * Agents have it too (`committed`, the tabs kept from the last run, opened
 * again one after another); or as soon as it is a tab (`shown`: a tab the
 * person opened is in front at once, with the address it is loading, and
 * draws its page as it comes; a page that fails is its problem all the same).
 */
export type OpenedWhen = "loaded" | "committed" | "shown";

/** A tab just made, and its first page: committed (or ended without), and loaded. */
interface Made {
	readonly tab: Tab;
	readonly committed: Promise<void>;
	readonly loaded: Promise<void>;
}

/**
 * How long each of a new guest's two steps may take: its element's own
 * empty page settling (else the tab is given up, by name), then its first
 * page committing (else that load is stopped, and the tab is there with
 * the time-out as its problem).
 */
export const FIRST_PAGE_MS = 15_000;

export class WorkspaceBrowserImpl implements WorkspaceBrowser {
	readonly workspaceId: string;
	readonly control: BrowserControl;
	readonly audit: AuditLog;
	private readonly options: WorkspaceBrowserOptions;
	private readonly tabList: Tab[] = [];
	private readonly pending: PendingTab[] = [];
	private active: Tab | undefined;
	/**
	 * The tabs whose pages went with the document (its renderer went, or it
	 * reloaded) and that are made again when it starts over: the strip as it
	 * stood, and which tab was in front. A tab in `tabList` always has a live
	 * page; these are no longer in it.
	 */
	private leaving:
		| { strip: number[]; front: number | undefined; tabs: Tab[] }
		| undefined;
	private nextId = 1;
	private readonly added = new Set<(tab: BrowserTab) => void>();
	private readonly closed = new Set<(tab: BrowserTab) => void>();
	private readonly downloadList: BrowserDownload[] = [];
	private nextDownload = 1;
	/** The file chooser each tab's page holds open for an Agent, by tab. */
	private readonly choosers = new Map<number, BrowserFileChooser>();

	constructor(options: WorkspaceBrowserOptions) {
		this.workspaceId = options.workspaceId;
		this.nextId = options.firstId ?? 1;
		this.audit = options.audit;
		this.options = options;
		this.control = new BrowserControl(
			() => {
				options.changed();
				this.cursor.sync();
			},
			{ on: options.agentsOn },
		);
		this.cursor = new AgentCursor({
			driving: (tab) => [...this.operated().keys()].some((one) => one === tab),
			output: (cursor, glide) =>
				options.overlay({ cursor, glideMs: glide.ms, glide: glide.n }),
		});
		this.pins = new CommentPins((pins) => options.overlay({ pins }));
	}

	/** Where an Agent looks and acts in the tab in front (`agentCursor.ts`). */
	readonly cursor: AgentCursor;
	/** The person's comments, drawn over the tab in front (`commentPins.ts`). */
	readonly pins: CommentPins;

	/** Agent `agentId` acts on `tab`: said to the host (`BrowserHost` `touched`). */
	touch(tab: BrowserTab, agentId: string): void {
		this.options.touched(tab, agentId);
	}

	/** Every operated tab, with its Agent's id (`operatedTabs`). */
	operated(): Map<BrowserTab, string> {
		return operatedTabs(this.tabList, (tab) => this.options.operator(tab));
	}

	/** The Agent operating `tab`, by id, or nobody. */
	operatorOf(tab: BrowserTab): string | undefined {
		return this.operated().get(tab);
	}

	/**
	 * Whom it operates moved (a turn acted, or ended, or the person took the
	 * browser): the holds follow, and the document's pages.
	 */
	operationsChanged(): void {
		applyHolds(this.tabList, this.operated());
		this.cursor.sync();
		this.options.changed();
	}

	tabs(): readonly BrowserTab[] {
		return this.tabList;
	}

	activeTab(): BrowserTab | undefined {
		return this.active;
	}

	/**
	 * The tabs being made again by the ids they had, not back yet, and those
	 * whose pages went with the document before it started over: each id
	 * and the page it is made for. A place in the layout showing one keeps
	 * it (`BrowserHost.tabPages`).
	 */
	comingBack(): readonly { readonly id: number; readonly url?: string }[] {
		return [
			// Its page went with the document, which has not started over yet.
			...(this.leaving?.tabs ?? []).map((tab) => {
				const url = addressOf(tab.committed, tab.requested);
				return { id: tab.id, ...(url === undefined ? {} : { url }) };
			}),
			...this.pending
				.filter((one) => one.again)
				.map((one) => ({
					id: one.id,
					...(one.first === undefined ? {} : { url: one.first.url }),
				})),
		];
	}

	/**
	 * The guests the document is to have, one `<webview>` each: every tab's,
	 * and every tab's still to be made.
	 */
	guests(): readonly {
		readonly tab: number;
		readonly partition: string;
		readonly zoom: number;
		readonly problem?: true;
		readonly operated?: true;
	}[] {
		const operated = this.operated();
		return [
			...this.tabList
				.filter((tab) => tab.popupWindow === undefined)
				.map((tab) => ({
					tab: tab.id,
					partition: tab.partition,
					zoom: tab.zoom ?? 1,
					...(tab.problem === undefined ? {} : { problem: true as const }),
					...(operated.has(tab) ? { operated: true as const } : {}),
				})),
			...this.pending.map((one) => ({
				tab: one.id,
				partition: one.partition,
				zoom: one.zoom,
			})),
		];
	}

	/** Whether `partition` is one of this browser's (`webviews.ts`, rule c). */
	ownsPartition(partition: string): boolean {
		return this.guests().some((one) => one.partition === partition);
	}

	onTabAdded(listener: (tab: BrowserTab) => void): () => void {
		this.added.add(listener);
		return () => this.added.delete(listener);
	}

	onTabClosed(listener: (tab: BrowserTab) => void): () => void {
		this.closed.add(listener);
		return () => this.closed.delete(listener);
	}

	/**
	 * The tabs of the last run being opened again (`reopen`), and those of
	 * them still to come (`coming`, by id and address). Nothing else waits
	 * for them: a link clicked meanwhile — from the Orchestrator's screen,
	 * the first thing that makes this Workspace's browser — opens at once,
	 * not after every kept tab's page has committed one after another (a few
	 * seconds with a handful of tabs). A link to a page one of them shows
	 * waits for the reopening and is that tab (`openOrActivate`); a kept tab
	 * goes to its own place in the strip (`at`), so one opened meanwhile
	 * stays after them; and the tab in front when DevHub last ran comes to
	 * the front only if nothing else was brought there meanwhile.
	 */
	private reopening: Promise<void> = Promise.resolve();
	private coming: readonly { readonly id: number; readonly url: string }[] = [];

	/**
	 * Open again the tabs this browser had when DevHub last ran, on the full
	 * session, in their order and under their ids, the one in front in
	 * front. A page that fails is a tab with its problem, as any.
	 */
	reopen(kept: {
		readonly urls: readonly string[];
		readonly ids: readonly number[];
		readonly front: number;
	}): Promise<void> {
		const ids = new Set(kept.ids);
		this.coming = kept.urls.map((url, index) => ({
			id: kept.ids[index]!,
			url,
		}));
		const done = (async () => {
			const opened: BrowserTab[] = [];
			try {
				for (const [index, url] of kept.urls.entries()) {
					opened.push(
						await this.open(url, {
							container: FULL_SESSION,
							activate: false,
							id: kept.ids[index]!,
							at: index,
							until: "committed",
						}),
					);
					this.coming = this.coming.slice(1);
				}
			} finally {
				this.coming = [];
			}
			const front = opened[kept.front];
			// Unless a tab opened meanwhile (a link) was brought forward.
			if (
				front !== undefined &&
				(this.active === undefined || ids.has(this.active.id))
			)
				this.activate(front.id);
		})();
		// A tab that could not be made again is said by who asked (`done`);
		// a link waiting for it is opened all the same.
		this.reopening = done.catch(() => undefined);
		return done;
	}

	async openTab(
		url: string,
		options: {
			readonly activate?: boolean;
			readonly incognito?: boolean;
			readonly container?: number;
			readonly named?: string;
			readonly until?: OpenedWhen;
		} = {},
	): Promise<BrowserTab> {
		return this.open(url, options);
	}

	private async open(
		url: string,
		options: {
			readonly activate?: boolean;
			readonly incognito?: boolean;
			readonly container?: number;
			readonly named?: string;
			/** The id it had when DevHub last ran: a pane showing it shows it again. */
			readonly id?: number;
			/** Its place in the strip, when it had one (`reopen`). */
			readonly at?: number;
			readonly until?: OpenedWhen;
		} = {},
	): Promise<BrowserTab> {
		const { tab, committed, loaded } = await this.make({
			container: this.containerFor(options),
			activate: options.activate !== false,
			url,
			...(options.id === undefined ? {} : { id: options.id }),
			...(options.at === undefined ? {} : { at: options.at }),
		});
		const until = options.until ?? "loaded";
		if (until === "loaded") await loaded;
		else if (until === "committed") await committed;
		return tab;
	}

	/**
	 * Send a tab to `url`. A page that fails to load is still a tab. Electron
	 * shows no error page of Chromium's — the document is left empty and
	 * white — so the failure is the tab's `problem`, which the pane draws with
	 * a reload (`did-fail-load`, in `wire`). Settled once the page has
	 * loaded or failed.
	 */
	private load(
		tab: Tab,
		url: string,
		options?: Electron.LoadURLOptions,
	): Promise<void> {
		tab.requested = url;
		this.zoomTo(tab, url);
		return tab.contents.loadURL(url, options).catch(() => undefined);
	}

	/**
	 * A link clicked in DevHub (`docs/browser.md`): the tab of `container`
	 * already showing its page brought to the front — to the link's
	 * fragment, when it names another — else a new tab in front
	 * (`linkTabAction`, the one rule). A tab whose page failed is loaded
	 * again as it comes forward: the person asked for the page.
	 */
	async openOrActivate(url: string, container: number): Promise<BrowserTab> {
		const action = linkTabAction(
			[
				...this.tabList
					.filter((tab) => !tab.contents.isDestroyed())
					.map((tab) => ({
						id: tab.id,
						container: tab.container,
						url: shownOrAsked(tab),
					})),
				// Kept from the last run and still to come: that tab, once there.
				...this.coming.map((one) => ({ ...one, container: FULL_SESSION })),
			],
			this.active?.id,
			url,
			container,
		);
		// The person waits for it: the tab is in front as soon as it is a
		// tab, with the address it is loading, and draws its page as it
		// comes — never after the server's first byte (#330), nor its last
		// image.
		if (action.kind === "open")
			return this.openTab(url, { container, until: "shown" });
		if (!this.tabList.some((one) => one.id === action.id)) await this.reopening;
		const tab = this.tabList.find((one) => one.id === action.id);
		// A kept tab that could not be made again: the page in a tab of its own.
		if (tab === undefined)
			return this.openTab(url, { container, until: "shown" });
		this.activate(tab.id);
		if (action.navigate !== undefined) {
			void this.load(tab, action.navigate);
		} else if (tab.problem !== undefined || url.startsWith("file:"))
			// A local file is shown as it is now: the Agent that wrote it may
			// have written it again since.
			tab.contents.reload();
		return tab;
	}

	/**
	 * 内蔵ブラウザで開く on a local file main granted (`localFiles.ts`):
	 * `fileUrl` in a container of its folder's own — the one the folder's
	 * pages are in already, else a new one — its tab brought forward if one
	 * shows it, and shown as it is now.
	 */
	async openLocal(fileUrl: string, root: string): Promise<BrowserTab> {
		let container = [...this.localRoots].find(([, one]) => one === root)?.[0];
		if (container === undefined) {
			container = this.freeContainer();
			this.localRoots.set(container, root);
		}
		return this.openOrActivate(fileUrl, container);
	}

	/** What a tab says of `container`: its folder, or the Agent whose it is. */
	private folderOf(container: number): {
		folder?: string;
		owner?: string;
		containerName?: string;
	} {
		const folder = this.localRoots.get(container);
		const owned = this.owned.get(container);
		return {
			...(folder === undefined ? {} : { folder }),
			...(owned === undefined
				? {}
				: { owner: owned.label, containerName: owned.name }),
		};
	}

	/**
	 * The secret containers that are an Agent's, by number: whose (its id,
	 * and how the Sidebar names it) and the name in its namespace. A secret
	 * container not here is the person's.
	 */
	private readonly owned = new Map<
		number,
		{ readonly agent: string; readonly label: string; readonly name: string }
	>();

	/** The Agent whose container `container` is; undefined: the person's. */
	ownerOf(container: number): string | undefined {
		return this.owned.get(container)?.agent;
	}

	/** An Agent's container of that name: the one it has, else a new one. */
	containerNamed(
		agent: { readonly id: string; readonly label: string },
		name: string,
	): number {
		for (const [container, one] of this.owned)
			if (one.agent === agent.id && one.name === name) return container;
		const container = this.freeContainer();
		this.owned.set(container, { agent: agent.id, label: agent.label, name });
		return container;
	}

	/** The smallest of 1, 2, 3 … that names no container of the Agent's. */
	freeName(agentId: string): string {
		const used = new Set(
			[...this.owned.values()]
				.filter((one) => one.agent === agentId)
				.map((one) => one.name),
		);
		let n = 1;
		while (used.has(String(n))) n += 1;
		return String(n);
	}

	/**
	 * An Agent ended: its containers go, every tab in them closed and what
	 * they held wiped (`closeTab`, a secret container goes with its last tab).
	 */
	closeOwned(agentId: string): void {
		const theirs = new Set(
			[...this.owned]
				.filter(([, one]) => one.agent === agentId)
				.map(([container]) => container),
		);
		for (const tab of [...this.tabList])
			if (theirs.has(tab.container)) this.closeTab(tab.id);
		for (const container of theirs) this.owned.delete(container);
	}

	/** The smallest secret container number no tab is in. */
	freeContainer(): number {
		const used = new Set([
			...this.tabList.map((one) => one.container),
			...this.pending.map((one) => one.container),
			...this.localRoots.keys(),
			...this.owned.keys(),
		]);
		let n = 1;
		while (used.has(n)) n += 1;
		return n;
	}

	/**
	 * The container a new tab goes in: the one named, a fresh secret one for
	 * `incognito`, else the one the tab in front is in (unless it is a folder's
	 * local files'), else the full session.
	 * The person may open any of them; an Agent's view (`AgentBrowser`) holds
	 * back the full session unless the mode is Full.
	 */
	private containerFor(options: {
		readonly incognito?: boolean;
		readonly container?: number;
		readonly named?: string;
	}): number {
		if (options.named !== undefined)
			throw new Error("名前があるのは、エージェント自身のコンテナだけ。");
		if (options.container !== undefined) {
			if (!Number.isInteger(options.container) || options.container < 0)
				throw new Error("コンテナは 0 (Full Session) か 1, 2, 3 …。");
			return options.container;
		}
		if (options.incognito === true) return this.freeContainer();
		// A folder's local files' container is for that folder's pages: a new
		// tab beside one is not one of them, and goes in the full session.
		const front = this.active?.container;
		return front === undefined || this.localRoots.has(front)
			? FULL_SESSION
			: front;
	}

	/**
	 * Make a tab: decide it, ask the document for its guest, and resolve
	 * once the guest is there (`attachGuest`). `id` is given when a tab is
	 * made again after the document started over, or opened again as it was
	 * when DevHub last ran.
	 */
	private make(how: {
		readonly container: number;
		readonly activate: boolean;
		readonly opener?: Tab;
		readonly id?: number;
		readonly at?: number;
		/**
		 * The page it is made for: its zoom is the element's from the start,
		 * and it is loaded in the tab before the tab is handed to Agents.
		 */
		readonly url?: string;
		readonly options?: Electron.LoadURLOptions;
	}): Promise<Made> {
		const profile =
			how.container === FULL_SESSION
				? this.options.profile
				: this.secretProfile(how.container);
		const id = how.id ?? this.nextId;
		this.nextId = Math.max(this.nextId, id + 1);
		return new Promise<Made>((resolve, reject) => {
			this.pending.push({
				id,
				partition: profile.partition,
				session: profile.session,
				container: how.container,
				zoom:
					how.url === undefined
						? 1
						: this.options.zoomFor(
								{ container: how.container, session: profile.session },
								how.url,
							),
				...(how.opener === undefined ? {} : { openerId: how.opener.id }),
				...(how.at === undefined ? {} : { at: how.at }),
				activate: how.activate,
				again: how.id !== undefined,
				...(how.url === undefined
					? {}
					: {
							first: {
								url: how.url,
								...(how.options === undefined ? {} : { options: how.options }),
							},
						}),
				attached: resolve,
				failed: reject,
			});
			this.options.changed();
		});
	}

	/**
	 * The document made tab `id`'s guest. It is the tab's from now on, if it
	 * is a webview of DevHub's window in the partition the tab was decided in;
	 * anything else is refused, said, and left to the document.
	 */
	attachGuest(id: number, contents: Electron.WebContents): void {
		const pending = this.pending.find((one) => one.id === id);
		if (pending === undefined)
			throw new Error(
				`No tab ${id} is waiting for its page in ${this.workspaceId}.`,
			);
		if (pending.settling !== undefined)
			throw new Error(`Tab ${id}'s page is there already.`);
		if (
			contents.getType() !== "webview" ||
			contents.session !== pending.session
		)
			throw new Error(
				`Tab ${id}'s page is not a webview in its own profile (a ${contents.getType()}, ${contents.session === pending.session ? "in" : "not in"} ${pending.partition}).`,
			);
		// Not a tab until its element's own empty page has settled: in no
		// list, told to no one, so nothing can name it — the one place that
		// window is closed (sent elsewhere before that, the load is aborted
		// or the guest crashes). Then it is the person's tab, and the page it
		// is made for is loaded in it (`loadFirst`). A guest that goes
		// meanwhile (the document went) is waited for again; one whose
		// renderer goes, or whose empty page does not settle in time, is
		// given up by name.
		pending.settling = contents;
		const timer = setTimeout(() => {
			giveUp(
				`、${String(FIRST_PAGE_MS / 1000)} 秒たっても最初の空のページが落ち着かなかった`,
			);
		}, FIRST_PAGE_MS);
		timer.unref?.();
		const end = () => {
			clearTimeout(timer);
			contents.off("did-stop-loading", stopped);
			contents.off("render-process-gone", crashed);
			contents.off("destroyed", gone);
		};
		const take = (): boolean => {
			end();
			const index = this.pending.indexOf(pending);
			if (index < 0) return false;
			this.pending.splice(index, 1);
			return true;
		};
		const giveUp = (why: string) => {
			if (!take()) return;
			pending.failed(new Error(`タブ ${id} のページは${why}。`));
			this.options.changed();
		};
		const stopped = () => {
			if (contents.getURL() === "" || contents.isLoadingMainFrame()) return;
			if (!take()) return;
			const tab = this.adopt(pending, contents);
			const settled = Promise.resolve();
			pending.attached(
				pending.first === undefined
					? { tab, committed: settled, loaded: settled }
					: { tab, ...this.loadFirst(tab, pending.first) },
			);
		};
		const crashed = (
			_event: Electron.Event,
			details: Electron.RenderProcessGoneDetails,
		) => {
			giveUp(`最初のページが出る前に${pageGoneWords(details.reason)}`);
		};
		const gone = () => {
			end();
			delete pending.settling;
		};
		contents.on("did-stop-loading", stopped);
		contents.on("render-process-gone", crashed);
		contents.once("destroyed", gone);
		stopped();
	}

	/**
	 * What a tab shows the person (the strip, the address, a pane's name):
	 * its page's address and title, or — while its element's empty page
	 * still stands — the address it is loading, with no title yet.
	 */
	shownPage(tab: BrowserTab): { readonly url: string; readonly title: string } {
		if (tab.contents.isDestroyed()) return { url: "", title: "" };
		const url = tab.contents.getURL();
		const own = this.tabList.find((one) => one === tab);
		const asked = own === undefined ? url : shownOrAsked(own);
		return asked === url
			? { url, title: tab.contents.getTitle() }
			: { url: asked, title: "" };
	}

	/**
	 * The tabs whose first page is loading: the person's already, no
	 * Agent's yet (`firstPageEnded`).
	 */
	private readonly loadingFirst = new Set<BrowserTab>();

	/**
	 * Whether `tab` is handed to Agents: its first page has committed, or
	 * its load ended without. Before that a debugger attached to it crashes
	 * its renderer (measured), so no road of theirs, nor DevHub's own
	 * debugger, may touch it.
	 */
	handedOut(tab: BrowserTab): boolean {
		return !this.loadingFirst.has(tab);
	}

	/**
	 * Load a new tab's first page in it. The tab is handed to Agents once
	 * that page has committed, or its load ended without — failed, stopped,
	 * superseded (`firstPageEnded`); a load that does not commit in
	 * `FIRST_PAGE_MS` is stopped, and the tab has that as its problem. Its
	 * other failures are its problem as any page's are (`did-fail-load`,
	 * `wire`), and a redirect out of the web is handed out from there
	 * (`handOut`), closing the tab made for a page that never came.
	 */
	private loadFirst(
		tab: Tab,
		first: { readonly url: string; readonly options?: Electron.LoadURLOptions },
	): { readonly committed: Promise<void>; readonly loaded: Promise<void> } {
		const contents = tab.contents;
		this.loadingFirst.add(tab);
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			contents.stop();
		}, FIRST_PAGE_MS);
		timer.unref?.();
		let ended = (): void => undefined;
		const committed = new Promise<void>((resolve) => {
			ended = resolve;
		});
		const end = (didCommit: boolean) => {
			clearTimeout(timer);
			contents.off("did-navigate", onCommit);
			this.firstPageEnded(tab, didCommit);
			ended();
		};
		const onCommit = () => {
			end(true);
		};
		contents.on("did-navigate", onCommit);
		// A failure is the page's to say (`did-fail-load`, `wire`), as for
		// every later load; only the time-out is said here.
		const loaded = contents
			.loadURL(first.url, first.options)
			.then(
				() => undefined,
				() => undefined,
			)
			.then(() => {
				if (this.loadingFirst.has(tab)) end(false);
				if (timedOut && !contents.isDestroyed())
					this.setProblem(tab, {
						kind: "failed",
						url: first.url,
						code: -7,
						error: `did not answer within ${String(FIRST_PAGE_MS / 1000)} s`,
					});
			});
		return { committed, loaded };
	}

	/**
	 * A new tab's first page committed (`didCommit`), or its load ended
	 * without: the element's empty page leaves its history — now, or as a
	 * page of its own first commits — and the tab, if it is still there, is
	 * handed to Agents.
	 */
	private firstPageEnded(tab: Tab, didCommit: boolean): void {
		if (!this.loadingFirst.delete(tab)) return;
		const contents = tab.contents;
		if (!contents.isDestroyed()) {
			if (didCommit) contents.navigationHistory.clear();
			else
				contents.once("did-navigate", () => {
					contents.navigationHistory.clear();
				});
		}
		if (!this.tabList.includes(tab)) return;
		for (const listener of [...this.added]) listener(tab);
		this.options.changed();
	}

	/**
	 * A guest whose element's empty page has settled becomes its tab, the
	 * person's: in the strip, in front when made so. One made for a page
	 * (`first`) waits for it (`awaitingFirstPage`) and is handed to Agents
	 * once it comes (`loadFirst`); any other is theirs at once.
	 */
	private adopt(pending: PendingTab, contents: Electron.WebContents): Tab {
		const opener = this.tabList.find((one) => one.id === pending.openerId);
		const tab: Tab = {
			id: pending.id,
			contents,
			partition: pending.partition,
			mux: new DebuggerMux(contents, contents),
			incognito: pending.container !== FULL_SESSION,
			container: pending.container,
			...this.folderOf(pending.container),
			zoom: pending.zoom,
			...(opener === undefined ? {} : { openerId: opener.id }),
		};
		const at =
			pending.at !== undefined
				? Math.min(pending.at, this.tabList.length)
				: opener === undefined
					? this.tabList.length
					: this.tabList.indexOf(opener) + 1;
		this.tabList.splice(at, 0, tab);
		this.wire(tab);
		this.cursor.watch(tab);
		if (pending.activate || this.active === undefined) {
			this.active = tab;
			this.placeOverlay();
		}
		if (pending.first !== undefined) {
			tab.requested = pending.first.url;
			tab.awaitingFirstPage = true;
		} else for (const listener of [...this.added]) listener(tab);
		this.options.changed();
		return tab;
	}

	/**
	 * A popup with features opened its window (rule f): its page is a tab,
	 * beside its opener, in its container, never in front of the strip.
	 */
	private adoptPopup(window: Electron.BrowserWindow, opener: Tab): void {
		const contents = window.webContents;
		const id = this.nextId;
		this.nextId += 1;
		const tab: Tab = {
			id,
			contents,
			partition: opener.partition,
			mux: new DebuggerMux(contents, contents),
			incognito: opener.incognito,
			container: opener.container,
			...this.folderOf(opener.container),
			openerId: opener.id,
			popupWindow: window,
		};
		const at = this.tabList.indexOf(opener);
		this.tabList.splice(at < 0 ? this.tabList.length : at + 1, 0, tab);
		this.wire(tab);
		this.cursor.watch(tab);
		for (const listener of [...this.added]) listener(tab);
		this.options.changed();
	}

	/**
	 * The document started over (reloaded, or its renderer went): every
	 * guest went with it. Each tab is made again, with its id, its place in
	 * the strip and its page; the one in front stays in front.
	 */
	documentRestarted(): void {
		// The new document has drawn nothing yet.
		this.pins.redraw();
		const leaving = this.leaving;
		this.leaving = undefined;
		const front = leaving?.front ?? this.active?.id;
		// A popup's window is not the document's: it stays as it is. A tab
		// whose page has not said it ended yet is made again all the same.
		const live = this.tabList.filter((tab) => tab.popupWindow === undefined);
		const pages = new Map<number, string | undefined>(
			live.map((tab) => [tab.id, shownOrAsked(tab)]),
		);
		for (const tab of live) this.forget(tab);
		for (const tab of leaving?.tabs ?? [])
			pages.set(tab.id, addressOf(tab.committed, tab.requested));
		const strip = leaving?.strip ?? [];
		const rank = (tab: Tab): number => {
			const at = strip.indexOf(tab.id);
			return at < 0 ? strip.length : at;
		};
		const tabs = [...(leaving?.tabs ?? []), ...live].sort(
			(a, b) => rank(a) - rank(b),
		);
		for (const [at, tab] of tabs.entries()) {
			const url = pages.get(tab.id);
			void this.make({
				id: tab.id,
				at,
				container: tab.container,
				activate: tab.id === front,
				...(url === undefined || url === "" ? {} : { url }),
			}).catch((error: unknown) => {
				// Said, not hidden: the tab is not there after the restart.
				console.error(
					`[devhub] browser: a tab was not made again after the document restarted: ${String(error)}`,
				);
			});
		}
	}

	private readonly secretProfiles = new Map<number, BrowserProfile>();

	/** The containers of local folders' pages, each its folder's real path. */
	private readonly localRoots = new Map<number, string>();

	private secretProfile(container: number): BrowserProfile {
		let profile = this.secretProfiles.get(container);
		if (profile === undefined) {
			const root = this.localRoots.get(container);
			profile =
				root === undefined
					? this.options.incognitoProfile(container)
					: this.options.localProfile(root);
			this.secretProfiles.set(container, profile);
		}
		return profile;
	}

	private wire(tab: Tab): void {
		const contents = tab.contents;
		tab.mux.onFileChooser((chooser) => {
			this.chooserOpened(tab, chooser);
		});
		// A chooser is of the page that opened it.
		contents.on("did-navigate", () => {
			if (this.choosers.delete(tab.id)) this.options.changed();
		});
		// A page an Agent operates is a page in front (`agentHold.ts`); a
		// popup comes in operated when its opener is.
		applyHolds(this.tabList, this.operated());
		contents.setWindowOpenHandler((details) => {
			const { url } = details;
			const where = pageNavigable(url);
			if (where === "external") {
				this.handOut(tab, url);
				return { action: "deny" };
			}
			if (where === "never") return { action: "deny" };
			const disposition = popupDisposition(details);
			if (disposition === "window") {
				return {
					action: "allow",
					overrideBrowserWindowOptions: popupWindowOptions(
						this.options.popupParent(),
						details.features,
						tab.mux.agentInputActive() || this.operatorOf(tab) !== undefined,
					),
				};
			}
			// Every other open is a tab of DevHub's own, beside its opener, in
			// the opener's container: in front, or behind for a link opened in
			// the background (middle click, Ctrl or Cmd+click).
			void this.make({
				container: tab.container,
				opener: tab,
				activate: disposition === "tab",
				url,
				options: {
					httpReferrer: {
						url: details.referrer.url,
						policy: details.referrer.policy,
					},
				},
			}).catch((error: unknown) => {
				// Said, not hidden: the link's tab did not open.
				console.error(
					`[devhub] browser: a page's link did not open its tab: ${String(error)}`,
				);
			});
			return { action: "deny" };
		});
		// A popup's window: a tab of this browser, held to the same roads.
		contents.on("did-create-window", (popup) => {
			// One an Agent opened comes without the focus (`popupWindowOptions`).
			if (!popup.isVisible()) popup.showInactive();
			this.adoptPopup(popup, tab);
		});
		// A right click on a link: the menu of the link, native.
		contents.on("context-menu", (_event, params) => {
			const items = linkMenuTemplate(params.linkURL, (url) => {
				void electron.shell.openExternal(url);
			});
			if (items.length === 0) return;
			electron.Menu.buildFromTemplate(items).popup();
		});
		const guard = (event: Electron.Event, url: string): void => {
			const where = this.whereTo(tab.container, url);
			if (where === "go") return;
			event.preventDefault();
			if (where === "external") this.handOut(tab, url);
		};
		contents.on("will-navigate", guard);
		// A frame's too: a launcher page's hidden frame sent to `slack:` is
		// the same link out of the page, asked as the page's own is.
		contents.on("will-frame-navigate", (details) => {
			const where = this.whereTo(tab.container, details.url);
			if (where === "go") return;
			details.preventDefault();
			if (where === "external") this.handOut(tab, details.url);
		});
		contents.on("will-redirect", guard);
		for (const event of [
			"page-title-updated",
			"did-start-loading",
			"did-stop-loading",
			"did-navigate",
			"did-navigate-in-page",
		] as const) {
			contents.on(event as "did-stop-loading", () => {
				// The pins are of the page shown: another page has none
				// until it is measured (`commentPins.ts`).
				if (tab === this.active) this.pins.sync();
				this.options.changed();
			});
		}
		// Ctrl and the wheel (and a pinch): Electron only says so, and the
		// zoom is DevHub's to make (`zoom.ts`).
		contents.on("zoom-changed", (_event, direction) => {
			this.options.zoomStep(tab, direction);
		});
		contents.on("before-input-event", (event, input) => {
			// An Agent's keys arrive here too, by the page's own input
			// (`guestCommands.ts`): its Input commands in flight say which they
			// are, and they are neither the person's chords nor the person.
			if (tab.mux.agentInputActive()) return;
			// An operated page takes none of the person's keys: they do
			// nothing there and hand nothing over (`control.ts`). DevHub's
			// chords were the router's already (`keyboard.ts`).
			if (this.operatorOf(tab) !== undefined) {
				event.preventDefault();
				return;
			}
			this.options.keys(tab, event, input);
			if (
				isKeyInteraction(input) &&
				!(event as { defaultPrevented?: boolean }).defaultPrevented
			) {
				this.options.personInput(tab, false);
			}
		});
		// The person's pointer moving over the page: the Agent's cursor goes
		// (it is drawn over the page and takes no input, so the page hears
		// every move and press). Chromium sends a move when content changes
		// under a pointer at rest, at the last place it knows — the Agent's
		// own last move, after one — so only one that moved from there is
		// the person's.
		let rest: { x: number; y: number } | undefined;
		contents.on("input-event", (_event, input) => {
			if (input.type === "mouseMove") {
				const at = input as Electron.MouseInputEvent;
				if (tab.mux.agentInputActive()) {
					rest = { x: at.x, y: at.y };
					return;
				}
				const moved =
					rest !== undefined && Math.hypot(at.x - rest.x, at.y - rest.y) > 3;
				rest = { x: at.x, y: at.y };
				if (moved && tab === this.active) this.cursor.personMoved();
				return;
			}
			// The mouse's side buttons, where a browser acts on them: at the
			// release. Chromium gives them to the page and does nothing more
			// in a webview (measured), and no other layer hears a press over
			// a page (`shell/historyButtons.ts` is the document's own).
			const side =
				input.type === "mouseUp"
					? sideButtonDirection((input as { button?: string }).button)
					: undefined;
			if (side !== undefined && !tab.mux.agentInputActive()) {
				this.options.history(tab, side);
				return;
			}
			// The person's act only: a press or a scroll that moves, as for
			// every surface (`isPointerInteraction`) — not a hover, nor fingers
			// resting on a trackpad. The Agent's own presses arrive here too;
			// its Input commands in flight say which they are.
			if (!isPointerInteraction(input)) return;
			if (tab.mux.agentInputActive()) return;
			// An operated page is under its pane's guard, which takes the
			// person's pointer (`OperatedGuard`, `BrowserPage.tsx`).
			if (this.operatorOf(tab) !== undefined) return;
			this.options.personInput(tab, input.type === "mouseDown");
		});
		contents.on("did-navigate", (_event, url) => {
			tab.committed = url;
			delete tab.awaitingFirstPage;
			// A blank tab's first page takes the blank one's place in its
			// history, however it was asked for (an address typed, an Agent,
			// a script): Back from it does not show the empty page again.
			const history = contents.navigationHistory;
			if (
				history.getActiveIndex() === 1 &&
				history.getEntryAtIndex(0)?.url === "about:blank"
			)
				history.removeEntryAtIndex(0);
		});
		contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
			if (isMainFrame) tab.committed = url;
		});
		// The page ended. A popup's window closed (an OAuth popup's
		// `window.close()`): its tab goes. A webview's tab that closed
		// (`closeTab`, its page's own `window.close()` included, which the
		// document reports) has already gone. One still in the strip went
		// with the document: it leaves the strip now — nothing reads a page
		// that has ended — and is made again when the document starts over
		// (`documentRestarted`).
		contents.on("destroyed", () => {
			if (tab.popupWindow === undefined && this.tabList.includes(tab)) {
				this.leaving ??= {
					strip: this.tabList.map((one) => one.id),
					front: this.active?.id,
					tabs: [],
				};
				this.leaving.tabs.push(tab);
			}
			this.forget(tab);
		});
		// Why the page shows nothing, said rather than left white
		// (`BrowserTab.problem`). A navigation starting clears it: the
		// reload, an address typed, a link.
		contents.on("did-start-navigation", (details) => {
			if (!details.isMainFrame || details.isSameDocument) return;
			this.setProblem(tab, undefined);
			// The page it goes to is drawn at its site's zoom: said as the
			// navigation starts, so the element has it by the time the new
			// document draws (a link to another site; `load` says it first).
			// Not the element's own empty page, which is no site's.
			if (details.url !== "about:blank") this.zoomTo(tab, details.url);
		});
		contents.on("did-fail-load", (_event, code, error, url, isMainFrame) => {
			// -3 is ERR_ABORTED: a load superseded by another, stopped by
			// the person, or turned into a download. Nothing failed.
			if (!isMainFrame || code === -3) return;
			this.setProblem(tab, { kind: "failed", url, code, error });
		});
		contents.on("render-process-gone", (_event, details) => {
			console.error(
				`[devhub] browser: tab ${String(tab.id)}'s page went (${details.reason}, exit code ${String(details.exitCode)}).`,
			);
			tab.mux.pageGone(details.reason);
			this.setProblem(tab, { kind: "crashed", reason: details.reason });
		});
	}

	/**
	 * Where a page in `container` may go (`pageNavigable`). A local folder's
	 * page goes to another of its files as a page goes anywhere: what its
	 * profile serves is held to the folder there (`localFiles.ts`), and
	 * every other profile serves no file at all.
	 */
	private whereTo(container: number, url: string): "go" | "external" | "never" {
		return this.localRoots.has(container) && /^file:/iu.test(url)
			? "go"
			: pageNavigable(url);
	}

	/**
	 * `tab`'s page goes outside DevHub (`mailto:`, an app's scheme): the one
	 * road for every such navigation, a link, a redirect, a `window.open`.
	 * Asked of the person; refused, unasked, while an Agent follows the page.
	 * A tab made for a page that never came — its only navigation went
	 * outside, as a `target=_blank` link redirected to `slack:` does — has
	 * nothing to show: it closes whatever the answer, before the question,
	 * which is then asked in the tab left in front (a blank one only when
	 * none is left, `BrowserHost.askExternal`).
	 */
	/**
	 * `contents`' page goes to `url`, another app's, by a road no guard of
	 * its tab heard (Chromium's own launch, `handlePermissions`): handed out
	 * as its tab's every other link out is. False when `contents` is no tab
	 * of this browser's.
	 */
	leave(contents: Electron.WebContents, url: string): boolean {
		const tab = this.tabList.find((one) => one.contents === contents);
		if (tab === undefined) return false;
		if (pageNavigable(url) === "external") this.handOut(tab, url);
		else
			console.error(
				`[devhub] browser: Chromium asked to open ${url} outside; it is never opened from a page`,
			);
		return true;
	}

	private handOut(tab: Tab, url: string): void {
		// A navigation heard twice (`will-navigate`, `will-frame-navigate`)
		// after its tab closed for the first: handed out already.
		if (!this.tabList.includes(tab)) return;
		const operated = this.operatorOf(tab) !== undefined;
		if (tab.awaitingFirstPage === true) this.closeTab(tab.id);
		if (!operated) this.options.external(url);
	}

	/**
	 * Draw a tab's document at `factor` now: the person zoomed its site. A
	 * popup's window is drawn at 100 % (`zoom.ts`).
	 */
	setZoom(tab: BrowserTab, factor: number): void {
		const own = this.tabList.find((one) => one.id === tab.id);
		if (own === undefined || own.popupWindow !== undefined) return;
		if (tab.zoom === factor) return;
		tab.zoom = factor;
		this.options.changed();
	}

	/** The zoom of `tab`'s page at `url`, its element's from now on. */
	private zoomTo(tab: Tab, url: string): void {
		if (tab.popupWindow !== undefined || tab.contents.isDestroyed()) return;
		this.setZoom(
			tab,
			this.options.zoomFor(
				{ container: tab.container, session: tab.contents.session },
				url,
			),
		);
	}

	private setProblem(tab: Tab, problem: Tab["problem"]): void {
		if (tab.problem === undefined && problem === undefined) return;
		if (problem === undefined) delete tab.problem;
		else tab.problem = problem;
		if (tab === this.active) this.placeOverlay();
		this.options.changed();
	}

	activate(id: number): void {
		const tab = this.tabList.find((one) => one.id === id);
		// A popup's window is never in the page's place.
		if (
			tab === undefined ||
			tab === this.active ||
			tab.popupWindow !== undefined
		)
			return;
		this.active = tab;
		this.placeOverlay();
		this.options.changed();
	}

	/**
	 * What is drawn over the page follows the tab whose page is shown, and
	 * whether the browser's page is on screen: called as either changes.
	 */
	placeOverlay(): void {
		const shown = this.pageShown();
		const onScreen = shown !== undefined && this.options.onScreen();
		this.cursor.place(shown, onScreen);
		this.pins.place(shown, onScreen);
	}

	/**
	 * Close a tab: it leaves the strip, and the document takes its webview
	 * out, which ends its page.
	 */
	closeTab(id: number): void {
		const tab = this.tabList.find((one) => one.id === id);
		if (tab === undefined) return;
		const session = tab.contents.isDestroyed()
			? undefined
			: tab.contents.session;
		this.forget(tab);
		if (tab.popupWindow !== undefined && !tab.popupWindow.isDestroyed())
			tab.popupWindow.destroy();
		// A secret container goes with its last tab: nothing of it is kept.
		if (
			tab.incognito &&
			session !== undefined &&
			!this.tabList.some((one) => one.container === tab.container) &&
			!this.pending.some((one) => one.container === tab.container)
		) {
			this.secretProfiles.delete(tab.container);
			this.localRoots.delete(tab.container);
			this.owned.delete(tab.container);
			void session.clearStorageData().catch(() => undefined);
			void session.clearCache().catch(() => undefined);
		}
	}

	/**
	 * A tab is gone — closed by the person or an Agent, or its page closed
	 * itself. The tab beside it comes in front.
	 */
	private forget(tab: Tab): void {
		const index = this.tabList.indexOf(tab);
		if (index < 0) return;
		this.tabList.splice(index, 1);
		this.cursor.forget(tab);
		this.pins.forget(tab);
		this.choosers.delete(tab.id);
		tab.mux.dispose();
		applyHolds(this.tabList, this.operated(), [tab]);
		const wasActive = this.active === tab;
		if (wasActive) {
			// The tab beside it: the next one, else the one before (a popup's
			// window is never in the page's place).
			const page = (one: Tab): boolean => one.popupWindow === undefined;
			this.active =
				this.tabList.slice(index).find(page) ??
				this.tabList.slice(0, index).findLast(page);
			this.placeOverlay();
		}
		for (const listener of [...this.closed]) listener(tab);
		this.options.changed();
	}

	/** End every tab: its Workspace was closed. */
	dispose(): void {
		this.control.switchOff();
		for (const one of this.pending.splice(0))
			one.failed(new Error(`タブ ${String(one.id)} のブラウザは閉じた。`));
		this.leaving = undefined;
		for (const tab of [...this.tabList]) this.closeTab(tab.id);
		this.cursor.dispose();
		this.pins.dispose();
	}

	/** Move a tab to `index` in the strip: the person's drag, or the keys. */
	move(id: number, index: number): void {
		const from = this.tabList.findIndex((one) => one.id === id);
		if (from < 0) return;
		const [tab] = this.tabList.splice(from, 1);
		this.tabList.splice(
			Math.max(0, Math.min(index, this.tabList.length)),
			0,
			tab!,
		);
		this.options.changed();
	}

	/**
	 * The tab whose page is in the area's place: the one in front, unless
	 * its page has a problem to say instead (the pane's own page says what
	 * happened, with a reload, where the page would be).
	 */
	pageShown(): Tab | undefined {
		const tab = this.active;
		return tab === undefined || tab.problem !== undefined ? undefined : tab;
	}

	downloads(): readonly BrowserDownload[] {
		return this.downloadList;
	}

	/**
	 * Whether what a tab's page does now is an Agent's doing: an Agent
	 * operates it, or the tab is in an Agent's container. Its download is
	 * saved in the Workspace's folder, and its file chooser held for the
	 * Agent.
	 */
	agentActs(tab: BrowserTab): boolean {
		return tab.owner !== undefined || this.operatorOf(tab) !== undefined;
	}

	/** A download of one of this browser's tabs, followed until it ends. */
	trackDownload(
		item: Electron.DownloadItem,
		path: string,
		agent: boolean,
		failure?: string,
	): void {
		const id = this.nextDownload;
		this.nextDownload += 1;
		const update = (): void => {
			const state = item.getState();
			const entry: BrowserDownload = {
				id,
				url: item.getURL(),
				path,
				state,
				received: item.getReceivedBytes(),
				total: item.getTotalBytes(),
				agent,
				...(failure === undefined ? {} : { failure }),
			};
			const index = this.downloadList.findIndex((one) => one.id === id);
			if (index < 0) this.downloadList.push(entry);
			else this.downloadList[index] = entry;
			if (this.downloadList.length > 20) this.downloadList.shift();
			this.options.changed();
		};
		update();
		item.on("updated", update);
		item.once("done", update);
	}

	/**
	 * A page opened a file chooser while an Agent had it, and Chromium showed
	 * no dialog (`DebuggerMux.onFileChooser`). Opened by an Agent's act, it
	 * is held for the Agent, who names the file (`sendFiles`); opened by the
	 * person's own click, they get DevHub's open dialog, as they would
	 * Chromium's.
	 */
	private chooserOpened(tab: Tab, chooser: BrowserFileChooser): void {
		if (this.agentActs(tab)) {
			this.choosers.set(tab.id, chooser);
			this.options.changed();
			return;
		}
		this.options.files.personChooses(tab, chooser);
	}

	fileChooser(tab: BrowserTab): BrowserFileChooser | undefined {
		return this.choosers.get(tab.id);
	}

	sendFiles(): Promise<readonly string[]> {
		return Promise.reject(
			new Error("ファイルを送れるのは、エージェントから見たブラウザだけ。"),
		);
	}

	/**
	 * Agent `agent` sends files to a tab's input, or to the chooser its page
	 * holds open: as the person allows (`BrowserFilePorts.approve`), then set
	 * by DevHub itself — no Agent's command sets an input's files
	 * (`policy.ts`).
	 */
	async sendFilesAs(
		agent: { readonly id: string; readonly label: string },
		tab: BrowserTab,
		request: FileRequest,
	): Promise<readonly string[]> {
		const chooser =
			request.node === undefined ? this.choosers.get(tab.id) : undefined;
		if (request.node === undefined && chooser === undefined)
			throw new Error(
				"このタブで開いているファイル選択はない。先にページのアップロードのボタンを押す (ファイル選択は開いたまま待つ) か、入力欄の --ref を渡す。",
			);
		const files = await this.options.files.approve({
			agent,
			tab,
			paths: request.paths,
			multiple: chooser?.multiple ?? true,
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
		await tab.mux.devhub(
			"DOM.setFileInputFiles",
			{
				files,
				...(chooser === undefined
					? request.node
					: { backendNodeId: chooser.backendNodeId }),
			},
			chooser?.sessionId ?? request.sessionId,
		);
		if (
			chooser !== undefined &&
			this.choosers.get(tab.id) === chooser &&
			this.choosers.delete(tab.id)
		)
			this.options.changed();
		return files;
	}

	cookies(): Promise<readonly Electron.Cookie[]> {
		return this.options.profile.session.cookies.get({});
	}

	async setCookies(
		cookies: readonly Electron.CookiesSetDetails[],
	): Promise<void> {
		for (const cookie of cookies)
			await this.options.profile.session.cookies.set(cookie);
	}

	async clearCookies(): Promise<void> {
		await this.options.profile.session.clearStorageData({
			storages: ["cookies"],
		});
	}
}

/**
 * A Workspace's browser as one of its Agents sees it: its own containers'
 * tabs, and no other Agent's nor the person's secret ones. An Agent makes,
 * lists and drives containers in its own namespace only (`<agent>:<name>`:
 * several, for signing in as several accounts); a tab it opens goes in one
 * of them. A folder's local files' container is the Workspace's Agents' as
 * the folder is. The full-session container (the kept profile, the
 * person's real sign-ins) is in reach only in Full: otherwise its
 * tabs are not listed, in front, opened or closed, and its cookies are not
 * read or written. The person's own roads (the pane, the keys) use the
 * browser itself and are never held back.
 */
export class AgentBrowser implements WorkspaceBrowser {
	constructor(
		private readonly browser: WorkspaceBrowserImpl,
		private readonly fullAccess: () => boolean,
		/** The Agent: its id, and how the Sidebar names it. */
		private readonly agent: { readonly id: string; readonly label: string },
	) {}

	get workspaceId(): string {
		return this.browser.workspaceId;
	}
	get control(): BrowserControl {
		return this.browser.control;
	}
	get audit(): AuditLog {
		return this.browser.audit;
	}

	private visible(tab: BrowserTab): boolean {
		// Its first page still loading: the person's, no Agent's yet.
		if (!this.browser.handedOut(tab)) return false;
		if (tab.container === FULL_SESSION) return this.fullAccess();
		return (
			tab.folder !== undefined ||
			this.browser.ownerOf(tab.container) === this.agent.id
		);
	}

	tabs(): readonly BrowserTab[] {
		return this.browser.tabs().filter((tab) => this.visible(tab));
	}

	activeTab(): BrowserTab | undefined {
		const front = this.browser.activeTab();
		return front !== undefined && this.visible(front) ? front : undefined;
	}

	/**
	 * The container a name of the Agent's says: `full` the full session (Full
	 * Access only), else its own of that name, made when it has none. A name
	 * with an owner (`<owner>:<name>`) must be its own.
	 */
	private containerOf(named: string): number {
		if (named === FULL_SESSION_NAME) {
			if (!this.fullAccess())
				throw new Error(
					"Full Session を使うには、ブラウザのモードが Full である必要がある。マスターがブラウザのペインで、ステータスバーから Full を選ぶ。",
				);
			return FULL_SESSION;
		}
		const at = named.lastIndexOf(":");
		if (at >= 0 && named.slice(0, at) !== this.agent.label)
			throw new Error(
				`${named} はあなたのコンテナではない。使えるのは自分のコンテナだけ (${this.agent.label}:<name>、または名前だけ)。`,
			);
		const name = named.slice(at + 1);
		if (!CONTAINER_NAME.test(name) || name === FULL_SESSION_NAME)
			throw new Error(
				"コンテナの名前に使えるのは、英字・数字・'.'・'_'・'-' の 32 文字まで。",
			);
		return this.browser.containerNamed(this.agent, name);
	}

	async openTab(
		url: string,
		options: {
			readonly activate?: boolean;
			readonly incognito?: boolean;
			readonly container?: number;
			readonly named?: string;
		} = {},
	): Promise<BrowserTab> {
		const front = this.activeTab();
		// The one named; a fresh one of its own for `incognito`; else where
		// its tab in front is; else the full session in Full, and its
		// own first container without.
		const container =
			options.named !== undefined
				? this.containerOf(options.named)
				: options.incognito === true
					? this.browser.containerNamed(
							this.agent,
							this.browser.freeName(this.agent.id),
						)
					: front !== undefined && front.folder === undefined
						? front.container
						: this.fullAccess()
							? FULL_SESSION
							: this.browser.containerNamed(this.agent, "1");
		return this.browser.openTab(url, {
			...(options.activate === undefined ? {} : { activate: options.activate }),
			container,
		});
	}

	activate(id: number): void {
		if (this.owns(id)) this.browser.activate(id);
	}

	closeTab(id: number): void {
		if (this.owns(id)) this.browser.closeTab(id);
	}

	private owns(id: number): boolean {
		return this.tabs().some((tab) => tab.id === id);
	}

	onTabAdded(listener: (tab: BrowserTab) => void): () => void {
		return this.browser.onTabAdded((tab) => {
			if (this.visible(tab)) listener(tab);
		});
	}

	onTabClosed(listener: (tab: BrowserTab) => void): () => void {
		return this.browser.onTabClosed((tab) => {
			if (this.visible(tab)) listener(tab);
		});
	}

	/** The downloads of Agents' acts: the person's own are no Agent's business. */
	downloads(): readonly BrowserDownload[] {
		return this.browser.downloads().filter((one) => one.agent);
	}

	fileChooser(tab: BrowserTab): BrowserFileChooser | undefined {
		return this.visible(tab) ? this.browser.fileChooser(tab) : undefined;
	}

	sendFiles(tab: BrowserTab, request: FileRequest): Promise<readonly string[]> {
		if (!this.visible(tab))
			return Promise.reject(new Error("そのタブはあなたのものではない。"));
		return this.browser.sendFilesAs(this.agent, tab, request);
	}

	cookies(): Promise<readonly Electron.Cookie[]> {
		return this.fullAccess() ? this.browser.cookies() : Promise.resolve([]);
	}

	async setCookies(
		cookies: readonly Electron.CookiesSetDetails[],
	): Promise<void> {
		if (this.fullAccess()) await this.browser.setCookies(cookies);
	}

	async clearCookies(): Promise<void> {
		if (this.fullAccess()) await this.browser.clearCookies();
	}

	/** This Agent acts on `tab`: it operates the page until its turn ends. */
	touch(tab: BrowserTab, agentId: string): void {
		this.browser.touch(tab, agentId);
	}
}

/**
 * A tab's page: the one it shows, or the one it was sent to while its
 * element's own empty page still stands (before Chromium commits the load).
 */
function shownOrAsked(tab: Tab): string {
	return addressOf(tab.contents.getURL(), tab.requested) ?? "";
}

/** The page shown, or the one asked for while the element's empty page stands. */
function addressOf(
	shown: string | undefined,
	requested: string | undefined,
): string | undefined {
	return shown === undefined || shown === "" || shown === "about:blank"
		? (requested ?? shown)
		: shown;
}
