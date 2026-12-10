/**
 * One Workspace's browser: its tabs, each a `WebContentsView` in DevHub's
 * profile (or an incognito one of its own), which tab is in front, its
 * control (who has it) and its log (`docs/browser.md`). Shared by the
 * Workspace's Agents, as its terminal is.
 *
 * A tab's page runs sandboxed and isolated, and has no DevHub channel but
 * its zoom: it is somebody else's document. Its one preload
 * (`pagePreload.cts`) sets the zoom DevHub keeps for the tab's Workspace and
 * site and gives the page nothing; DevHub answers it on the tab's own
 * `webContents.ipc`, never on `ipcMain` (`zoom.ts`). It is never throttled in the
 * background (`backgroundThrottling: false`, which also keeps Chromium from
 * marking a page hidden): an Agent drives a tab the person is not looking at
 * — another tab, the terminal's tab, another Workspace — and a page whose
 * timers or `requestAnimationFrame` stopped, or a screenshot of a page that
 * is not painted, is a page that does not do what it says.
 *
 * A tab lives in a container. Container 0 is the full session (DevHub's kept
 * profile). Containers 1, 2, 3 … are secret: each an in-memory profile of its
 * own (not `persist:`), shared by every tab in it and by their popups; its
 * cookies and storage are cleared when the last tab in it closes, and its
 * number is free again. Which kinds are on is `allowed()` (`[browser]` in the
 * settings, the full session per Workspace).
 *
 * A popup — `window.open`, a `target=_blank` link — opens as a tab of the
 * same browser, beside its opener. Through `createWindow`, so the popup is
 * the very web contents Chromium made for it and keeps `window.opener` (an
 * OAuth popup posts its result back to it; measured on this Electron).
 * Never a native window: one would be outside the window's one layout.
 */

import { AuditLog } from "./audit.js";
import { AgentCursor } from "./agentCursor.js";
import { CommentPins } from "./commentPins.js";
import { BrowserControl } from "./control.js";
import { DebuggerMux } from "./debuggerMux.js";
import { pageNavigable } from "./session.js";
import { linkTabAction } from "./tabReuse.js";
import type { BrowserDownload, BrowserTab, WorkspaceBrowser } from "./types.js";
import { BROWSER_ZOOM_CHANNEL, type BrowserZoomStep } from "./zoom.js";
import { electron } from "../electron.js";
import { fileURLToPath } from "node:url";

/** Every tab's preload: its zoom, and nothing else. Beside this module, as tsgo emits it. */
const PAGE_PRELOAD = fileURLToPath(new URL("pagePreload.cjs", import.meta.url));

export interface WorkspaceBrowserOptions {
	readonly workspaceId: string;
	readonly session: Electron.Session;
	/** The in-memory profile of secret container `container` (1, 2, 3 …). */
	incognitoSession(container: number): Electron.Session;
	readonly audit: AuditLog;
	/** Whether Agents' access is on (the mode is not OFF) as this browser is made. */
	readonly agentsOn: boolean;
	/**
	 * The window a tab that is not on screen is parked in, so that it goes on
	 * painting (`park`). Absent: none yet.
	 */
	parkIn(): Electron.BaseWindow | undefined;
	/** Something the pane draws moved: a tab, a title, a load, who has it. */
	changed(): void;
	/**
	 * What is in the page's place changed — another tab came in front, or
	 * the one in front failed, crashed or recovered: lay the window out
	 * again (`ShellWindow.layout`), which places the tab in front through
	 * `place` and puts the keys where they now belong. The window's layout
	 * is the one road onto the screen, so the stacking of every child
	 * stays its own.
	 */
	relayout(): void;
	/**
	 * A page asked to leave the web for another scheme (`mailto:`, an app's):
	 * ask the person, and open it in the system when they say yes. Refused
	 * outright while an Agent is driving.
	 */
	external(tab: BrowserTab, url: string): void;
	/** Keys the pane answers itself, on a tab's page (`browserKeys.ts`). */
	keys(tab: BrowserTab, event: Electron.Event, input: Electron.Input): void;
	/** A press or a key of the person's in a tab's page. */
	personInput(tab: BrowserTab): void;
	/**
	 * The factor a document of the tab is drawn at, as it starts: its
	 * Workspace's (or its secret container's) for the site of `url`
	 * (`zoom.ts`).
	 */
	zoomFor(tab: BrowserTab, url: string): number;
	/** The person asked the page to zoom: Ctrl and the wheel, or a pinch. */
	zoomStep(tab: BrowserTab, step: BrowserZoomStep): void;
}

