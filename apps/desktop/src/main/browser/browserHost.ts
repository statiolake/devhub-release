/**
 * DevHub's browser, as the app holds it: one `WorkspaceBrowser` per
 * Workspace, made the first time it is needed; the profile they share; the
 * mode for Agents' access; the audit log; each Agent's CLI driver;
 * the CDP endpoint; and the right area's page for each (`docs/browser.md`).
 *
 * **What Agents may do.** One mode per Workspace — Full Access, Secret
 * Containers Only, or OFF — off when DevHub starts (unless `[browser] mode`
 * says otherwise) and kept nowhere: a mode in one Workspace gives no Agent
 * of another one anything. It is about Agents only; the person opens any
 * container whatever it says. OFF stops that Workspace's Agents at once — a
 * command in flight is refused at its next step, a held CDP command is
 * refused, every CDP connection is closed, an `ask` is answered — and
 * nothing else changes: every tab, page and session stays as it is, and the
 * person goes on using them. Secret Containers Only keeps the full-session
 * container out of Agents' reach (`AgentBrowser`).
 */

import type { BrowserMode } from "../../model/config.js";
import { basename, join } from "node:path";
import {
	CHANNELS,
	type BrowserChromeWire,
	type BrowserGuestWire,
	type BrowserGuestsWire,
	type BrowserCursorArrivedWire,
	type BrowserPageClosedWire,
	type BrowserOverlayWire,
	type SideAction,
	type SidePageWire,
	type SideWire,
} from "../../ipc/contract.js";
import type { SideTab } from "../../model/sideArea.js";
import { electron } from "../electron.js";
import {
	JsonShapeRefused,
	readJsonFile,
	writeFileAtomic,
} from "../storage/jsonFile.js";
import { AuditLog } from "./audit.js";
import { BrowserComments } from "./browserComments.js";
import { keptComments, readComments, type BrowserComment } from "./comments.js";
import { CdpEndpoint } from "./cdpEndpoint.js";
import { NotTheAgentsTurn, OFF_MESSAGE } from "./control.js";
import {
	BrowserDriver,
	type BrowserCommand,
	type DriverAnswer,
} from "./driver.js";
import {
	BROWSER_PARTITION,
	browserSession,
	handlePermissions,
	originOf,
} from "./session.js";
import type { BrowserTab } from "./types.js";
import { isQuitting } from "../shell/lifecycle.js";
import type { RegionInstance } from "../shell/regionInstances.js";
import { guardWebviews } from "./webviews.js";
import {
	fileInside,
	localPartition,
	refuseFiles,
	serveFolder,
} from "./localFiles.js";
import { outsideLink } from "../shell/outsideLinks.js";
import { isHtmlFile } from "../../model/fileOpeners.js";
import { pathToFileURL } from "node:url";
import {
	AgentBrowser,
	FULL_SESSION,
	type ZoomPlace,
	WorkspaceBrowserImpl,
} from "./workspaceBrowser.js";
import {
	browserZoomKey,
	nextBrowserZoom,
	readKeptZoom,
	zoomSite,
	type BrowserZoomStep,
	type KeptZoom,
} from "./zoom.js";

export interface BrowserHostPorts {
	readonly userData: string;
	/** The window, to lay pages into and to tell the right area's pages. */
	shell(): BrowserHostShell | undefined;
	/** Which tab a Workspace's right area is on (the model's). */
	sideTab(workspaceId: string): SideTab;
	/** A Workspace's right area's extension tabs. */
	sidePages(workspaceId: string): readonly SidePageWire[];
	/** Show a Workspace's right area on a tab, the keys in it on `focus`. */
	showSide(workspaceId: string, tab: SideTab, focus: boolean): void;
	/** An `on_demand` page's tab closed; throws, saying why, when it cannot be. */
	closePage(workspaceId: string, repository: string): void;
	/** The keys into the browser's page (`chrome` false) or its toolbar. */
	keysTo(workspaceId: string, part: "page" | "chrome"): void;
	workspaceExists(workspaceId: string): boolean;
	agentName(agentId: string): string;
	workspaceOfAgent(agentId: string): string | undefined;
	/** Something the person asked for by a key failed: say it to them, with what they were doing. */
	failed(error: unknown, doing?: string): void;
	/** `[browser]` in the settings: absent, secret containers only. */
	browserConfig?(): { readonly mode: BrowserMode };
	/**
	 * The Agent the person's comments on a page go to: the one last selected
	 * in the Workspace, else its only one (`browserComments.ts`).
	 */
	commentTarget?(
		workspaceId: string,
	): { readonly agentId: string; readonly name: string } | undefined;
	/**
	 * Queue the comments' message for the Agent, origin `browser-comments`,
	 * the pictures as its image blocks; `done` told whether it was delivered.
	 */
	deliverComments?(
		agentId: string,
		text: string,
		pictures: readonly string[],
		done: (delivered: boolean) => void,
	): void;
}

/** An Agent's `browser ask` waiting on the person (`BrowserHost.askOf`). */
export interface BrowserAskOf {
	readonly text: string;
	readonly since: number;
	readonly workspaceId: string;
	/** The page in front of its Workspace's browser; "" when none. */
	readonly url: string;
	readonly title: string;
}

/** What the host needs of the window. */
export interface BrowserHostShell {
	readonly window: Electron.BrowserWindow;
	/** The window's document: the one renderer whose webviews are tabs. */
	readonly contents: Electron.WebContents;
	/** A Workspace's right area in the document, while it has one. */
	side(workspaceId: string): RegionInstance | undefined;
	/** The right area instance `id` of the document; throws for any other. */
	sideInstance(id: number): RegionInstance;
	/** The Workspaces whose right area has a page, a browser of theirs or not. */
	sideWorkspaces(): readonly string[];
	/** Whether a Workspace's right area is on screen, on its browser. */
	browserOnScreen(workspaceId: string): boolean;
}

interface Prompt {
	readonly id: number;
	readonly kind: "permission" | "external";
	readonly origin: string;
	readonly permission?: string;
	readonly url?: string;
	readonly answer: (allow: boolean, remember: boolean) => void;
}

interface Stored {
	permissions?: Record<string, Record<string, boolean>>;
	/** Each Workspace's full-session tabs, to open again after a restart (`KeptTabs`). */
	tabs?: Record<string, KeptTabs>;
	/**
	 * Each Workspace's zoomed sites in the full session (`zoom.ts`): DevHub's,
	 * per Workspace, never Chromium's zoom per host, which the one profile
	 * shares between them. A secret container's is never kept.
	 */
	zoom?: KeptZoom;
	/** Each Workspace's comments on pages, waiting to be sent (`comments.ts`): the full session's only. */
	comments?: Record<string, BrowserComment[]>;
}

