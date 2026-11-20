/**
 * One Workspace's browser: its tabs, each a `WebContentsView` in DevHub's
 * profile (or an incognito one of its own), which tab is in front, its
 * control (who has it) and its log (`docs/browser.md`). Shared by the
 * Workspace's Agents, as its terminal is.
 *
 * A tab's page has no preload, runs sandboxed and isolated, and has no DevHub
 * channel at all: it is somebody else's document. It is never throttled in the
 * background (`backgroundThrottling: false`, which also keeps Chromium from
 * marking a page hidden): an Agent drives a tab the person is not looking at
 * — another tab, the terminal's tab, another Workspace — and a page whose
 * timers or `requestAnimationFrame` stopped, or a screenshot of a page that
 * is not painted, is a page that does not do what it says.
 *
 * An incognito tab gets an in-memory profile of its own (`devhub-incognito-N`,
 * not `persist:`), which its popups share; its cookies and storage are
 * cleared when the last tab in it closes.
 *
 * A popup — `window.open`, a `target=_blank` link — opens as a tab of the
 * same browser, beside its opener. Through `createWindow`, so the popup is
 * the very web contents Chromium made for it and keeps `window.opener` (an
 * OAuth popup posts its result back to it; measured on this Electron).
 * Never a native window: one would be outside the window's one layout.
 */

import { AuditLog } from "./audit.js";
import { AgentCursor } from "./agentCursor.js";
import { BrowserControl } from "./control.js";
import { DebuggerMux } from "./debuggerMux.js";
import { pageNavigable } from "./session.js";
import type { BrowserDownload, BrowserTab, WorkspaceBrowser } from "./types.js";
import { electron } from "../electron.js";

export interface WorkspaceBrowserOptions {
	readonly workspaceId: string;
	readonly session: Electron.Session;
	/** A fresh in-memory profile for an incognito tab (and its popups). */
	incognitoSession(): Electron.Session;
	readonly audit: AuditLog;
	/** Whether Agents' access is on as this browser is made. */
	readonly agentsOn: boolean;
	/**
	 * The window a tab that is not on screen is parked in, so that it goes on
	 * painting (`park`). Absent: none yet.
	 */
	parkIn(): Electron.BaseWindow | undefined;
	/** Something the pane draws moved: a tab, a title, a load, who has it. */
	changed(): void;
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
}

interface Tab extends BrowserTab {
	readonly view: Electron.WebContentsView;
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
			readonly actor?: string;
		} = {},
	): Promise<BrowserTab> {
		const tab = this.adopt(
			undefined,
			undefined,
			options.activate !== false,
			options.incognito === true ? this.options.incognitoSession() : undefined,
		);
		if (options.actor !== undefined) tab.actor = options.actor;
		await tab.contents.loadURL(url).catch(() => {
			// A page that fails to load is still a tab, showing Chromium's
			// error page: what the person would see typing the address.
		});
		return tab;
	}

	/**
	 * Make a tab: a new view, or the one Chromium made for a popup
	 * (`webContents` given, from `createWindow`).
	 */
	private adopt(
		webContents: Electron.WebContents | undefined,
		opener: Tab | undefined,
		activate: boolean,
		incognitoSession?: Electron.Session,
	): Tab {
		const session =
			incognitoSession ??
			(opener?.incognito === true
				? opener.contents.session
				: this.options.session);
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
			},
		});
		const contents = view.webContents;
		const tab: Tab = {
			id: this.nextId,
			contents,
			view,
			mux: new DebuggerMux(contents),
			incognito: session !== this.options.session,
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

	private wire(tab: Tab): void {
		const contents = tab.contents;
		contents.setWindowOpenHandler(({ url }) => {
			const where = pageNavigable(url);
			if (where === "external") {
				this.options.external(tab, url);
				return { action: "deny" };
			}
			if (where === "never") return { action: "deny" };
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
		contents.on("destroyed", () => this.forget(tab));
		contents.on("render-process-gone", () => this.options.changed());
	}

	activate(id: number): void {
		const tab = this.tabList.find((one) => one.id === id);
		if (tab === undefined || tab === this.active) return;
		const previous = this.active;
		this.active = tab;
		if (previous !== undefined) this.park(previous);
		// On screen: the new tab in front takes the place at once, its cursor
		// with it, before the window's next layout.
		if (this.shownAt !== undefined)
			this.place(this.shownAt.window, this.shownAt.rect, true);
		this.options.changed();
	}

	/** Where the tab in front is laid, while it is on screen. */
	private shownAt:
		| {
				readonly window: Electron.BaseWindow;
				readonly rect: Electron.Rectangle;
		  }
		| undefined;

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
		// An incognito profile goes with its last tab: nothing of it is kept.
		if (
			tab.incognito &&
			session !== undefined &&
			!this.tabList.some(
				(one) =>
					!one.contents.isDestroyed() && one.contents.session === session,
			)
		) {
			void session.clearStorageData().catch(() => undefined);
			void session.clearCache().catch(() => undefined);
		}
	}

	private forget(tab: Tab): void {
		const index = this.tabList.indexOf(tab);
		if (index < 0) return;
		this.tabList.splice(index, 1);
		this.cursor.forget(tab);
		tab.mux.dispose();
		if (this.active === tab) {
			this.active = this.tabList[Math.min(index, this.tabList.length - 1)];
		}
		for (const listener of [...this.closed]) listener(tab);
		this.options.changed();
	}

	/** End every tab: its Workspace was closed. */
	dispose(): void {
		this.control.switchOff();
		for (const tab of [...this.tabList]) this.closeTab(tab.id);
		this.cursor.dispose();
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
	 * Lay the tab in front into a window, or take it out. Every other tab is
	 * out of the window: a hidden tab still runs, and an Agent may drive it.
	 */
	/**
	 * Lay the tab in front into a window at `rect`, or park it there when
	 * the area is not on screen. Every other tab is parked.
	 */
	place(
		window: Electron.BaseWindow,
		rect: Electron.Rectangle,
		visible: boolean,
	): void {
		this.placedIn = window;
		this.size = { width: rect.width, height: rect.height };
		this.shownAt = visible ? { window, rect } : undefined;
		const view = this.active?.view;
		for (const tab of this.tabList) {
			if (tab.view !== view || !visible) this.park(tab);
		}
		if (!visible || view === undefined || view.webContents.isDestroyed()) {
			this.cursor.place(this.active, undefined);
			return;
		}
		view.setBounds(rect);
		// Re-added on every pass: the window's child order is its z-order.
		window.contentView.addChildView(view);
		view.setVisible(true);
		// The Agent's cursor over it, never in it.
		this.cursor.place(this.active, { window, rect });
	}

	/** The right area's page went: its tabs are parked, still running. */
	unplace(_window: Electron.BaseWindow): void {
		this.shownAt = undefined;
		for (const tab of this.tabList) this.park(tab);
		this.cursor.place(undefined, undefined);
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