export const FULL_SESSION = 0;

interface Tab extends BrowserTab {
	readonly view: Electron.WebContentsView;
	/**
	 * The address DevHub last sent it to, for the time before Chromium says
	 * (`getURL` is "" until a navigation is under way): a second click on a
	 * link finds the tab the first one opened (`tabReuse.ts`).
	 */
	requested?: string;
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

export class WorkspaceBrowserImpl implements WorkspaceBrowser {
	readonly workspaceId: string;
	readonly control: BrowserControl;
	readonly audit: AuditLog;
	private readonly options: WorkspaceBrowserOptions;
	private readonly tabList: Tab[] = [];
	private active: Tab | undefined;
	private nextId = 1;
	private readonly added = new Set<(tab: BrowserTab) => void>();
	private readonly closed = new Set<(tab: BrowserTab) => void>();
	private readonly downloadList: BrowserDownload[] = [];
	private nextDownload = 1;
	/** The window the tab in front is laid into, while it is laid into one. */
	private placedIn: Electron.BaseWindow | undefined;

	constructor(options: WorkspaceBrowserOptions) {
		this.workspaceId = options.workspaceId;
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
			driving: () => {
				const state = this.control.state();
				return !state.off && state.holder === "agent" && state.driving;
			},
		});
	}

	/** Where an Agent looks and acts in the tab in front (`agentCursor.ts`). */
	readonly cursor: AgentCursor;
	/** The person's comments, drawn over the tab in front (`commentPins.ts`). */
	readonly pins = new CommentPins();

	setActor(tab: BrowserTab, agentId: string | undefined): void {
		if (tab.actor === agentId) return;
		tab.actor = agentId;
		this.options.changed();
	}

	tabs(): readonly BrowserTab[] {
		return this.tabList;
	}

	activeTab(): BrowserTab | undefined {
		return this.active;
	}

	/** The view of the tab in front, for the window's layout. */
	activeView(): Electron.WebContentsView | undefined {
		return this.active?.view;
	}

	onTabAdded(listener: (tab: BrowserTab) => void): () => void {
		this.added.add(listener);
		return () => this.added.delete(listener);
	}

	onTabClosed(listener: (tab: BrowserTab) => void): () => void {
		this.closed.add(listener);
		return () => this.closed.delete(listener);
	}

	async openTab(
		url: string,
		options: {
			readonly activate?: boolean;
			readonly incognito?: boolean;
			readonly container?: number;
			readonly actor?: string;
		} = {},
	): Promise<BrowserTab> {
		const tab = this.adopt(
			undefined,
			undefined,
			options.activate !== false,
			this.containerFor(options),
		);
		if (options.actor !== undefined) tab.actor = options.actor;
		tab.requested = url;
		await tab.contents.loadURL(url).catch(() => {
			// A page that fails to load is still a tab. Electron shows no
			// error page of Chromium's — the document is left empty and
			// white — so the failure is the tab's `problem`, which the pane
			// draws with a reload (`did-fail-load`, in `wire`).
		});
		return tab;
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
			this.tabList
				.filter((tab) => !tab.contents.isDestroyed())
				.map((tab) => ({
					id: tab.id,
					container: tab.container,
					url: tab.contents.getURL() || (tab.requested ?? ""),
				})),
			this.active?.id,
			url,
			container,
		);
		if (action.kind === "open") return this.openTab(url, { container });
		const tab = this.tabList.find((one) => one.id === action.id)!;
		this.activate(tab.id);
		if (action.navigate !== undefined) {
			tab.requested = action.navigate;
			void tab.contents.loadURL(action.navigate).catch(() => undefined);
		} else if (tab.problem !== undefined || url.startsWith("file:"))
			// A local file is shown as it is now: the Agent that wrote it may
			// have written it again since.
			tab.contents.reload();
		return tab;
	}

	/** The smallest secret container number no tab is in. */
	freeContainer(): number {
		const used = new Set(this.tabList.map((one) => one.container));
		let n = 1;
		while (used.has(n)) n += 1;
		return n;
	}

	/**
	 * The container a new tab goes in: the one named, a fresh secret one for
	 * `incognito`, else the one the tab in front is in, else the full session.
	 * The person may open any of them; an Agent's view (`AgentBrowser`) holds
	 * back the full session unless the mode is Full Access.
	 */
	private containerFor(options: {
		readonly incognito?: boolean;
		readonly container?: number;
	}): number {
		if (options.container !== undefined) {
			if (!Number.isInteger(options.container) || options.container < 0)
				throw new Error("A container is 0 (the full session) or 1, 2, 3 ….");
			return options.container;
		}
		if (options.incognito === true) return this.freeContainer();
		return this.active?.container ?? FULL_SESSION;
	}

	/**
	 * Make a tab: a new view, or the one Chromium made for a popup
	 * (`webContents` given, from `createWindow`).
	 */
	private adopt(
		webContents: Electron.WebContents | undefined,
		opener: Tab | undefined,
		activate: boolean,
		container?: number,
	): Tab {
		const kept = container ?? opener?.container ?? FULL_SESSION;
		const session =
			kept === FULL_SESSION ? this.options.session : this.secretSession(kept);
		const view = new electron.WebContentsView({
			...(webContents === undefined ? {} : { webContents }),
			webPreferences: {
				session,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				backgroundThrottling: false,
				focusOnNavigation: false,
				spellcheck: false,
				preload: PAGE_PRELOAD,
			},
		});
		const contents = view.webContents;
		const tab: Tab = {
			id: this.nextId,
			contents,
			view,
			mux: new DebuggerMux(contents),
			incognito: kept !== FULL_SESSION,
			container: kept,
			...(opener === undefined ? {} : { openerId: opener.id }),
		};
		this.nextId += 1;
		const at =
			opener === undefined
				? this.tabList.length
				: this.tabList.indexOf(opener) + 1;
		this.tabList.splice(at, 0, tab);
		this.wire(tab);
		this.cursor.watch(tab);
		this.park(tab);
		if (activate || this.active === undefined) this.activate(tab.id);
		for (const listener of [...this.added]) listener(tab);
		this.options.changed();
		return tab;
	}

	private readonly secretSessions = new Map<number, Electron.Session>();

	private secretSession(container: number): Electron.Session {
		let session = this.secretSessions.get(container);
		if (session === undefined) {
			session = this.options.incognitoSession(container);
			this.secretSessions.set(container, session);
		}
		return session;
	}

	private wire(tab: Tab): void {
		const contents = tab.contents;
		contents.setWindowOpenHandler((details) => {
			const { url } = details;
			const where = pageNavigable(url);
			if (where === "external") {
				this.options.external(tab, url);
				return { action: "deny" };
			}
			if (where === "never") return { action: "deny" };
			// A link opened in a background tab (middle click, Ctrl or
			// Cmd+click) comes with no page made by Chromium (no
			// `webContents` in `createWindow`'s options): a view made for it
			// stayed blank and never painted. It is a tab of DevHub's own,
			// beside its opener, in the opener's container, not in front.
			if (details.disposition === "background-tab") {
				const made = this.adopt(undefined, tab, false);
				made.requested = url;
				void made.contents
					.loadURL(url, {
						httpReferrer: {
							url: details.referrer.url,
							policy: details.referrer.policy,
						},
					})
					.catch(() => {
						// A failed load is the tab's `problem` (`did-fail-load`).
					});
				return { action: "deny" };
			}
			return {
				action: "allow",
				createWindow: (options) => {
					const popup = this.adopt(
						(options as { webContents?: Electron.WebContents }).webContents,
						tab,
						true,
					);
					return popup.contents;
				},
			};
		});
		// A right click on a link: the menu of the link, native (the page is a
		// view, and a box drawn in it would be clipped by it).
		contents.on("context-menu", (_event, params) => {
			const items = linkMenuTemplate(params.linkURL, (url) => {
				void electron.shell.openExternal(url);
			});
			if (items.length === 0) return;
			electron.Menu.buildFromTemplate(items).popup();
		});
		const guard = (event: Electron.Event, url: string): void => {
			const where = pageNavigable(url);
			if (where === "go") return;
			event.preventDefault();
			if (where === "external") this.options.external(tab, url);
		};
		contents.on("will-navigate", guard);
		contents.on("will-frame-navigate", (details) => {
			const where = pageNavigable(details.url);
			if (where === "go") return;
			details.preventDefault();
			if (where === "external" && details.isMainFrame)
				this.options.external(tab, details.url);
		});
		contents.on("will-redirect", guard);
		for (const event of [
			"page-title-updated",
			"did-start-loading",
			"did-stop-loading",
			"did-navigate",
			"did-navigate-in-page",
		] as const) {
			contents.on(event as "did-stop-loading", () => this.options.changed());
		}
		// The zoom of each document, asked by the preload as it starts. Only
		// the main frame's preload runs, and only its question is answered.
		contents.ipc.on(BROWSER_ZOOM_CHANNEL, (event) => {
			const frame = event.senderFrame;
			const main = frame !== null && frame === contents.mainFrame;
			const factor = main ? this.options.zoomFor(tab, frame.url) : 1;
			tab.zoom = factor;
			event.returnValue = factor;
		});
		// Ctrl and the wheel (and a pinch): Electron only says so, and the
		// zoom is DevHub's to make (`zoom.ts`).
		contents.on("zoom-changed", (_event, direction) => {
			this.options.zoomStep(tab, direction);
		});
		contents.on("before-input-event", (event, input) => {
			this.options.keys(tab, event, input);
			if (
				input.type === "keyDown" &&
				!(event as { defaultPrevented?: boolean }).defaultPrevented
			) {
				// Chromium never raises this for a key an Agent sends through
				// the debugger: a key here is the person's.
				this.options.personInput(tab);
			}
		});
		// The person's pointer moving over the page: the Agent's cursor goes
		// (it is drawn over the page and takes no input, so the page hears
		// every move and press). Chromium sends a move when content changes
		// under a pointer at rest, so only one that moved is the person's.
		let rest: { x: number; y: number } | undefined;
		contents.on("input-event", (_event, input) => {
			if (input.type === "mouseMove") {
				if (tab.mux.agentInputActive()) return;
				const at = input as Electron.MouseInputEvent;
				const moved =
					rest !== undefined && Math.hypot(at.x - rest.x, at.y - rest.y) > 3;
				rest = { x: at.x, y: at.y };
				if (moved && tab === this.active) this.cursor.personMoved();
				return;
			}
			if (input.type !== "mouseDown" && input.type !== "mouseWheel") return;
			// The Agent's own presses arrive here too; its Input commands in
			// flight say which they are.
			if (tab.mux.agentInputActive()) return;
			this.options.personInput(tab);
		});
		contents.on("destroyed", () => this.forget(tab, "ended"));
		// Why the page shows nothing, said rather than left white
		// (`BrowserTab.problem`). A navigation starting clears it: the
		// reload, an address typed, a link.
		contents.on("did-start-navigation", (details) => {
			if (!details.isMainFrame || details.isSameDocument) return;
			this.setProblem(tab, undefined);
		});
		contents.on("did-fail-load", (_event, code, error, url, isMainFrame) => {
			// -3 is ERR_ABORTED: a load superseded by another, stopped by
			// the person, or turned into a download. Nothing failed.
			if (!isMainFrame || code === -3) return;
			this.setProblem(tab, { kind: "failed", url, code, error });
		});
		contents.on("render-process-gone", (_event, details) => {
			this.setProblem(tab, { kind: "crashed", reason: details.reason });
		});
	}

	/** Draw a tab's document at `factor` now (its preload sets it): the person zoomed its site. */
	setZoom(tab: BrowserTab, factor: number): void {
		if (tab.contents.isDestroyed()) return;
		tab.zoom = factor;
		tab.contents.send(BROWSER_ZOOM_CHANNEL, factor);
	}

	private setProblem(tab: Tab, problem: Tab["problem"]): void {
		if (tab.problem === undefined && problem === undefined) return;
		if (problem === undefined) delete tab.problem;
		else tab.problem = problem;
		if (tab === this.active) this.options.relayout();
		this.options.changed();
	}

	activate(id: number): void {
		const tab = this.tabList.find((one) => one.id === id);
		if (tab === undefined || tab === this.active) return;
		const previous = this.active;
		this.active = tab;
		if (previous !== undefined) this.park(previous);
		// The new tab in front takes the place at once, its cursor with it.
		this.options.relayout();
		this.options.changed();
	}

	closeTab(id: number): void {
		const tab = this.tabList.find((one) => one.id === id);
		if (tab === undefined) return;
		const window = this.placedIn ?? this.options.parkIn();
		if (window !== undefined) this.removeFrom(window, tab.view);
		const session = tab.contents.isDestroyed()
			? undefined
			: tab.contents.session;
		if (!tab.contents.isDestroyed()) tab.contents.close();
		this.forget(tab);
		// A secret container goes with its last tab: nothing of it is kept.
		if (
			tab.incognito &&
			session !== undefined &&
			!this.tabList.some((one) => one.container === tab.container)
		) {
			this.secretSessions.delete(tab.container);
			void session.clearStorageData().catch(() => undefined);
			void session.clearCache().catch(() => undefined);
		}
	}

	/**
	 * A tab is gone — closed by the person or an Agent, or its page closed
	 * itself (an OAuth popup's `window.close()`). The tab that comes in
	 * front is laid in its place: left parked, the area showed no page at
	 * all until something else happened to lay the window out. A view whose
	 * page ended by itself leaves the window at the next layout
	 * (`departed`), and that layout comes after the event: an ended page is
	 * also DevHub quitting, every page ending as the window goes, and taking
	 * a view out of a window being torn down hung the exit (measured).
	 */
	private forget(tab: Tab, how: "closed" | "ended" = "closed"): void {
		const index = this.tabList.indexOf(tab);
		if (index < 0) return;
		this.tabList.splice(index, 1);
		this.cursor.forget(tab);
		this.pins.forget(tab);
		tab.mux.dispose();
		this.departed.add(tab.view);
		const wasActive = this.active === tab;
		if (wasActive) {
			this.active = this.tabList[Math.min(index, this.tabList.length - 1)];
		}
		for (const listener of [...this.closed]) listener(tab);
		if (wasActive) {
			// A page that ended by itself is laid out after the event, so
			// that DevHub quitting — which ends every page — lays nothing out.
			if (how === "closed") this.options.relayout();
			else setImmediate(() => this.options.relayout());
		}
		this.options.changed();
	}

	/** End every tab: its Workspace was closed. */
	dispose(): void {
		this.control.switchOff();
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
	 * Lay the tab in front into a window at `rect`, or park it there when
	 * the area is not on screen. Every other tab is parked, and so is the
	 * tab in front while its page has a `problem`: the pane's own page under
	 * it says what happened, with a reload, where the page would be.
	 */
	place(
		window: Electron.BaseWindow,
		rect: Electron.Rectangle,
		visible: boolean,
	): void {
		this.placedIn = window;
		this.size = { width: rect.width, height: rect.height };
		for (const gone of this.departed) this.removeFrom(window, gone);
		this.departed.clear();
		const shown = this.pageShown();
		const view = shown?.view;
		for (const tab of this.tabList) {
			if (tab.view !== view || !visible) this.park(tab);
		}
		if (!visible || view === undefined || view.webContents.isDestroyed()) {
			this.cursor.place(this.active, undefined);
			this.pins.place(this.active, undefined);
			return;
		}
		view.setBounds(rect);
		// Re-added on every pass: the window's child order is its z-order.
		window.contentView.addChildView(view);
		view.setVisible(true);
		// The Agent's cursor over it, never in it.
		this.cursor.place(this.active, { window, rect });
		this.pins.place(this.active, { window, rect });
	}

	/**
	 * The tab whose page is in the area's place: the one in front, unless
	 * its page has a problem to say instead.
	 */
	pageShown(): Tab | undefined {
		const tab = this.active;
		return tab === undefined || tab.problem !== undefined ? undefined : tab;
	}

	/** The right area's page went: its tabs are parked, still running. */
	unplace(_window: Electron.BaseWindow): void {
		for (const tab of this.tabList) this.park(tab);
		this.cursor.place(undefined, undefined);
		this.pins.place(undefined, undefined);
	}

	/**
	 * Keep a tab that is not on screen in the window, but for its first
	 * pixel in the far corner, at the size it is shown at: still a view on
	 * screen, so Chromium goes on painting it — its timers,
	 * `requestAnimationFrame`, a screenshot — while an Agent drives it
	 * (`windowLayout.ts`, `parkedRect`, says why one pixel in is the rule).
	 * A tab out of every window, or hidden, stops its frames.
	 */
	private park(tab: Tab): void {
		const window = this.placedIn ?? this.options.parkIn();
		if (window === undefined || tab.contents.isDestroyed()) return;
		const [width, height] = window.getContentSize();
		tab.view.setBounds({
			x: Math.max(0, (width ?? 1) - 1),
			y: Math.max(0, (height ?? 1) - 1),
			width: this.size.width,
			height: this.size.height,
		});
		if (!window.contentView.children.includes(tab.view)) {
			// Under every other child: a parked tab is never drawn over anything.
			window.contentView.addChildView(tab.view, 0);
		}
		tab.view.setVisible(true);
	}

	/** Views of tabs that went, to take out of the window at its next layout. */
	private readonly departed = new Set<Electron.WebContentsView>();

	/** The size a tab is laid out at: the area's, once shown. */
	private size = { width: 1280, height: 800 };

	private removeFrom(
		window: Electron.BaseWindow,
		view: Electron.WebContentsView,
	): void {
		if (window.contentView.children.includes(view)) {
			window.contentView.removeChildView(view);
		}
	}

	downloads(): readonly BrowserDownload[] {
		return this.downloadList;
	}

	/** A download of one of this browser's tabs, followed until it ends. */
	trackDownload(item: Electron.DownloadItem, path: string): void {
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

	cookies(): Promise<readonly Electron.Cookie[]> {
		return this.options.session.cookies.get({});
	}

	async setCookies(
		cookies: readonly Electron.CookiesSetDetails[],
	): Promise<void> {
		for (const cookie of cookies)
			await this.options.session.cookies.set(cookie);
	}

	async clearCookies(): Promise<void> {
		await this.options.session.clearStorageData({ storages: ["cookies"] });
	}
}

/**
 * A Workspace's browser as its Agents see it: the person's, less what the
 * mode keeps from them. In Secret Containers Only the full-session container
 * (the kept profile, the person's real sign-ins) is out of reach — its tabs
 * are not listed, in front, opened or closed, and its cookies are not read
 * or written — and a tab an Agent opens goes in a secret container. In Full
 * Access nothing is held back. The person's own roads (the pane, the keys)
 * use the browser itself and are never held back.
 */
export class AgentBrowser implements WorkspaceBrowser {
	constructor(
		private readonly browser: WorkspaceBrowserImpl,
		private readonly fullAccess: () => boolean,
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
		return tab.container !== FULL_SESSION || this.fullAccess();
	}

	tabs(): readonly BrowserTab[] {
		return this.browser.tabs().filter((tab) => this.visible(tab));
	}

	activeTab(): BrowserTab | undefined {
		const front = this.browser.activeTab();
		return front !== undefined && this.visible(front) ? front : undefined;
	}

	openTab(
		url: string,
		options: {
			readonly activate?: boolean;
			readonly incognito?: boolean;
			readonly container?: number;
			readonly actor?: string;
		} = {},
	): Promise<BrowserTab> {
		if (this.fullAccess()) return this.browser.openTab(url, options);
		if (options.container === FULL_SESSION)
			return Promise.reject(
				new Error(
					"The full-session container needs Full Access: the person sets it in the browser's mode, in the right area's tab row.",
				),
			);
		const front = this.activeTab();
		return this.browser.openTab(url, {
			...options,
			...(options.container === undefined && front === undefined
				? { incognito: true }
				: {}),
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

	downloads(): readonly BrowserDownload[] {
		return this.browser.downloads();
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

	setActor(tab: BrowserTab, agentId: string | undefined): void {
		this.browser.setActor(tab, agentId);
	}
}