/**
 * A Workspace's tabs as they are kept across a restart: the full-session
 * container's pages, in the strip's order, and which was in front. A secret
 * container's tab is never kept — nothing of a secret container is
 * (`docs/browser.md`). Opened again in that Workspace's browser, and no
 * other's, the first time it is made.
 */
export interface KeptTabs {
	readonly urls: readonly string[];
	/** The index in `urls` of the tab in front; -1 when that was a secret one. */
	readonly front: number;
}

/** What of a browser's tabs is kept: its full-session pages, in order. */
export function keptTabs(
	tabs: readonly {
		readonly container: number;
		readonly url: string;
		readonly front: boolean;
	}[],
): KeptTabs {
	const kept = tabs.filter(
		(tab) => tab.container === FULL_SESSION && opensInTheBrowser(tab.url),
	);
	return {
		urls: kept.map((tab) => tab.url),
		front: kept.findIndex((tab) => tab.front),
	};
}

/** A `KeptTabs` read back from the file, or undefined for anything else. */
function readKept(value: unknown): KeptTabs | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { urls, front } = value as { urls?: unknown; front?: unknown };
	if (!Array.isArray(urls) || typeof front !== "number") return undefined;
	const pages = urls.filter(
		(url): url is string => typeof url === "string" && opensInTheBrowser(url),
	);
	return { urls: pages, front: front < pages.length ? front : -1 };
}

export class BrowserHost {
	private readonly ports: BrowserHostPorts;
	private readonly browsers = new Map<string, WorkspaceBrowserImpl>();
	private readonly drivers = new Map<string, BrowserDriver>();
	private readonly prompts = new Map<string, Prompt[]>();
	private readonly audit: AuditLog;
	private readonly storePath: string;
	private stored: Stored;
	/** Why `browser.json` was set aside at start, for the person (`read`). */
	readonly refused: string | undefined;
	/** Each Workspace's browser as its Agents see it (`AgentBrowser`). */
	private readonly agentViews = new Map<string, AgentBrowser>();
	private nextPrompt = 1;
	private nextSecret = 0;
	/** Workspaces that chose their own mode (what Agents may do), and which: this run only. */
	private readonly modeOf = new Map<string, BrowserMode>();
	private session: Electron.Session | undefined;
	readonly endpoint: CdpEndpoint;
	/** The person's comments on elements of pages (`docs/browser.md`, "Comments on a page"). */
	readonly comments: BrowserComments;

	constructor(ports: BrowserHostPorts) {
		this.ports = ports;
		this.storePath = join(ports.userData, "browser.json");
		const read = this.read();
		this.stored = read.stored;
		this.refused = read.refused;
		this.audit = new AuditLog(join(ports.userData, "browser-audit.jsonl"));
		this.comments = new BrowserComments(
			{
				folder: join(ports.userData, "browser-comments"),
				browser: (workspaceId) => this.browser(workspaceId),
				existing: (workspaceId) => this.browsers.get(workspaceId),
				publish: (workspaceId) => this.publish(workspaceId),
				showChrome: (workspaceId) => {
					this.ports.showSide(workspaceId, "browser", false);
					this.ports.keysTo(workspaceId, "chrome");
				},
				target: (workspaceId) => ports.commentTarget?.(workspaceId),
				deliver: (agentId, text, pictures, done) => {
					if (ports.deliverComments === undefined)
						throw new Error("DevHub cannot send to an Agent from here.");
					ports.deliverComments(agentId, text, pictures, done);
				},
				save: (all) => {
					const kept = keptComments(all);
					if (
						JSON.stringify(kept) === JSON.stringify(this.stored.comments ?? {})
					)
						return;
					const { comments: _old, ...rest } = this.stored;
					this.stored =
						Object.keys(kept).length === 0 ? rest : { ...rest, comments: kept };
					this.write();
				},
			},
			this.stored.comments ?? {},
		);
		this.endpoint = new CdpEndpoint({
			browserFor: (agentId) => {
				const workspaceId = ports.workspaceOfAgent(agentId);
				return workspaceId === undefined
					? undefined
					: this.agentBrowser(workspaceId);
			},
			version: {
				product: `Chrome/${process.versions.chrome ?? "0"}`,
				jsVersion: process.versions.v8,
			},
		});
	}

	// ------------------------------------------------------------- on and off

	/**
	 * What a Workspace's Agents may do with its browser: its own choice, else
	 * `[browser] mode`, else `off`. The person is never held to it: they open
	 * any container, always.
	 */
	mode(workspaceId: string): BrowserMode {
		return (
			this.modeOf.get(workspaceId) ?? this.ports.browserConfig?.().mode ?? "off"
		);
	}

	/**
	 * Change what a Workspace's Agents may do. To `off`: that browser's
	 * control switches off (in-flight commands and scripts stop at their next
	 * step, held ones are refused, an ask is answered) and that Workspace's
	 * Agents' CDP connections close. Down from Full Access they close too,
	 * since a connection made then may hold the full-session container's
	 * tabs. Every tab, and the person's use of them, is untouched.
	 */
	setMode(workspaceId: string, mode: BrowserMode): void {
		const before = this.mode(workspaceId);
		this.modeOf.set(workspaceId, mode);
		if (before === mode) return;
		const browser = this.browsers.get(workspaceId);
		if (mode === "off") browser?.control.switchOff();
		else if (before === "off") browser?.control.switchOn();
		if (mode === "off" || before === "full") {
			for (const agentId of this.endpoint.agents()) {
				if (this.ports.workspaceOfAgent(agentId) === workspaceId)
					this.endpoint.revoke(agentId);
			}
		}
		this.publish(workspaceId);
	}

	/** Whether a Workspace's Agents may use its browser at all: the mode is not `off`. */
	agentsOn(workspaceId: string): boolean {
		return this.mode(workspaceId) !== "off";
	}

	/** The command line's and the chord's switch: off, or the `[browser] mode` (Secret Containers Only if that is off too). */
	setAgentsOn(workspaceId: string, on: boolean): void {
		const configured = this.ports.browserConfig?.().mode;
		this.setMode(
			workspaceId,
			!on
				? "off"
				: configured === undefined || configured === "off"
					? "secret"
					: configured,
		);
	}

	/** A Workspace's browser as its Agents see it. */
	agentBrowser(workspaceId: string): AgentBrowser {
		let view = this.agentViews.get(workspaceId);
		if (view === undefined) {
			view = new AgentBrowser(
				this.browser(workspaceId),
				() => this.mode(workspaceId) === "full",
			);
			this.agentViews.set(workspaceId, view);
		}
		return view;
	}

	/**
	 * The command line's and `Cmd+Shift+C`'s: pick an element of the page in
	 * front to comment on, or stop picking.
	 */
	async togglePicking(workspaceId: string): Promise<void> {
		if (this.comments.isPicking(workspaceId))
			this.comments.stopPicking(workspaceId);
		else await this.comments.startPicking(workspaceId);
	}

	/** `Cmd+Q Cmd+T`: take over a Workspace's browser, or hand it back. */
	toggleTakeOver(workspaceId: string): void {
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		browser.control.toggle();
	}

	// ------------------------------------------------------------ browsers

	/** A Workspace's browser, made the first time it is asked for. */
	browser(workspaceId: string): WorkspaceBrowserImpl {
		const known = this.browsers.get(workspaceId);
		if (known !== undefined) return known;
		const browser = new WorkspaceBrowserImpl({
			workspaceId,
			profile: { session: this.profile(), partition: BROWSER_PARTITION },
			incognitoProfile: (container) => {
				// A partition of its own every time: a number that comes back
				// (its container went with its last tab) must not meet its old
				// storage's asynchronous clearing, which would wipe a sign-in
				// made in the new one.
				this.nextSecret += 1;
				const name = `devhub-secret-${String(this.nextSecret)}-${workspaceId}-${String(container)}`;
				const session = electron.session.fromPartition(name);
				this.configureIncognito(session);
				return { session, partition: name };
			},
			localProfile: (root) => this.localProfile(root),
			audit: this.audit,
			agentsOn: this.agentsOn(workspaceId),
			changed: () => {
				this.keep(workspaceId);
				this.comments.changed(workspaceId);
				this.publish(workspaceId);
			},
			onScreen: () => this.ports.shell()?.browserOnScreen(workspaceId) ?? false,
			overlay: (part) => {
				const contents = this.ports.shell()?.contents;
				if (contents === undefined || contents.isDestroyed()) return;
				const wire: BrowserOverlayWire = { workspaceId, ...part };
				contents.send(CHANNELS.browserOverlay, wire);
			},
			popupParent: () => this.ports.shell()?.window,
			external: (tab, url) => this.external(workspaceId, tab, url),
			keys: (tab, event, input) => this.keys(workspaceId, tab, event, input),
			personInput: () => {
				browser.control.personInput();
			},
			zoomFor: (where, url) => this.zoomOf(workspaceId, where, url),
			zoomStep: (tab, step) => {
				this.zoom(workspaceId, tab, step);
			},
		});
		this.browsers.set(workspaceId, browser);
		void this.restore(workspaceId, browser);
		return browser;
	}

	/**
	 * Open again the tabs a Workspace's browser had when DevHub last ran, in
	 * their order, the one in front in front: in this Workspace's browser,
	 * as it is made. A page that fails is a tab with its problem, as any.
	 */
	private async restore(
		workspaceId: string,
		browser: WorkspaceBrowserImpl,
	): Promise<void> {
		const kept = this.stored.tabs?.[workspaceId];
		if (kept === undefined) return;
		// Not kept again while half made: each tab is kept once it is there.
		this.restoring.add(workspaceId);
		try {
			const opened: BrowserTab[] = [];
			for (const url of kept.urls)
				opened.push(
					await browser.openTab(url, {
						container: FULL_SESSION,
						activate: false,
					}),
				);
			const front = opened[kept.front];
			if (front !== undefined) browser.activate(front.id);
		} finally {
			this.restoring.delete(workspaceId);
		}
		this.keep(workspaceId);
	}

	private readonly restoring = new Set<string>();
	/** Every Workspace `prune` has been told is open, this run. */
	private readonly seenOpen = new Set<string>();
	/** Keep a Workspace's tabs for the next run, when they changed. */
	private keep(workspaceId: string): void {
		const browser = this.browsers.get(workspaceId);
		if (
			browser === undefined ||
			// DevHub quitting: tabs going with it are not tabs the person closed.
			isQuitting() ||
			this.restoring.has(workspaceId)
		)
			return;
		const active = browser.activeTab();
		const kept = keptTabs(
			browser
				.tabs()
				.filter((tab) => tab.popupWindow === undefined)
				.map((tab) => ({
					container: tab.container,
					url: tab.contents.isDestroyed() ? "" : tab.contents.getURL(),
					front: tab === active,
				})),
		);
		const before = this.stored.tabs?.[workspaceId];
		if (JSON.stringify(before) === JSON.stringify(kept)) return;
		this.stored = {
			...this.stored,
			tabs: { ...(this.stored.tabs ?? {}), [workspaceId]: kept },
		};
		this.write();
	}

	/** A Workspace closed: what was kept of its tabs, and its zoom, goes too. */
	private dropKept(workspaceId: string): void {
		if (
			this.stored.tabs?.[workspaceId] === undefined &&
			this.stored.zoom?.[workspaceId] === undefined
		)
			return;
		const tabs = { ...this.stored.tabs };
		delete tabs[workspaceId];
		const zoom = { ...this.stored.zoom };
		delete zoom[workspaceId];
		this.stored = { ...this.stored, tabs, zoom };
		this.write();
	}

	// ------------------------------------------------------------ zoom

	/**
	 * Each secret container's zoomed sites, this run only: a container is a
	 * partition of its own every time it is made, so its zoom goes with it,
	 * and nothing of it is written (`docs/browser.md`).
	 */
	private readonly secretZoom = new WeakMap<
		Electron.Session,
		Map<string, number>
	>();

	/** The factor a page at `url` in `where` is drawn at: its Workspace's (or secret container's) for the site. */
	private zoomOf(workspaceId: string, where: ZoomPlace, url: string): number {
		const site = zoomSite(url);
		if (site === undefined) return 1;
		if (where.container !== FULL_SESSION)
			return this.secretZoom.get(where.session)?.get(site) ?? 1;
		return this.stored.zoom?.[workspaceId]?.[site] ?? 1;
	}

	/**
	 * The person zoomed a tab's page: the site's factor for its Workspace (or
	 * its secret container) moves one step, and every tab of that Workspace
	 * on the site, in the same container, is drawn at it. No other
	 * Workspace's tab changes. A page with no site (`about:blank`) stays at
	 * 100 %.
	 */
	zoom(workspaceId: string, tab: BrowserTab, step: BrowserZoomStep): void {
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined || tab.contents.isDestroyed()) return;
		const site = zoomSite(tab.contents.getURL());
		if (site === undefined) return;
		const factor = nextBrowserZoom(
			this.zoomOf(
				workspaceId,
				{ container: tab.container, session: tab.contents.session },
				tab.contents.getURL(),
			),
			step,
		);
		if (tab.container === FULL_SESSION) {
			const sites = { ...(this.stored.zoom?.[workspaceId] ?? {}) };
			if (factor === 1) delete sites[site];
			else sites[site] = factor;
			const zoom = { ...(this.stored.zoom ?? {}) };
			if (Object.keys(sites).length === 0) delete zoom[workspaceId];
			else zoom[workspaceId] = sites;
			this.stored = { ...this.stored, zoom };
			this.write();
		} else {
			const session = tab.contents.session;
			const sites = this.secretZoom.get(session) ?? new Map<string, number>();
			sites.set(site, factor);
			this.secretZoom.set(session, sites);
		}
		for (const one of browser.tabs()) {
			if (one.container !== tab.container || one.contents.isDestroyed())
				continue;
			if (zoomSite(one.contents.getURL()) === site)
				browser.setZoom(one, factor);
		}
	}

	/** A Workspace closed: its tabs go with it. */
	forget(workspaceId: string): void {
		this.dropKept(workspaceId);
		this.comments.forget(workspaceId);
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		this.browsers.delete(workspaceId);
		this.agentViews.delete(workspaceId);
		this.modeOf.delete(workspaceId);
		browser.dispose();
		this.publishGuests(workspaceId);
	}

	private profile(): Electron.Session {
		this.session ??= browserSession({
			askPermission: (contents, permission, origin) =>
				this.askPermission(contents, permission, origin),
			rememberedPermission: (origin, permission) =>
				this.stored.permissions?.[origin]?.[permission],
			download: (contents, item, path) => {
				for (const browser of this.browsers.values()) {
					if (browser.tabs().some((tab) => tab.contents === contents)) {
						browser.trackDownload(item, path);
					}
				}
			},
		});
		return this.session;
	}

	/** The local folders' profiles made, by partition: each is set up once. */
	private readonly localProfiles = new Map<string, Electron.Session>();
	/** Each local profile's folder, by partition. */
	private readonly localRoots = new Map<string, string>();

	/**
	 * The profile of the local folder at real path `root` (`localFiles.ts`):
	 * in memory, as a secret container's, asking as it does, and serving
	 * `file:` inside the folder only.
	 */
	private localProfile(root: string): {
		readonly session: Electron.Session;
		readonly partition: string;
	} {
		const partition = localPartition(root);
		let session = this.localProfiles.get(partition);
		if (session === undefined) {
			session = electron.session.fromPartition(partition);
			this.configureProfile(session);
			serveFolder(session, root);
			this.localProfiles.set(partition, session);
			this.localRoots.set(partition, root);
		}
		return { session, partition };
	}

	/** An incognito profile asks and downloads as the kept one does, and remembers nothing; it opens no file. */
	private configureIncognito(session: Electron.Session): void {
		this.configureProfile(session);
		refuseFiles(session);
	}

	/** What an in-memory profile is: the kept one's agent and fixed answers, nothing remembered. */
	private configureProfile(session: Electron.Session): void {
		session.setUserAgent(this.profile().getUserAgent());
		// The kept profile's fixed answers; nothing remembered, since nothing
		// of an incognito profile is kept.
		handlePermissions(
			session,
			(contents, permission, origin) =>
				this.askPermission(contents, permission, origin),
			() => undefined,
		);
	}

	// -------------------------------------------------------- the window

	/**
	 * The keys' page in a Workspace's right area: the guest of the tab whose
	 * page is shown — none while the tab in front has a problem, so the keys
	 * stay in the area's own page, on its reload.
	 */
	pageShown(workspaceId: string): Electron.WebContents | undefined {
		return this.browsers.get(workspaceId)?.pageShown()?.contents;
	}

	/**
	 * Whether a Workspace's browser page is on screen changed: what is drawn
	 * over it follows (`placeOverlay`).
	 */
	screenChanged(): void {
		for (const browser of this.browsers.values()) browser.placeOverlay();
	}

	/**
	 * The window's document started over (a reload, its renderer gone): its
	 * webviews went with it. Every browser makes its tabs again
	 * (`documentRestarted`), and the new document hears of them.
	 */
	documentRestarted(): void {
		this.publishedGuests.clear();
		for (const browser of this.browsers.values()) browser.documentRestarted();
	}

	/** What the document was last told of each browser's webviews. */
	private readonly publishedGuests = new Map<string, string>();

	/** A browser's webviews as the document is to hold them. */
	guests(workspaceId: string): BrowserGuestsWire {
		const browser = this.browsers.get(workspaceId);
		const shown = browser?.pageShown()?.id;
		return {
			workspaceId,
			guests: browser?.guests() ?? [],
			...(shown === undefined ? {} : { shown }),
		};
	}

	/** Tell the document a browser's webviews, when they changed. */
	private publishGuests(workspaceId: string): void {
		const contents = this.ports.shell()?.contents;
		if (contents === undefined || contents.isDestroyed()) return;
		const wire = this.guests(workspaceId);
		const said = JSON.stringify(wire);
		if (this.publishedGuests.get(workspaceId) === said) return;
		this.publishedGuests.set(workspaceId, said);
		contents.send(CHANNELS.browserGuestsChanged, wire);
	}

	/**
	 * Hold the window's document to the webview rules (`webviews.ts`): only a
	 * partition a browser decided a tab in may attach.
	 */
	guard(document: Electron.WebContents): void {
		guardWebviews(document, (partition) =>
			[...this.browsers.values()].some((browser) =>
				browser.ownsPartition(partition),
			),
		);
	}

	/** The right area's pages: what they draw, and what they do. */
	install(
		handle: (
			channel: string,
			listener: (
				event: Electron.IpcMainInvokeEvent,
				...args: never[]
			) => unknown,
		) => void,
	): void {
		const sideOf = (id: number): string => {
			const shell = this.ports.shell();
			if (shell === undefined) throw new Error("DevHub has no window.");
			return shell.sideInstance(id).workspaceId;
		};
		handle(CHANNELS.getSide, (_event, instance: number) =>
			this.side(sideOf(instance)),
		);
		handle(
			CHANNELS.sideAct,
			async (_event, instance: number, action: SideAction) => {
				await this.act(sideOf(instance), action);
			},
		);
		handle(CHANNELS.getBrowserGuests, () =>
			[...this.browsers.keys()].map((workspaceId) => this.guests(workspaceId)),
		);
		handle(CHANNELS.browserGuestAttached, (event, guest: BrowserGuestWire) => {
			const shell = this.ports.shell();
			if (shell === undefined || event.sender !== shell.contents)
				throw new Error("Only the window's document holds browser tabs.");
			const contents = electron.webContents.fromId(guest.webContentsId);
			if (contents === undefined || contents.hostWebContents !== shell.contents)
				throw new Error(
					`The page of tab ${String(guest.tab)} is not a webview of the window's document.`,
				);
			const browser = this.browsers.get(guest.workspaceId);
			if (browser === undefined)
				throw new Error(`${guest.workspaceId} has no browser.`);
			browser.attachGuest(guest.tab, contents);
		});
		handle(
			CHANNELS.browserCursorArrived,
			(event, arrived: BrowserCursorArrivedWire) => {
				const shell = this.ports.shell();
				if (shell === undefined || event.sender !== shell.contents)
					throw new Error(
						"Only the window's document draws the Agent's cursor.",
					);
				// Gone already (its Workspace closed) waits for nothing.
				this.browsers.get(arrived.workspaceId)?.cursor.arrived(arrived.glide);
			},
		);
		handle(CHANNELS.browserPageClosed, (event, page: BrowserPageClosedWire) => {
			const shell = this.ports.shell();
			if (shell === undefined || event.sender !== shell.contents)
				throw new Error("Only the window's document holds browser tabs.");
			// Gone already (DevHub closed it, or its browser with its
			// Workspace) is what the page asked for.
			this.browsers.get(page.workspaceId)?.closeTab(page.tab);
		});
	}

	/**
	 * Tell every right area's page what it draws: each that has a page, not
	 * only each whose browser has been made — a Workspace with no tab open
	 * yet has no browser, and its switch must still say on once switched on.
	 */
	publishAll(): void {
		for (const workspaceId of new Set([
			...this.browsers.keys(),
			...(this.ports.shell()?.sideWorkspaces() ?? []),
		]))
			this.publish(workspaceId);
	}

	private readonly listeners = new Set<
		(workspaceId: string, chrome: BrowserChromeWire) => void
	>();

	/** Hear every Workspace's browser as it is published (the phone's). */
	onChanged(
		listener: (workspaceId: string, chrome: BrowserChromeWire) => void,
	): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** Tell one right area's page what it draws, if it has a page. */
	publish(workspaceId: string): void {
		if (this.listeners.size > 0) {
			const chrome = this.chrome(workspaceId);
			for (const listener of this.listeners) listener(workspaceId, chrome);
		}
		this.publishGuests(workspaceId);
		const side = this.ports.shell()?.side(workspaceId);
		if (side === undefined || side.isDestroyed()) return;
		// The area shows ブラウザ for a Workspace whose browser kept tabs from
		// the last run: it is made now, so they are there, not "no tabs".
		if (
			!this.browsers.has(workspaceId) &&
			this.stored.tabs?.[workspaceId] !== undefined &&
			this.stored.tabs[workspaceId].urls.length > 0 &&
			this.ports.sideTab(workspaceId) === "browser"
		) {
			this.browser(workspaceId);
		}
		side.send(CHANNELS.sideChanged, this.side(workspaceId));
	}

	/** What a right area's page draws. */
	side(workspaceId: string): SideWire {
		return {
			workspaceId,
			tab: this.ports.sideTab(workspaceId),
			pages: this.ports.sidePages(workspaceId),
			terminal: true,
			browser: this.chrome(workspaceId),
		};
	}

	/** A Workspace's browser as its toolbar draws it: never made by asking. */
	chrome(workspaceId: string): BrowserChromeWire {
		const browser = this.browsers.get(workspaceId);
		const comments = this.comments.wire(workspaceId);
		if (browser === undefined) {
			return {
				...(comments === undefined ? {} : { comments }),
				mode: this.mode(workspaceId),
				holder: "agent",
				driving: false,
				connections: 0,
				tabs: [],
				url: "",
				title: "",
				loading: false,
				canGoBack: false,
				canGoForward: false,
				downloads: [],
			};
		}
		const state = browser.control.state();
		const active = browser.activeTab();
		const actor = browser.tabs().find((tab) => tab.actor !== undefined)?.actor;
		const prompt = this.prompts.get(workspaceId)?.[0];
		return {
			...(comments === undefined ? {} : { comments }),
			mode: this.mode(workspaceId),
			holder: state.holder,
			driving: state.driving,
			...(actor === undefined ? {} : { actor }),
			...(state.lastAction === undefined
				? {}
				: { lastAction: state.lastAction }),
			...(state.ask === undefined ? {} : { ask: state.ask.text }),
			connections: state.connections,
			tabs: browser.tabs().map((tab) => ({
				id: tab.id,
				title: tab.contents.isDestroyed() ? "" : tab.contents.getTitle(),
				url: tab.contents.isDestroyed() ? "" : tab.contents.getURL(),
				loading: !tab.contents.isDestroyed() && tab.contents.isLoading(),
				incognito: tab.incognito,
				container: tab.container,
				...(tab.folder === undefined ? {} : { folder: tab.folder }),
				...(tab.problem === undefined ? {} : { problem: tab.problem }),
				...(tab.actor === undefined || !state.driving
					? {}
					: { actor: tab.actor }),
			})),
			...(active === undefined ? {} : { activeTab: active.id }),
			url: active?.contents.getURL() ?? "",
			title: active?.contents.getTitle() ?? "",
			loading: active?.contents.isLoading() ?? false,
			canGoBack: active?.contents.navigationHistory.canGoBack() ?? false,
			canGoForward: active?.contents.navigationHistory.canGoForward() ?? false,
			...(prompt === undefined
				? {}
				: {
						prompt:
							prompt.kind === "permission"
								? {
										id: prompt.id,
										kind: "permission" as const,
										origin: prompt.origin,
										permission: prompt.permission ?? "",
									}
								: {
										id: prompt.id,
										kind: "external" as const,
										url: prompt.url ?? "",
									},
					}),
			downloads: browser.downloads().map((one) => ({
				id: one.id,
				name: basename(one.path),
				state: one.state,
				received: one.received,
				total: one.total,
			})),
		};
	}

	// ----------------------------------------------------------- the person

	/** Something the person did in a right area's page. */
	async act(workspaceId: string, action: SideAction): Promise<void> {
		if (action.kind === "show-tab") {
			this.ports.showSide(workspaceId, action.tab, true);
			if (action.tab === "browser") this.browser(workspaceId);
			this.publish(workspaceId);
			return;
		}
		if (action.kind === "start-terminal") {
			this.ports.showSide(workspaceId, "terminal", true);
			return;
		}
		if (action.kind === "close-page") {
			this.ports.closePage(workspaceId, action.repository);
			return;
		}
		if (action.kind === "browser-mode") {
			this.setMode(workspaceId, action.mode);
			return;
		}
		switch (action.kind) {
			case "comment-pick":
				if (action.on) await this.comments.startPicking(workspaceId);
				else this.comments.stopPicking(workspaceId);
				return;
			case "comment-edit":
				if (typeof action.id === "string" && typeof action.text === "string")
					this.comments.edit(workspaceId, action.id, action.text);
				return;
			case "comment-remove":
				if (typeof action.id === "string")
					this.comments.remove(workspaceId, action.id);
				return;
			case "comment-send":
				this.comments.send(
					workspaceId,
					Array.isArray(action.texts) ? action.texts : [],
				);
				return;
		}
		const browser = this.browser(workspaceId);
		const tab = browser.activeTab();
		switch (action.kind) {
			case "navigate": {
				const url = personUrl(action.url);
				if (url === undefined)
					throw new Error(
						`${action.url} is not an address DevHub's browser can open.`,
					);
				if (tab === undefined) await browser.openTab(url);
				else void tab.contents.loadURL(url).catch(() => undefined);
				return;
			}
			case "back":
				tab?.contents.navigationHistory.goBack();
				return;
			case "forward":
				tab?.contents.navigationHistory.goForward();
				return;
			case "reload":
				tab?.contents.reload();
				return;
			case "stop":
				tab?.contents.stop();
				return;
			case "select-tab":
				browser.activate(action.id);
				return;
			case "close-tab":
				browser.closeTab(action.id);
				return;
			case "new-tab":
				await browser
					.openTab("about:blank", {
						incognito: action.incognito,
						...(action.container === undefined
							? {}
							: { container: action.container }),
					})
					.catch(() => undefined);
				this.ports.keysTo(workspaceId, "chrome");
				this.focusAddress(workspaceId);
				return;
			case "move-tab":
				browser.move(action.id, action.index);
				return;
			case "take-over":
				browser.control.takeOver();
				return;
			case "hand-back":
				browser.control.handBack();
				return;
			case "decline":
				browser.control.decline(action.words);
				return;
			case "answer-prompt": {
				const queue = this.prompts.get(workspaceId) ?? [];
				const index = queue.findIndex((one) => one.id === action.id);
				if (index < 0) return;
				const [prompt] = queue.splice(index, 1);
				prompt!.answer(action.allow, action.remember);
				this.publish(workspaceId);
				return;
			}
			case "show-download": {
				const download = browser
					.downloads()
					.find((one) => one.id === action.id);
				if (download !== undefined)
					electron.shell.showItemInFolder(download.path);
				return;
			}
			case "focus-page":
				this.ports.keysTo(workspaceId, "page");
				return;
			case "open-in-system-browser":
				await this.toSystemBrowser(tab);
				return;
		}
	}

	/**
	 * A link clicked somewhere in DevHub, opened in this Workspace's browser,
	 * on the full session: the tab already showing the page brought to the
	 * front, else a new tab in front (`openOrActivate`, `docs/browser.md`).
	 * Only a web page: any other scheme is the system's (`opensInTheBrowser`).
	 */
	async openLink(workspaceId: string, url: string): Promise<void> {
		if (!opensInTheBrowser(url))
			throw new Error(`${url} is not a web page DevHub's browser can open.`);
		await this.browser(workspaceId).openOrActivate(url, FULL_SESSION);
		this.publish(workspaceId);
	}

	/**
	 * 内蔵ブラウザで開く on a local HTML file (`docs/browser.md`, "A local
	 * HTML file"): `fileUrl` (a `file:` URL main made from a real path it
	 * checked is inside `root`, a trusted folder's real path,
	 * `shell/fileInBrowser.ts`) in that folder's own profile, never the
	 * signed-in one (`localFiles.ts`), its tab brought forward if one shows
	 * it. The tab is not kept across a restart (`keptTabs`).
	 */
	async openFile(
		workspaceId: string,
		fileUrl: string,
		root: string,
	): Promise<void> {
		if (!fileUrl.startsWith("file:///"))
			throw new Error(`${fileUrl} is not a local file's address.`);
		await this.browser(workspaceId).openLocal(fileUrl, root);
		this.publish(workspaceId);
	}

	/**
	 * システムブラウザで開く: the page on screen handed to the system browser.
	 * A blank tab, or none, has nothing to hand over: said, not ignored.
	 */
	private async toSystemBrowser(tab: BrowserTab | undefined): Promise<void> {
		const url =
			tab === undefined || tab.contents.isDestroyed()
				? ""
				: tab.contents.getURL();
		if (url === "" || url.startsWith("about:"))
			throw new Error("This tab shows no page to open in the system browser.");
		// The web only; a local folder's page goes as the file it is, when it
		// is still an HTML file inside its folder (`localFiles.ts`).
		const link = outsideLink(url);
		if (link.kind === "web") {
			await electron.shell.openExternal(url);
			return;
		}
		const root = tab === undefined ? undefined : this.localRootOf(tab);
		const real = root === undefined ? undefined : await fileInside(url, root);
		if (real === undefined || !isHtmlFile(real))
			throw new Error(
				link.kind === "refused"
					? link.why
					: `${url} はウェブのページではないため、システムブラウザでは開きません。`,
			);
		await electron.shell.openExternal(pathToFileURL(real).href);
	}

	/** The folder of the local profile `tab` is in, if it is one (`localFiles.ts`). */
	private localRootOf(tab: BrowserTab): string | undefined {
		for (const [partition, session] of this.localProfiles)
			if (session === tab.contents.session)
				return this.localRoots.get(partition);
		return undefined;
	}

	private focusAddress(workspaceId: string): void {
		this.ports.shell()?.side(workspaceId)?.send(CHANNELS.sideFocusAddress);
	}

	/** A site asks for a permission: the person answers, in the pane of the tab that asked. */
	private askPermission(
		contents: Electron.WebContents,
		permission: string,
		origin: string,
	): Promise<boolean> {
		const workspaceId = [...this.browsers].find(([, browser]) =>
			browser.tabs().some((tab) => tab.contents === contents),
		)?.[0];
		if (workspaceId === undefined) return Promise.resolve(false);
		return new Promise((resolve) => {
			const queue = this.prompts.get(workspaceId) ?? [];
			queue.push({
				id: this.nextPrompt++,
				kind: "permission",
				origin,
				permission,
				answer: (allow, remember) => {
					if (remember && contents.session === this.session) {
						const permissions = { ...(this.stored.permissions ?? {}) };
						permissions[origin] = {
							...(permissions[origin] ?? {}),
							[permission]: allow,
						};
						this.stored = { ...this.stored, permissions };
						this.write();
					}
					resolve(allow);
				},
			});
			this.prompts.set(workspaceId, queue);
			this.publish(workspaceId);
		});
	}

	/**
	 * A page asks to leave for another scheme. Followed by an Agent (one is
	 * driving): refused, and the Agent's next answer says nothing of it; by
	 * the person: asked.
	 */
	private external(workspaceId: string, _tab: BrowserTab, url: string): void {
		const browser = this.browsers.get(workspaceId);
		if (browser !== undefined && browser.control.state().driving) return;
		this.askExternal(workspaceId, url);
	}

	/**
	 * Ask the person, in `workspaceId`'s browser pane, whether to open `url`
	 * in the app its scheme names: a page's link to one, or a link clicked
	 * in DevHub (`shell/outsideLinks.ts`). One that is never opened outside
	 * (`file:`, `data:`, DevHub's own) is refused, not asked.
	 *
	 * One question for one link (#201): asked again before the answer — a
	 * second click when nothing seemed to happen, the page asking on its own
	 * as well, the same link from a conversation — it is the question
	 * already waiting, so a yes opens the app once and nothing is left
	 * asking about what is open.
	 */
	askExternal(workspaceId: string, url: string): void {
		const link = outsideLink(url);
		if (link.kind === "refused") throw new Error(link.why);
		const queue = this.prompts.get(workspaceId) ?? [];
		if (queue.some((one) => one.kind === "external" && one.url === url)) {
			this.publish(workspaceId);
			return;
		}
		queue.push({
			id: this.nextPrompt++,
			kind: "external",
			origin: originOf(url),
			url,
			answer: (allow) => {
				if (allow) void electron.shell.openExternal(url);
			},
		});
		this.prompts.set(workspaceId, queue);
		this.publish(workspaceId);
	}

	/**
	 * The keys the pane answers over a page, as a browser does: the address,
	 * reload, stop, history, tabs, zoom (`zoom.ts`), and the Mac's editing keys (DevHub's menu
	 * registers none, `menu.ts`). A key the chord layer took is not seen.
	 */
	private keys(
		workspaceId: string,
		tab: BrowserTab,
		event: Electron.Event,
		input: Electron.Input,
	): void {
		if (input.type !== "keyDown") return;
		if ((event as { defaultPrevented?: boolean }).defaultPrevented) return;
		const mac = process.platform === "darwin";
		const command = mac ? input.meta : input.control;
		const key = input.key.toLowerCase();
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		const take = (run: () => void): void => {
			event.preventDefault();
			run();
		};
		const zoom = browserZoomKey(input, mac);
		if (zoom !== undefined)
			return take(() => {
				this.zoom(workspaceId, tab, zoom);
			});
		if (command && !input.shift && !input.alt && key === "l") {
			return take(() => {
				this.ports.keysTo(workspaceId, "chrome");
				this.focusAddress(workspaceId);
			});
		}
		if (input.key === "Escape" && this.comments.isPicking(workspaceId))
			return take(() => this.comments.escape(workspaceId));
		if (command && input.shift && !input.alt && key === "c")
			return take(() => {
				void this.togglePicking(workspaceId).catch((error: unknown) => {
					this.ports.failed(error, "Commenting on an element");
				});
			});
		if (command && !input.alt && key === "r")
			return take(() => tab.contents.reload());
		if (input.key === "Escape" && tab.contents.isLoading())
			return take(() => tab.contents.stop());
		if (command && input.shift && !input.alt && key === "o")
			return take(() => {
				void this.toSystemBrowser(tab).catch((error: unknown) => {
					this.ports.failed(error);
				});
			});
		if (command && !input.shift && !input.alt && key === "w")
			return take(() => browser.closeTab(tab.id));
		if (command && !input.shift && !input.alt && key === "t")
			return take(
				() => void this.act(workspaceId, { kind: "new-tab", incognito: false }),
			);
		if (command && input.shift && !input.alt && key === "n")
			return take(
				() => void this.act(workspaceId, { kind: "new-tab", incognito: true }),
			);
		if (input.control && input.key === "Tab") {
			const tabs = browser.tabs();
			const index = tabs.indexOf(tab);
			const next =
				tabs[(index + (input.shift ? tabs.length - 1 : 1)) % tabs.length];
			if (next !== undefined) return take(() => browser.activate(next.id));
		}
		const back = mac
			? input.meta && input.key === "["
			: input.alt && input.key === "ArrowLeft";
		const forward = mac
			? input.meta && input.key === "]"
			: input.alt && input.key === "ArrowRight";
		if (back) return take(() => tab.contents.navigationHistory.goBack());
		if (forward) return take(() => tab.contents.navigationHistory.goForward());
		if (mac && input.meta && !input.alt && !input.control) {
			const editing: Record<string, () => void> = {
				c: () => tab.contents.copy(),
				x: () => tab.contents.cut(),
				v: () => tab.contents.paste(),
				a: () => tab.contents.selectAll(),
				z: () => (input.shift ? tab.contents.redo() : tab.contents.undo()),
			};
			const run = editing[key];
			if (run !== undefined) return take(run);
		}
	}

	// ------------------------------------------------------------ the Agents

	/**
	 * One `devhub --tell browser` verb, for an Agent: on its Workspace's
	 * browser, through its own driver. Refused while the browser is switched
	 * off for Agents.
	 */
	async run(
		agentId: string,
		command: BrowserCommand,
		caller: {
			readonly local: boolean;
			readonly cwd: string;
			/** The asking command went away: an `ask` of its is withdrawn. */
			readonly gone?: AbortSignal;
		},
	): Promise<DriverAnswer> {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined)
			throw new NotTheAgentsTurn(
				`agent ${agentId} is in no workspace: DevHub's browser belongs to a workspace, and only that workspace's agents may use it, once the person switches it on there.`,
			);
		if (!this.ports.workspaceExists(workspaceId))
			throw new NotTheAgentsTurn(
				`workspace ${workspaceId} has no browser: it is gone. DevHub's browser belongs to a workspace, and only that workspace's agents may use it.`,
			);
		const browser = this.browser(workspaceId);
		if (command.verb === "cdp-endpoint") {
			if (!caller.local)
				throw new Error(
					"the CDP endpoint is on this Mac only, and you run on a host: use the 'devhub --tell browser' verbs, which work everywhere.",
				);
			if (!this.agentsOn(workspaceId)) throw new NotTheAgentsTurn(OFF_MESSAGE);
			const url = await this.endpoint.endpointFor(agentId);
			return {
				message: `### Result\n${url}\nYour own endpoint: give it to Playwright's connectOverCDP (or Playwright MCP's --cdp-endpoint). It drives this workspace's browser only, and closes when the person switches this workspace's browser off for agents (each workspace has its own switch, off whenever DevHub starts).`,
				data: { endpoint: url },
			};
		}
		if (command.verb === "ask") {
			if (!this.agentsOn(workspaceId)) throw new NotTheAgentsTurn(OFF_MESSAGE);
			// The person is asked where they will see it: the right area, on ブラウザ.
			this.ports.showSide(workspaceId, "browser", false);
		}
		const passive = command.verb === "status" || command.verb === "log";
		if (!passive && browser.control.isOff()) {
			this.audit.record({
				agentId,
				road: "cli",
				action: command.verb,
				outcome: "refused",
				detail: "switched off",
			});
			throw new NotTheAgentsTurn(OFF_MESSAGE);
		}
		let driver = this.drivers.get(agentId);
		if (driver === undefined) {
			driver = new BrowserDriver(this.agentBrowser(workspaceId), () =>
				browser.control.isOff() ? OFF_MESSAGE : undefined,
			);
			this.drivers.set(agentId, driver);
		}
		try {
			return await driver.run(command, {
				agentId,
				agentName: this.ports.agentName(agentId),
				local: caller.local,
				cwd: caller.cwd,
				...(caller.gone === undefined ? {} : { gone: caller.gone }),
			});
		} finally {
			setTimeout(() => {
				for (const tab of browser.tabs()) {
					if (!browser.control.state().driving)
						browser.setActor(tab, undefined);
				}
			}, 2_100).unref?.();
		}
	}

	/**
	 * Agent `agentId`'s `browser ask` waiting on the person, if any: what it
	 * asked, since when, and the page in front of its Workspace's browser.
	 * The one fact the orchestrator's `browser_handover` reflects
	 * (`docs/orchestrator.md`, "Handing the browser to the person"): it is
	 * gone the moment the person hands back, declines, or switches the
	 * browser off for Agents. Never makes a browser.
	 */
	askOf(agentId: string): BrowserAskOf | undefined {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined) return undefined;
		const browser = this.browsers.get(workspaceId);
		const ask = browser?.control.state().ask;
		if (browser === undefined || ask === undefined || ask.agentId !== agentId)
			return undefined;
		const tab = browser.activeTab();
		const live = tab !== undefined && !tab.contents.isDestroyed();
		return {
			text: ask.text,
			since: ask.since,
			workspaceId,
			url: live ? tab.contents.getURL() : "",
			title: live ? tab.contents.getTitle() : "",
		};
	}

	/**
	 * The person's 「できない」 on a `browser_handover`: the ask Agent
	 * `agentId` made at `since` is declined with their words — never a later
	 * one. Answers whether that ask was still waiting.
	 */
	declineAsk(agentId: string, since: number, words: string): boolean {
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		if (workspaceId === undefined) return false;
		return (
			this.browsers
				.get(workspaceId)
				?.control.declineAsk(agentId, since, words) ?? false
		);
	}

	/**
	 * What is still open: a Workspace's browser whose Workspace closed goes
	 * with its tabs; an Agent that went takes its driver and its CDP token.
	 */
	prune(workspaces: ReadonlySet<string>, agents: ReadonlySet<string>): void {
		for (const workspaceId of [...this.browsers.keys()]) {
			if (!workspaces.has(workspaceId)) this.forget(workspaceId);
		}
		// Kept tabs of a Workspace closed in a run that never made its
		// browser: only one this run has seen open, and that then went. One
		// merely not in the set may be one not yet read (a host's, a
		// container's) and keeps its tabs.
		for (const workspaceId of new Set([
			...Object.keys(this.stored.tabs ?? {}),
			...Object.keys(this.stored.zoom ?? {}),
		])) {
			if (this.seenOpen.has(workspaceId) && !workspaces.has(workspaceId))
				this.dropKept(workspaceId);
		}
		for (const workspaceId of Object.keys(this.stored.comments ?? {})) {
			if (this.seenOpen.has(workspaceId) && !workspaces.has(workspaceId))
				this.comments.forget(workspaceId);
		}
		for (const workspaceId of workspaces) this.seenOpen.add(workspaceId);
		for (const agentId of [...this.drivers.keys()]) {
			if (!agents.has(agentId)) this.agentGone(agentId);
		}
	}

	/** An Agent went: its driver and its CDP token go too. */
	agentGone(agentId: string): void {
		this.drivers.get(agentId)?.dispose();
		this.drivers.delete(agentId);
		this.endpoint.revoke(agentId);
	}

	// ------------------------------------------------------------ the file

	/**
	 * `browser.json`, or nothing: one that does not read is set aside, never
	 * written over, and `refused` says so (`storage/jsonFile.ts`).
	 */
	private read(): { stored: Stored; refused: string | undefined } {
		const read = readJsonFile(
			this.storePath,
			decodeStored,
			"the browser's site permissions, kept tabs and zoom start empty",
		);
		return { stored: read.value ?? {}, refused: read.refused };
	}

	private write(): void {
		try {
			writeFileAtomic(
				this.storePath,
				`${JSON.stringify(this.stored, null, 2)}\n`,
			);
		} catch (error: unknown) {
			// The switch still holds for this run; the file did not keep it.
			console.error(
				`[devhub] browser: could not write ${this.storePath}: ${String(error)}`,
			);
		}
	}
}

/** What `browser.json` keeps, read: what is not kept any more is dropped. */
function decodeStored(value: unknown): Stored {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new JsonShapeRefused("it is not an object");
	try {
		// Only what is kept: an old `agentsOn` is dropped, since Agents'
		// access is per Workspace and off at every start.
		const { permissions, tabs, zoom, comments } = value as Stored;
		const kept: Record<string, KeptTabs> = {};
		for (const [workspaceId, one] of Object.entries(tabs ?? {})) {
			const read = readKept(one);
			if (read !== undefined) kept[workspaceId] = read;
		}
		return {
			...(permissions === undefined ? {} : { permissions }),
			...(Object.keys(kept).length === 0 ? {} : { tabs: kept }),
			...(Object.keys(readKeptZoom(zoom)).length === 0
				? {}
				: { zoom: readKeptZoom(zoom) }),
			...(Object.keys(readComments(comments)).length === 0
				? {}
				: { comments: readComments(comments) }),
		};
	} catch (error: unknown) {
		if (!(error instanceof TypeError)) throw error;
		throw new JsonShapeRefused(error.message);
	}
}

/** Whether a clicked link is a web page, for DevHub's browser to open (`outsideLink`). */
export function opensInTheBrowser(url: string): boolean {
	return outsideLink(url).kind === "web";
}

/**
 * What the person typed in the address, as a URL: one with a scheme as it
 * is, a host (a dot, no spaces) as https. Nothing else: DevHub's browser has
 * no search engine of its own to send words to.
 */
export function personUrl(typed: string): string | undefined {
	const text = typed.trim();
	if (text.length === 0) return undefined;
	if (/^(https?:\/\/|about:)/iu.test(text)) return text;
	if (
		/^localhost(:\d+)?(\/|$)/iu.test(text) ||
		/^127\.0\.0\.1(:\d+)?(\/|$)/u.test(text)
	)
		return `http://${text}`;
	if (!/\s/u.test(text) && /^[^/]+\.[^/]+/u.test(text))
		return `https://${text}`;
	return undefined;
}
