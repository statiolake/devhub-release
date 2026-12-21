/**
 * DevHub's browser, as the app holds it: one `WorkspaceBrowser` per
 * Workspace, made the first time it is needed; the profile they share; each
 * Agent's grants; the audit log; each Agent's CLI driver; the CDP endpoint;
 * and the page host's page for each (`docs/browser.md`).
 *
 * **What an Agent may do.** Its own grants — フルセッション, プライベート,
 * ファイルを確かめずに送る (`model/browserAccess.ts`), and the one that is not
 * the browser's, コマンドと SSH にシークレットを渡す, kept with them as one
 * list — each checked or not by the person for that Agent alone; until they
 * do, `[browser] agent_access` for the browser's (none by default), and off
 * for the other. Kept for this run, and for the Agent
 * while it is there (a restart keeps them); nowhere on disk. It is about
 * Agents only; the person opens any container whatever they say. An Agent
 * left with no container grant stops at once — a command of its in flight
 * is refused at its next step, a held CDP command of its is refused, its
 * CDP connections close, its `ask` is answered — and nothing else changes:
 * every tab, page and session stays as it is, and the person and the other
 * Agents go on. A container grant taken away closes its CDP connections
 * too, since one made before may hold that container's tabs
 * (`AgentBrowser`).
 */

import {
	browserPageFacts,
	type BrowserCommandId,
	type BrowserPageFacts,
} from "../../model/browserCommands.js";
import {
	browserRefusal,
	grantCommand,
	grantLabel,
	narrowed,
	usesBrowser,
	withGrant,
	type AgentGrant,
	type BrowserGrant,
} from "../../model/browserAccess.js";
import { AGENT_DOWNLOADS } from "../../model/browserFiles.js";
import { commandById } from "../../model/commands.js";
import { statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PersonQuestion } from "../pane/paneService.js";
import type { DocumentTarget } from "../shell/documentOutbox.js";
import {
	CHANNELS,
	type BrowserChromeWire,
	type PageOverlayAct,
	type PageOverlayWire,
	type BrowserPlacesWire,
	type BrowserPlaceWire,
	type BrowserStillWire,
	type DrawnPin,
	type PaneRect,
	type BrowserTabRef,
	type PageHostAction,
	type PageHostWire,
	DOWNLOAD_PERMISSION,
} from "../../ipc/contract.js";
import { electron } from "../electron.js";
import { prepareDevhubFolder } from "../shell/devhubFolder.js";
import { openOutside } from "../shell/systemHandoff.js";
import {
	JsonShapeRefused,
	readJsonFile,
	writeFileAtomic,
} from "../storage/jsonFile.js";
import { AuditLog } from "./audit.js";
import type { Credentials } from "../secrets/credentials.js";
import { BrowserComments } from "./browserComments.js";
import { keptComments, readComments, type BrowserComment } from "./comments.js";
import { CdpEndpoint } from "./cdpEndpoint.js";
import { NotTheAgentsTurn } from "./control.js";
import {
	BrowserDriver,
	type BrowserCommand,
	type DriverAnswer,
} from "./driver.js";
import {
	BROWSER_PARTITION,
	browserSession,
	downloadSite,
	handlePermissions,
	originOf,
	saveDownloads,
	type DownloadHooks,
} from "./session.js";
import { pageOf, type BrowserFileChooser, type BrowserTab } from "./types.js";
import { isQuitting } from "../shell/lifecycle.js";
import type { RegionInstance } from "../shell/regionInstances.js";
import type { Notice } from "../shell/noticeBoard.js";
import { downloadNotice } from "./downloadNotice.js";
import type { PageDialog } from "./pageDialogs.js";
import { TabViews, type PagePlace, type ViewRect } from "./tabViews.js";
import { markBox } from "../../model/pinMark.js";
import { APP_ROOT } from "../shell/appRoot.js";
import { SHELL_ORIGIN } from "../shell/shellPageProtocol.js";
import type { ShellPalette } from "../../ipc/palette.js";
import {
	fileInside,
	localPartition,
	refuseFiles,
	serveFolder,
} from "./localFiles.js";
import { outsideLink } from "../shell/outsideLinks.js";
import { OutsideQuestions, type OutsideAsker } from "./outsideQuestions.js";
import { isHtmlFile } from "../../model/fileOpeners.js";
import { pathToFileURL } from "node:url";
import {
	AgentBrowser,
	FULL_SESSION,
	type FileApproval,
	type ZoomPlace,
	WorkspaceBrowserImpl,
} from "./workspaceBrowser.js";
import {
	nextBrowserZoom,
	readKeptZoom,
	zoomSite,
	type BrowserZoomStep,
	type KeptZoom,
} from "./zoom.js";

export interface BrowserHostPorts {
	readonly userData: string;
	/** The window, to lay pages into and to tell the page host's pages. */
	shell(): BrowserHostShell | undefined;
	/**
	 * Show a tab of a Workspace's browser in its layout (`TreeLayout.show`):
	 * at the pane that shows it, else a new one; with the keys on `focus`.
	 */
	showTab(workspaceId: string, tab: number, focus: boolean): void;
	/**
	 * An Agent started using the browser at `tab`: when no browser view is
	 * in the tab of the Agent's pane, one opens right of that pane, without
	 * the keys. With a view there, nothing: the web tab is in its strip.
	 */
	showBeside(workspaceId: string, tab: number, agentId: string): void;
	/**
	 * A Workspace's tabs came, went or are called anew: the panes showing
	 * them follow (`browserPages.ts`). Settles once the layout has them.
	 */
	tabsChanged(workspaceId: string): Promise<void>;
	workspaceExists(workspaceId: string): boolean;
	agentName(agentId: string): string;
	workspaceOfAgent(agentId: string): string | undefined;
	/** Something the person asked for by a key failed: say it to them, with what they were doing. */
	failed(error: unknown, doing?: string): void;
	/**
	 * Say something of the browser's in the notification center (a fact,
	 * with `key`, until `unsay`): a download of the person's own that
	 * ended, an Agent's download waiting for the person's answer.
	 */
	say?(notice: Notice): void;
	unsay?(key: string): void;
	/**
	 * Agent `agentId` acts on tab `tab` (`AgentBrowser.touch`): it operates
	 * the page for the rest of its turn (`AppModel.touchPage`).
	 */
	touched(workspaceId: string, tab: number, agentId: string): void;
	/**
	 * The person has the Workspace's browser (they took it over, were asked,
	 * or switched Agents off): no Agent operates its tabs.
	 */
	handedOver(workspaceId: string): void;
	/**
	 * The Agent operating tab `tab`, by id, or nobody: the model's one fact
	 * (`AppModel.touchPage`). `operationsChanged` is called when it moves.
	 */
	operator(workspaceId: string, tab: number): string | undefined;
	/**
	 * A Workspace's folder on this Mac: where its Agents' downloads are
	 * kept, and what 「確かめずに送る」 sends from. Undefined for one
	 * on a host.
	 */
	workspaceFolder(workspaceId: string): string | undefined;
	/**
	 * Ask the person, in the window and through `pane asks` / `pane answer`
	 * (`PaneService.question`): the word chosen, undefined when none was.
	 */
	askPerson(
		ask: PersonQuestion,
		gone?: AbortSignal,
	): Promise<string | undefined>;
	/**
	 * What every Agent holds until the person sets one of its grants:
	 * `[browser] agent_access` with `[secrets] agent_access`
	 * (`defaultGrants`), read at each ask. Absent, no grant.
	 */
	defaultGrants?(): readonly AgentGrant[];
	/** An Agent's grants changed: said where they are drawn (the snapshot). */
	grantsChanged?(agentId: string): void;
	/**
	 * The logins and secrets an Agent may ask to have filled, the person's
	 * approval of each, and main's redaction set (`secrets/credentials.ts`);
	 * absent, no fill (and nothing to mask).
	 */
	credentials?(): Credentials;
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
	/** The window's document: the one renderer that lays the tabs' pages. */
	readonly contents: Electron.WebContents;
	/** Whether the keys may be moved within the window now (its one gate). */
	mayMoveKeyboard(): boolean;
	/** Give the window's document the keys back, through the same gate. */
	giveDocumentKeys(): void;
	/**
	 * The same document as it is told things: with the rest of the turn
	 * (`main/shell/documentOutbox.ts`).
	 */
	readonly document: Pick<DocumentTarget, "send" | "isDestroyed">;
	/** A Workspace's page host in the document, while it has one. */
	pageHost(workspaceId: string): RegionInstance | undefined;
	/** The page host instance `id` of the document; throws for any other. */
	pageHostInstance(id: number): RegionInstance;
	/** The Workspaces whose page host has a page, a browser of theirs or not. */
	pageHostWorkspaces(): readonly string[];
}

interface Prompt {
	readonly id: number;
	readonly kind: "permission" | "external" | "dialog";
	readonly origin: string;
	readonly permission?: string;
	/** A download's file name, for the question about it. */
	readonly file?: string;
	/** What the person says can be kept for good: a site of the kept profile. */
	readonly keepable?: boolean;
	readonly url?: string;
	/** A page's dialog (`kind` "dialog"): what it asks, and whose page it is. */
	readonly dialog?: PageDialog;
	readonly answer: (
		allow: boolean,
		remember: boolean,
		text: string | undefined,
	) => void;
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
 * (`docs/browser.md`). Made again in that Workspace's browser, and no
 * other's, the first time it is made, each tab not loaded until it is
 * shown or an Agent reaches it (`BrowserTab.unloaded`).
 */
export interface KeptTabs {
	readonly urls: readonly string[];
	/**
	 * Each one's tab id, by `urls`' order: it is made again with it, so a
	 * pane that showed it shows it again (`browserPages.ts`).
	 */
	readonly ids: readonly number[];
	/**
	 * Each one's title, by `urls`' order: the strip names a tab by it while
	 * it is not loaded. `""` when it had none (or the file kept none).
	 */
	readonly titles: readonly string[];
	/** The index in `urls` of the tab in front; -1 when that was a secret one. */
	readonly front: number;
}

/** What of a browser's tabs is kept: its full-session pages, in order. */
export function keptTabs(
	tabs: readonly {
		readonly id: number;
		readonly container: number;
		readonly url: string;
		readonly title: string;
		readonly front: boolean;
	}[],
): KeptTabs {
	const kept = tabs.filter(
		(tab) => tab.container === FULL_SESSION && opensInTheBrowser(tab.url),
	);
	return {
		urls: kept.map((tab) => tab.url),
		ids: kept.map((tab) => tab.id),
		titles: kept.map((tab) => tab.title),
		front: kept.findIndex((tab) => tab.front),
	};
}

/** What a pane showing a tab is called: its title, else its address (`shownPage`). */
function tabLabel(browser: WorkspaceBrowserImpl, tab: BrowserTab): string {
	if (tab.contents.isDestroyed()) return "";
	const { url, title } = browser.shownPage(tab);
	return title !== "" && title !== url
		? title
		: url === "" || url === "about:blank"
			? "新しいタブ"
			: url;
}

/** A `KeptTabs` read back from the file, or undefined for anything else. */
function readKept(value: unknown): KeptTabs | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { urls, ids, titles, front } = value as {
		urls?: unknown;
		ids?: unknown;
		titles?: unknown;
		front?: unknown;
	};
	if (!Array.isArray(urls) || typeof front !== "number") return undefined;
	// Each page with its id; one kept with none (or one already taken) is
	// given the next free one.
	const given = Array.isArray(ids) ? ids : [];
	const named: unknown[] = Array.isArray(titles) ? titles : [];
	const taken = new Set<number>();
	const pages: { url: string; id: number | undefined; title: string }[] = [];
	urls.forEach((url, index) => {
		if (typeof url !== "string" || !opensInTheBrowser(url)) return;
		const title = named[index];
		const id = given[index];
		const usable =
			typeof id === "number" &&
			Number.isSafeInteger(id) &&
			id > 0 &&
			!taken.has(id);
		if (usable) taken.add(id);
		pages.push({
			url,
			id: usable ? id : undefined,
			title: typeof title === "string" ? title : "",
		});
	});
	let next = Math.max(0, ...taken) + 1;
	return {
		urls: pages.map((page) => page.url),
		ids: pages.map((page) => page.id ?? next++),
		titles: pages.map((page) => page.title),
		front: front < pages.length ? front : -1,
	};
}

export class BrowserHost {
	private readonly ports: BrowserHostPorts;
	private readonly browsers = new Map<string, WorkspaceBrowserImpl>();
	/**
	 * Every tab's page, a view of DevHub's window (`tabViews.ts`), laid
	 * where the document says (`lay`).
	 */
	readonly views = new TabViews({
		window: () => this.ports.shell()?.window,
		mayFocus: () => this.ports.shell()?.mayMoveKeyboard() ?? false,
		focusHost: () => {
			this.ports.shell()?.giveDocumentKeys();
		},
		focusChanged: (contents, focused) => {
			this.pageFocusChanged(contents, focused);
		},
		overlayPage: () => ({
			url: `${SHELL_ORIGIN}/page-overlay.html`,
			preload: join(APP_ROOT, "out", "preload", "pageOverlay.js"),
		}),
		tabPreload: () => join(APP_ROOT, "out", "preload", "tabPage.js"),
		seenChanged: () => {
			// The cursor is on screen where its overlay draws it, and the
			// pins over the live page in front.
			this.screenChanged();
		},
		stillTaken: (contents, url, rect) => {
			this.sendStill(contents, url, rect);
		},
	});
	private readonly drivers = new Map<string, BrowserDriver>();
	private readonly prompts = new Map<string, Prompt[]>();
	private readonly audit: AuditLog;
	private readonly storePath: string;
	private stored: Stored;
	/** Why `browser.json` was set aside at start, for the person (`read`). */
	readonly refused: string | undefined;
	/** A Workspace's browser as each of its Agents sees it (`AgentBrowser`), by Agent. */
	private readonly agentViews = new Map<string, AgentBrowser>();
	/** The Agents whose use of the browser was shown beside their pane once. */
	private readonly shownFor = new Set<string>();
	private nextPrompt = 1;
	/** Another app's links: which are being asked, which answered (`outsideQuestions.ts`). */
	private readonly outside = new OutsideQuestions();
	private nextSecret = 0;
	/** The Agents whose grants the person set, and which: this run only, while the Agent is there. */
	private readonly grantsOfAgent = new Map<string, readonly AgentGrant[]>();
	/**
	 * Whose each download is (`downloadHooks`), until it is followed: the
	 * Agent whose act began it, by id, or nobody (the person's); whether it
	 * goes to that Agent's Workspace's folder; and whether it was saved
	 * without asking, by the Agent's grant 「ファイルを確かめずに受け取る」.
	 */
	private readonly agentDownloads = new WeakMap<
		Electron.DownloadItem,
		{
			readonly agentId: string | undefined;
			readonly inFolder: boolean;
			unasked: boolean;
		}
	>();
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
					this.showFront(workspaceId, true);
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
					: this.agentBrowser(workspaceId, agentId);
			},
			version: {
				product: `Chrome/${process.versions.chrome ?? "0"}`,
				jsVersion: process.versions.v8,
			},
			mask: (text) => ports.credentials?.().redactions.apply(text) ?? text,
		});
	}

	// ------------------------------------------------------------- grants

	/**
	 * What Agent `agentId` may do — with its Workspace's browser, and the
	 * grants beside it: the person's choice for it, else the settings'
	 * (`[browser] agent_access` and `[secrets] agent_access`, as they are
	 * now: a change reaches every Agent the person has not set), else
	 * nothing. The person's first check or uncheck holds the Agent's whole
	 * list from then on. The person is never held to it: they open any
	 * container, always.
	 */
	grants(agentId: string): readonly AgentGrant[] {
		return (
			this.grantsOfAgent.get(agentId) ?? this.ports.defaultGrants?.() ?? []
		);
	}

	/**
	 * Check or uncheck one of Agent `agentId`'s grants. Left with no
	 * container grant, it stops at once (a command in flight at its next
	 * step, a held one refused, its ask answered, a script stopped); a
	 * container grant taken away closes its CDP connections. Every tab, and
	 * the person's and other Agents' use of them, is untouched.
	 */
	setGrant(agentId: string, grant: AgentGrant, on: boolean): void {
		const before = this.grants(agentId);
		const after = withGrant(before, grant, on);
		this.grantsOfAgent.set(agentId, after);
		if (before.join() === after.join()) return;
		const workspaceId = this.ports.workspaceOfAgent(agentId);
		const browser =
			workspaceId === undefined ? undefined : this.browsers.get(workspaceId);
		if (usesBrowser(before) && !usesBrowser(after)) {
			browser?.control.switchOff(agentId);
			// Its pages are not operated any more: the person's input goes there.
			if (
				workspaceId !== undefined &&
				browser !== undefined &&
				[...browser.operated().values()].includes(agentId)
			)
				this.ports.handedOver(workspaceId);
		}
		if (narrowed(before, after)) this.endpoint.revoke(agentId);
		// Its remembered approvals go with a grant to ask for them: a fill's,
		// a program's.
		if (
			(before.includes("fill_logins") && !after.includes("fill_logins")) ||
			(before.includes("secrets_for_programs") &&
				!after.includes("secrets_for_programs"))
		)
			this.ports.credentials?.().forget(agentId);
		if (workspaceId !== undefined) this.publish(workspaceId);
		this.ports.grantsChanged?.(agentId);
	}

	/** The command line's: check a grant of Agent `agentId`'s, or uncheck it. */
	toggleGrant(agentId: string, grant: AgentGrant): void {
		this.setGrant(agentId, grant, !this.grants(agentId).includes(grant));
	}

	/**
	 * What Agent `agentId` is told for want of `needed` (any container grant
	 * when undefined): what to ask the person for, by its own name.
	 */
	private refusal(agentId: string, needed?: BrowserGrant): string {
		return browserRefusal(
			this.ports.agentName(agentId),
			needed,
			(grant) => commandById(grantCommand(grant))?.label ?? grantLabel(grant),
		);
	}

	/** A Workspace's browser as one of its Agents sees it. */
	agentBrowser(workspaceId: string, agentId: string): AgentBrowser {
		let view = this.agentViews.get(agentId);
		if (view === undefined) {
			view = new AgentBrowser(
				this.browser(workspaceId),
				() => this.grants(agentId),
				{ id: agentId, label: this.ports.agentName(agentId) },
				(needed) => this.refusal(agentId, needed),
			);
			this.agentViews.set(agentId, view);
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

	/**
	 * The person takes a Workspace's browser over from its Agent: the
	 * toolbar's 引き継ぐ, the operated page's, its notice's (`control.ts`).
	 */
	takeOver(workspaceId: string): void {
		this.browsers.get(workspaceId)?.control.takeOver();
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
		const browser: WorkspaceBrowserImpl = new WorkspaceBrowserImpl({
			workspaceId,
			firstId: Math.max(0, ...(this.stored.tabs?.[workspaceId]?.ids ?? [])) + 1,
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
			pages: {
				make: (partition) => this.views.make(partition),
				end: (contents) => {
					this.views.end(contents);
				},
				preferences: () => this.views.preferences(),
			},
			targetUrl: (tab, url) => {
				this.ports.shell()?.document.send(CHANNELS.browserTargetUrl, {
					workspaceId,
					tab: tab.id,
					url,
				});
			},
			changed: () => {
				// A tab came or went, or its page shows nothing now: the pages
				// are laid again where the document last said.
				this.relay();
				const layoutFollows = this.tabsSaid(workspaceId);
				this.keep(workspaceId);
				this.comments.changed(workspaceId);
				// The tabs came or went: the panes follow first, then the
				// chrome is said. Said before, a pane showing a closed tab
				// was drawn empty until its view moved to the next one (a
				// flicker on every close, #286): the document never sees a
				// pane naming a tab its browser no longer has.
				if (layoutFollows === undefined) this.publish(workspaceId);
				else
					void layoutFollows.finally(() => {
						this.publish(workspaceId);
					});
			},
			onScreen: (): boolean => {
				// What is drawn over the page is seen, and drawing, only in
				// its overlay over the live page (`tabViews.ts`, rule e).
				const front = browser.activeTab();
				return (
					front !== undefined && this.views.overlayOnScreen(front.contents)
				);
			},
			pageOnScreen: (): boolean => {
				const front = browser.activeTab();
				return front !== undefined && this.views.pageOnScreen(front.contents);
			},
			overlay: (part) => {
				const before = this.overDrawn.get(workspaceId) ?? { pins: [] };
				this.overDrawn.set(
					workspaceId,
					"pins" in part
						? { ...before, pins: part.pins }
						: {
								...before,
								cursor: {
									state: part.cursor,
									glideMs: part.glideMs,
									glide: part.glide,
								},
							},
				);
				// Pins moved: their boxes are laid again (`relay`), which says
				// what each draws.
				if ("pins" in part) this.relay();
				else this.sayOverlays(workspaceId);
			},
			popupParent: () => this.ports.shell()?.window,
			external: (url, tab) => {
				this.external(workspaceId, url, tab.id);
			},
			keys: (tab, event, input) => {
				this.keys(tab, event, input);
			},
			history: (tab, direction) => {
				this.walk(tab, direction);
			},
			touched: (tab, agentId) => {
				this.ports.touched(workspaceId, tab.id, agentId);
			},
			operator: (tab) => this.ports.operator(workspaceId, tab.id),
			personInput: (tab, press) => {
				this.outside.personActed();
				// A press in a tab's page: its pane has the keys, and it is
				// the browser's tab in front.
				if (press) {
					browser.activate(tab.id);
					this.ports.showTab(workspaceId, tab.id, true);
				}
			},
			cameForward: (tab) => {
				this.publish(workspaceId);
				this.ports.showTab(workspaceId, tab.id, true);
			},
			zoomFor: (where, url) => this.zoomOf(workspaceId, where, url),
			zoomStep: (tab, step) => {
				this.zoom(workspaceId, tab, step);
			},
			dialogs: {
				ask: (tab, dialog, answer) =>
					this.askDialog(workspaceId, tab, dialog, answer),
			},
			files: {
				approve: (request) => this.approveFiles(workspaceId, request),
				personChooses: (tab, chooser) => {
					this.personChooses(workspaceId, tab, chooser);
				},
			},
		});
		this.browsers.set(workspaceId, browser);
		this.restore(workspaceId, browser);
		return browser;
	}

	/**
	 * Make again the tabs a Workspace's browser had when DevHub last ran, in
	 * their order, the one in front in front: in this Workspace's browser,
	 * as it is made, none of them loaded until it is shown or an Agent
	 * reaches it (`WorkspaceBrowserImpl.reopen`).
	 */
	private restore(workspaceId: string, browser: WorkspaceBrowserImpl): void {
		const kept = this.stored.tabs?.[workspaceId];
		if (kept === undefined) return;
		// Not kept again while half made: each tab is kept once it is there.
		this.restoring.add(workspaceId);
		try {
			browser.reopen(kept);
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
					id: tab.id,
					container: tab.container,
					// The page it shows, or the one it is loading: a link's tab
					// is kept from the moment it is in front, not once its
					// server has answered (#330). One not loaded yet, as it
					// was kept.
					...browser.shownPage(tab),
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
		for (const [agentId, view] of this.agentViews)
			if (view.workspaceId === workspaceId) this.agentViews.delete(agentId);
		browser.dispose();
		this.relay();
	}

	/**
	 * The kept profile's cookie jar: where the person's import from Chrome
	 * or Edge is set (`cookieImport.ts`), the same one every full-session
	 * tab uses.
	 */
	keptCookies(): Electron.Cookies {
		return this.profile().cookies;
	}

	private profile(): Electron.Session {
		this.session ??= browserSession({
			askPermission: (contents, permission, origin) =>
				this.askPermission(contents, permission, origin),
			rememberedPermission: (origin, permission) =>
				this.stored.permissions?.[origin]?.[permission],
			outside: (contents, url) => {
				this.pageLeaves(contents, url);
			},
			downloads: this.downloadHooks(),
		});
		return this.session;
	}

	/** A page's tab, and the browser it is in. */
	private tabOf(
		contents: Electron.WebContents,
	):
		| { readonly browser: WorkspaceBrowserImpl; readonly tab: BrowserTab }
		| undefined {
		for (const browser of this.browsers.values()) {
			const tab = browser.tabs().find((one) => one.contents === contents);
			if (tab !== undefined) return { browser, tab };
		}
		return undefined;
	}

	/**
	 * Where every profile's downloads go (`saveDownloads`): one of an
	 * Agent's act (`WorkspaceBrowserImpl.agentActs`) in its Workspace's
	 * folder, `.devhub/downloads` — where the Agent works, and never the
	 * person's own Downloads; anything else, and one of a Workspace on a
	 * host, in the Downloads folder.
	 */
	private downloadHooks(): DownloadHooks {
		return {
			folder: (contents, item) => {
				const found = this.tabOf(contents);
				const agentId =
					found === undefined ? undefined : found.browser.agentOf(found.tab);
				const folder =
					found === undefined
						? undefined
						: this.ports.workspaceFolder(found.browser.workspaceId);
				this.agentDownloads.set(item, {
					agentId,
					inFolder: agentId !== undefined && folder !== undefined,
					unasked: false,
				});
				if (agentId === undefined || folder === undefined)
					return electron.app.getPath("downloads");
				prepareDevhubFolder(folder);
				return join(folder, AGENT_DOWNLOADS);
			},
			allow: (contents, item) => this.allowDownload(contents, item),
			started: (contents, item, path, failure, waiting) => {
				const whose = this.agentDownloads.get(item);
				this.agentDownloads.delete(item);
				const agentId = whose?.agentId;
				const agent = agentId !== undefined;
				const unasked = whose?.unasked === true;
				const found = this.tabOf(contents);
				if (unasked && agentId !== undefined && found !== undefined)
					found.browser.audit.record({
						agentId,
						road: "page",
						tab: found.tab.id,
						url: contents.getURL(),
						action: "download",
						target: basename(path),
						outcome: "ok",
						detail: `${grantLabel("receive_files")}: マスターに聞かずに ${path} に保存`,
					});
				// The person's own that ends is said, once it was allowed:
				// one still asked about may end before the answer. An Agent's
				// saved without asking is said too: the person was not asked,
				// so they are told.
				let allowed = failure === undefined && waiting !== true;
				let ended: "completed" | "interrupted" | undefined;
				const announce = (): void => {
					if ((agent && !unasked) || !allowed || ended === undefined) return;
					this.ports.say?.(
						downloadNotice(
							{
								path,
								state: ended,
								...(unasked && agentId !== undefined
									? { by: this.ports.agentName(agentId) }
									: {}),
							},
							{
								open: async (file) => {
									const why = await electron.shell.openPath(file);
									if (why !== "")
										this.ports.failed(
											new Error(why),
											"ダウンロードしたファイルを開く",
										);
								},
								reveal: (file) => {
									electron.shell.showItemInFolder(file);
								},
							},
						),
					);
				};
				if (failure === undefined)
					item.once("done", (_event, state) => {
						if (state === "completed" || state === "interrupted") ended = state;
						announce();
					});
				const tracked =
					found?.browser.trackDownload(item, path, agent, failure, waiting) ??
					(() => undefined);
				return (said) => {
					allowed = said === undefined;
					tracked(said);
					announce();
				};
			},
		};
	}

	/**
	 * Whether a page's download may go on (`DownloadHooks.allow`): what
	 * the person said for good for its site in the kept profile, else
	 * asked in the pane of the tab, as a permission is — the person's own
	 * click and an Agent's act alike, and only the person answers.
	 */
	private allowDownload(
		contents: Electron.WebContents,
		item: Electron.DownloadItem,
	): boolean | Promise<boolean> {
		const found = this.tabOf(contents);
		if (found === undefined) {
			// No pane to ask in: not the person's no, and said as what it is.
			const failure = new Error(
				`${item.getFilename() || "ファイル"} のダウンロードは、ブラウザのタブではないページから始まったため、許可を聞けず取り消しました。`,
			);
			this.ports.failed(failure, "ダウンロード");
			throw failure;
		}
		const site = downloadSite(contents.getURL(), item.getURL());
		if (site !== undefined && contents.session === this.session) {
			const said = this.stored.permissions?.[site]?.[DOWNLOAD_PERMISSION];
			if (said !== undefined) return said;
		}
		// An Agent's own, into its Workspace's folder, with its grant
		// 「ファイルを確かめずに受け取る」: saved unasked, and said once it
		// ends (`started`). Anywhere else (a Workspace on a host: the
		// person's Downloads) the person is asked as ever.
		const whose = this.agentDownloads.get(item);
		if (
			whose?.agentId !== undefined &&
			whose.inFolder &&
			this.grants(whose.agentId).includes("receive_files")
		) {
			whose.unasked = true;
			return true;
		}
		const asked = this.askPermission(
			contents,
			DOWNLOAD_PERMISSION,
			site ?? "",
			item.getFilename() || "download",
		);
		// An Agent's download may be asked in a pane the person is not
		// looking at: said in the notification center while it waits.
		if (whose?.agentId === undefined) return asked;
		const workspaceId = found.browser.workspaceId;
		const key = `browser-download-asked:${workspaceId}:${String(this.nextPrompt - 1)}`;
		this.ports.say?.({
			key,
			level: "info",
			summary: `${site === undefined ? "ページ" : new URL(site).host} からのダウンロードが、あなたの許可を待っています。`,
			detail:
				"エージェントの操作で始まったダウンロードです。ブラウザのペインで、今回だけ許可・このサイトを常に許可・許可しないのどれかを選んでください。",
			actions: [
				{
					label: "ブラウザを表示",
					keeps: true,
					run: () => {
						this.showFront(workspaceId, true);
					},
				},
			],
		});
		const settled = (): void => {
			this.ports.unsay?.(key);
		};
		void asked.then(settled, settled);
		return asked;
	}

	/**
	 * The files Agent `agent` may send to a page of the Workspace's
	 * (`BrowserFilePorts.approve`). Each must be a file on this Mac. With the
	 * Agent's grant 「ファイルを確かめずに送る」 they are sent as named, each
	 * inside the Workspace's folder (by real path, so no link leads out of
	 * it); without it the person is asked, with the files named, and sends
	 * them, chooses others, or sends none.
	 */
	private async approveFiles(
		workspaceId: string,
		request: FileApproval,
	): Promise<readonly string[]> {
		if (request.paths.length === 0)
			throw new Error("name a file to send: --path F.");
		for (const path of request.paths) {
			let file: boolean;
			try {
				file = statSync(path).isFile();
			} catch {
				throw new Error(`${path} is not there on this Mac.`);
			}
			if (!file) throw new Error(`${path} is not a file: a page takes files.`);
		}
		if (!request.multiple && request.paths.length > 1)
			throw new Error(
				"the page's file chooser takes one file: give one --path.",
			);
		if (this.grants(request.agent.id).includes("send_files")) {
			const folder = this.ports.workspaceFolder(workspaceId);
			if (folder === undefined)
				throw new NotTheAgentsTurn(
					`the person left sending files to agents (${grantLabel("send_files")}) for files inside the workspace's folder, and this workspace's folder is on a host, not this Mac: nothing was sent. Ask the person.`,
				);
			const root = await realpath(folder);
			const inside: string[] = [];
			for (const path of request.paths) {
				const real = await fileInside(pathToFileURL(path).href, root);
				if (real === undefined)
					throw new NotTheAgentsTurn(
						`${path} is outside the workspace's folder (${root}): the person left sending files to agents (${grantLabel("send_files")}) for files inside it only, so nothing was sent. Copy the file into the folder, or ask the person.`,
					);
				inside.push(real);
			}
			return inside;
		}
		const site = originOf(request.tab.contents.getURL());
		const several = request.paths.length > 1;
		const word = await this.ports.askPerson(
			{
				who: request.agent.label,
				workspaceId,
				about: "ブラウザ",
				what: `send ${String(request.paths.length)} file(s) to ${site}`,
				title: "ファイルの送信",
				question: `${request.agent.label} が ${site} に次のファイルを送ろうとしています。\n${request.paths.join("\n")}`,
				rows: [
					{
						word: "send",
						label: several ? "これらのファイルを送る" : "このファイルを送る",
						english: several ? "Send These Files" : "Send This File",
					},
					{
						word: "choose",
						label: "別のファイルを選んで送る…",
						english: "Choose Other Files to Send…",
					},
					{ word: "deny", label: "送らない", english: "Don't Send" },
				],
			},
			request.gone,
		);
		if (word === "send") return request.paths;
		if (word === "choose") {
			const chosen = await this.chooseFiles(workspaceId, request.multiple);
			if (chosen.length === 0)
				throw new NotTheAgentsTurn(
					"the person chose no file: nothing was sent.",
				);
			return chosen;
		}
		throw new NotTheAgentsTurn(
			word === "deny"
				? "the person chose not to send the file(s): nothing was sent."
				: "the person did not answer: nothing was sent. Ask them, or try again when they are there.",
		);
	}

	/** The person's open dialog over the window, at the Workspace's folder: the files chosen, none when cancelled. */
	private async chooseFiles(
		workspaceId: string,
		multiple: boolean,
	): Promise<readonly string[]> {
		const folder = this.ports.workspaceFolder(workspaceId);
		const options: Electron.OpenDialogOptions = {
			properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
			...(folder === undefined ? {} : { defaultPath: folder }),
		};
		const window = this.ports.shell()?.window;
		const result =
			window === undefined || window.isDestroyed()
				? await electron.dialog.showOpenDialog(options)
				: await electron.dialog.showOpenDialog(window, options);
		return result.canceled ? [] : result.filePaths;
	}

	/**
	 * The person's own click opened a page's file chooser while an Agent had
	 * the page: DevHub's open dialog, and the files chosen set in the input.
	 */
	private personChooses(
		workspaceId: string,
		tab: BrowserTab,
		chooser: BrowserFileChooser,
	): void {
		void this.chooseFiles(workspaceId, chooser.multiple)
			.then(async (files) => {
				if (files.length === 0) return;
				await tab.mux.devhub(
					"DOM.setFileInputFiles",
					{ files, backendNodeId: chooser.backendNodeId },
					chooser.sessionId,
				);
			})
			.catch((error: unknown) => {
				this.ports.failed(error, "選んだファイルをページに渡す");
			});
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
		saveDownloads(session, this.downloadHooks());
		// The kept profile's fixed answers; nothing remembered, since nothing
		// of an incognito profile is kept.
		handlePermissions(
			session,
			(contents, permission, origin) =>
				this.askPermission(contents, permission, origin),
			() => undefined,
			(contents, url) => {
				this.pageLeaves(contents, url);
			},
		);
	}

	/**
	 * Chromium would have launched another app for `contents`' page
	 * (`handlePermissions`): the tab's own road, as every link out of a page
	 * takes (`WorkspaceBrowserImpl.leave`). A page that is no tab of any
	 * Workspace's is said, not asked about.
	 */
	private pageLeaves(contents: Electron.WebContents, url: string): void {
		for (const browser of this.browsers.values())
			if (browser.leave(contents, url)) return;
		console.error(
			`[devhub] browser: a page that is no tab's asked to open ${url} in another app; refused`,
		);
	}

	// -------------------------------------------------------- the window

	/**
	 * Whether a Workspace's browser page is on screen changed: what is drawn
	 * over it follows (`placeOverlay`).
	 */
	screenChanged(): void {
		for (const browser of this.browsers.values()) browser.placeOverlay();
	}

	/**
	 * Which pages Agents operate moved (`ports.operator`): a turn acted, or
	 * ended. Every browser's holds, pages and toolbar follow, a Workspace's
	 * not on screen too.
	 */
	operationsChanged(): void {
		for (const browser of this.browsers.values()) browser.operationsChanged();
		// A page held or let go is parked or hidden where no one sees it.
		this.relay();
	}

	/**
	 * The tabs Agents operate in each Workspace's browser, in its strip's
	 * order: those a pane can show (a popup is a window of its own).
	 */
	operatedTabs(): readonly {
		readonly workspaceId: string;
		readonly tabs: readonly number[];
	}[] {
		return [...this.browsers].flatMap(([workspaceId, browser]) => {
			const operated = browser.operated();
			const tabs = browser
				.tabs()
				.filter((tab) => tab.popupWindow === undefined && operated.has(tab))
				.map((tab) => tab.id);
			return tabs.length === 0 ? [] : [{ workspaceId, tabs }];
		});
	}

	/**
	 * The window's document started over (a reload, its renderer gone): the
	 * tabs' pages are as they were, and are seen again once the new
	 * document lays them; what it draws over them is said again.
	 */
	documentRestarted(): void {
		this.places = [];
		this.relay();
		for (const browser of this.browsers.values()) browser.pins.redraw();
	}

	// -------------------------------------------------------- the pages

	/** Where the document last said each page on screen is (`BrowserPlacesWire`). */
	private places: BrowserPlacesWire["pages"] = [];
	/** Each page laid last: the document's place, and where in the window it was laid. */
	private readonly laidAt = new Map<
		Electron.WebContents,
		{ readonly place: BrowserPlaceWire; readonly at: ViewRect }
	>();

	/** The tab a place names: one whose page is a view (never a popup's window). */
	private tabAt(workspaceId: string, id: number): BrowserTab | undefined {
		return this.browsers
			.get(workspaceId)
			?.tabs()
			.find((tab) => tab.id === id && tab.popupWindow === undefined);
	}

	/**
	 * The document said where the pages on screen are: each laid there,
	 * live, or covered (`BrowserPlaceWire.show`): hidden at once, its still
	 * taken and sent (`tabViews.ts`, rule f).
	 */
	private placed(wire: BrowserPlacesWire): void {
		this.places = wire.pages;
		this.relay();
	}

	/** A covered page's still, sent for the place the document gave it, if it is there still. */
	private sendStill(
		contents: Electron.WebContents,
		url: string,
		rect: ViewRect,
	): void {
		const laid = this.laidAt.get(contents);
		if (laid === undefined || laid.place.show !== "covered") return;
		const { at, place } = laid;
		if (
			at.x !== rect.x ||
			at.y !== rect.y ||
			at.width !== rect.width ||
			at.height !== rect.height
		)
			return;
		const wire: BrowserStillWire = {
			workspaceId: place.workspaceId,
			tab: place.tab,
			rect: place.rect,
			url,
		};
		this.ports.shell()?.document.send(CHANNELS.browserStill, wire);
	}

	/**
	 * Lay every page again where the document last said, as the tabs are
	 * now: one that shows nothing (its pane says why) is not seen, and one
	 * an Agent works on goes on drawing where no one sees it.
	 */
	private relay(): void {
		const shell = this.ports.shell();
		if (shell === undefined) return;
		// The document's CSS pixels are the window's at its zoom.
		const scale = shell.contents.isDestroyed()
			? 1
			: shell.contents.getZoomFactor();
		const pages: PagePlace[] = [];
		/** The tabs shown not loaded yet: loaded once they are laid (#389). */
		const shown: { browser: WorkspaceBrowserImpl; tab: BrowserTab }[] = [];
		const operated = new Set<Electron.WebContents>();
		for (const browser of this.browsers.values())
			for (const tab of browser.operated().keys()) operated.add(tab.contents);
		this.marks.clear();
		this.laidAt.clear();
		for (const place of this.places) {
			const tab = this.tabAt(place.workspaceId, place.tab);
			if (tab === undefined || tab.contents.isDestroyed()) continue;
			const rect = place.rect;
			const at = {
				x: Math.round(rect.x * scale),
				y: Math.round(rect.y * scale),
				width: Math.round(rect.width * scale),
				height: Math.round(rect.height * scale),
			};
			// A page that shows nothing (its pane says why: a problem, or
			// not loaded yet) is neither live nor a still. Shown, a tab not
			// loaded yet is loaded: its page is laid once it has come.
			const fine = tab.problem === undefined && tab.unloaded === undefined;
			if (tab.unloaded !== undefined)
				shown.push({ browser: this.browsers.get(place.workspaceId)!, tab });
			const overlay = !fine
				? undefined
				: this.overlayBoxes(place, tab, operated, at, scale);
			this.laidAt.set(tab.contents, { place, at });
			pages.push({
				contents: tab.contents,
				rect: at,
				visible: place.show === "live" && fine,
				covered: place.show === "covered" && fine,
				...(overlay === undefined ? {} : { overlay }),
			});
		}
		this.views.lay(pages, (contents) => operated.has(contents), scale);
		for (const workspaceId of this.browsers.keys())
			this.sayOverlays(workspaceId);
		// After laying: loading one says it changed, which lays again.
		for (const one of shown) one.browser.shown(one.tab);
	}

	/**
	 * What is over a page at its place (`tabViews.ts`, rule e), shown while
	 * the page is live: over an operated page, the one box over its whole
	 * place (the guard, the cursor, the pins); over the tab in front of a
	 * browser no Agent operates, one box per pin's mark (`model/pinMark.ts`),
	 * cut to the page, in the window's pixels at `rect` (its place there)
	 * and DevHub's zoom; nothing over any other.
	 */
	private overlayBoxes(
		place: BrowserPlaceWire,
		tab: BrowserTab,
		operated: ReadonlySet<Electron.WebContents>,
		rect: ViewRect,
		scale: number,
	): PagePlace["overlay"] {
		const state = place.show === "live" ? "shown" : "kept";
		if (operated.has(tab.contents)) return { state, boxes: "whole" };
		const browser = this.browsers.get(place.workspaceId);
		if (browser?.activeTab() !== tab) return undefined;
		const pins = this.overDrawn.get(place.workspaceId)?.pins ?? [];
		const marks = pins.flatMap((pin) => {
			const box = markBox(pin, rect.width / scale, rect.height / scale);
			return box === undefined ? [] : [{ pin, at: box }];
		});
		if (marks.length === 0) return undefined;
		this.marks.set(tab.contents, marks);
		return {
			state,
			boxes: marks.map(({ at }) => ({
				x: rect.x + Math.round(at.x * scale),
				y: rect.y + Math.round(at.y * scale),
				width: Math.round(at.width * scale),
				height: Math.round(at.height * scale),
			})),
		};
	}

	// ------------------------------------------------- what is over a page

	/** What main last said is drawn over each Workspace's tab in front. */
	private readonly overDrawn = new Map<
		string,
		{
			readonly cursor?: PageOverlayWire["cursor"];
			readonly pins: PageOverlayWire["pins"];
		}
	>();
	/**
	 * The pins' marks over each page no Agent operates, as its boxes were
	 * last laid (`overlayBoxes`): each box's pin, and where the box is in
	 * the page's place.
	 */
	private readonly marks = new Map<
		Electron.WebContents,
		readonly { readonly pin: DrawnPin; readonly at: PaneRect }[]
	>();
	/** What each overlay was last told, so it is told only what changed. */
	private readonly toldOverlay = new WeakMap<Electron.WebContents, string>();

	/**
	 * Tell each overlay box over a Workspace's pages what it draws: over an
	 * operated page, who operates it, and over the tab in front, the cursor
	 * and the pins; over any other, its pin's mark, where its box is.
	 */
	private sayOverlays(workspaceId: string): void {
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		const operated = browser.operated();
		const front = browser.activeTab();
		const drawn = this.overDrawn.get(workspaceId) ?? { pins: [] };
		for (const tab of browser.tabs()) {
			const boxes = this.views.overlayOf(tab.contents);
			const agentId = operated.get(tab);
			const marks = this.marks.get(tab.contents) ?? [];
			boxes.forEach((overlay, index) => {
				const mark = marks[index];
				const wire: PageOverlayWire | undefined =
					agentId !== undefined
						? {
								over: { kind: "guard", actor: this.ports.agentName(agentId) },
								...(tab === front && drawn.cursor !== undefined
									? { cursor: drawn.cursor }
									: {}),
								pins: tab === front ? drawn.pins : [],
							}
						: mark === undefined
							? undefined
							: {
									over: { kind: "mark", at: { x: mark.at.x, y: mark.at.y } },
									pins: [mark.pin],
								};
				if (wire === undefined) return;
				const said = JSON.stringify(wire);
				if (this.toldOverlay.get(overlay) === said) return;
				this.toldOverlay.set(overlay, said);
				overlay.send(CHANNELS.pageOverlay, wire);
			});
		}
	}

	/** An overlay said something: about the page it is over, and no other. */
	private overlayAct(sender: Electron.WebContents, act: PageOverlayAct): void {
		const page = this.views.pageUnder(sender);
		if (page === undefined)
			throw new Error("Only a browser page's overlay speaks for it.");
		const [workspaceId, browser] =
			[...this.browsers].find(([, one]) =>
				one.tabs().some((tab) => tab.contents === page),
			) ?? [];
		if (workspaceId === undefined || browser === undefined) return;
		switch (act.kind) {
			case "listening":
				this.toldOverlay.delete(sender);
				this.views.overlayListening(sender);
				this.sayOverlays(workspaceId);
				return;
			case "arrived":
				browser.cursor.arrived(act.glide);
				return;
			case "person-moved":
				if (browser.activeTab()?.contents === page)
					browser.cursor.personMoved();
				return;
			case "take-over":
				this.takeOver(workspaceId);
				return;
		}
	}

	/** The theme changed: every overlay wears it too. */
	themeChanged(palette: ShellPalette): void {
		for (const overlay of this.views.overlayContents())
			overlay.send(CHANNELS.themeChanged, palette);
	}

	/** A page took the keys, or let them go: the document hears which. */
	private pageFocusChanged(
		contents: Electron.WebContents,
		focused: boolean,
	): void {
		const document = this.ports.shell()?.document;
		if (document === undefined || document.isDestroyed()) return;
		let page: BrowserTabRef | undefined;
		if (focused)
			for (const [workspaceId, browser] of this.browsers) {
				const tab = browser.tabs().find((one) => one.contents === contents);
				if (tab !== undefined) page = { workspaceId, tab: tab.id };
			}
		// Only the page that holds them is said; a blur after another
		// page's focus says nothing.
		if (!focused && this.views.focused() !== undefined) return;
		document.send(CHANNELS.browserPageFocus, page ?? null);
	}

	/** The page host's pages: what they draw, and what they do. */
	install(
		handle: (
			channel: string,
			listener: (
				event: Electron.IpcMainInvokeEvent,
				...args: never[]
			) => unknown,
		) => void,
		receive: (
			channel: string,
			listener: (event: Electron.IpcMainEvent, ...args: never[]) => void,
		) => void,
	): void {
		const workspaceOf = (id: number): string => {
			const shell = this.ports.shell();
			if (shell === undefined) throw new Error("DevHub has no window.");
			return shell.pageHostInstance(id).workspaceId;
		};
		handle(CHANNELS.getPageHost, (_event, instance: number) => {
			const workspaceId = workspaceOf(instance);
			// A pane shows one of its tabs: they are made again now (loaded as each is shown).
			this.ensureBrowser(workspaceId);
			return this.pageHost(workspaceId);
		});
		handle(
			CHANNELS.pageHostAct,
			async (_event, instance: number, action: PageHostAction) => {
				await this.act(workspaceOf(instance), action);
			},
		);
		const fromDocument = (event: Electron.IpcMainEvent): boolean => {
			const shell = this.ports.shell();
			return shell !== undefined && event.sender === shell.contents;
		};
		receive(CHANNELS.browserPlaces, (event, wire: BrowserPlacesWire) => {
			if (!fromDocument(event))
				throw new Error("Only the window's document lays the browser pages.");
			this.placed(wire);
		});
		receive(CHANNELS.focusBrowserPage, (event, page: BrowserTabRef) => {
			if (!fromDocument(event))
				throw new Error("Only the window's document places the keys.");
			const tab = this.tabAt(page.workspaceId, page.tab);
			if (tab !== undefined) this.views.focus(tab.contents);
		});
		receive(CHANNELS.documentTookKeys, (event) => {
			if (!fromDocument(event))
				throw new Error("Only the window's document places the keys.");
			if (this.views.focused() !== undefined)
				this.ports.shell()?.giveDocumentKeys();
		});
		handle(CHANNELS.pageOverlayAct, (event, act: PageOverlayAct) => {
			this.overlayAct(event.sender, act);
		});
	}

	/**
	 * Tell every page host's page what it draws: each that has a page, not
	 * only each whose browser has been made — a Workspace with no tab open
	 * yet has no browser, and its switch must still say on once switched on.
	 */
	publishAll(): void {
		for (const workspaceId of new Set([
			...this.browsers.keys(),
			...(this.ports.shell()?.pageHostWorkspaces() ?? []),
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

	/**
	 * Tell one page host's page what it draws, if it has a page, when that
	 * moved: a page host is told once what it holds, and again only when it
	 * changes (a page host asks as it mounts, `CHANNELS.getPageHost`).
	 */
	publish(workspaceId: string): void {
		// The person has it, or no Agent may act: no page is operated. Said
		// to the model only while one is, so it is said once.
		const browser = this.browsers.get(workspaceId);
		const control = browser?.control.state();
		if (
			(control?.holder === "person" || control?.off === true) &&
			browser !== undefined &&
			browser.operated().size > 0
		)
			this.ports.handedOver(workspaceId);
		if (this.listeners.size > 0) {
			const chrome = this.chrome(workspaceId);
			for (const listener of this.listeners) listener(workspaceId, chrome);
		}
		const host = this.ports.shell()?.pageHost(workspaceId);
		if (host === undefined || host.isDestroyed()) return;
		const wire = this.pageHost(workspaceId);
		const said = JSON.stringify(wire);
		if (this.publishedHosts.get(host) === said) return;
		this.publishedHosts.set(host, said);
		host.send(CHANNELS.pageHostChanged, wire);
	}

	/** What each page host was last told (`publish`), by its instance. */
	private readonly publishedHosts = new WeakMap<object, string>();

	/** What a page host's page draws. */
	pageHost(workspaceId: string): PageHostWire {
		return {
			workspaceId,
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
				holder: "agent",
				operated: false,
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
		const operated = browser.operated();
		const nameOf = (tab: BrowserTab | undefined): string | undefined => {
			const agentId = tab === undefined ? undefined : operated.get(tab);
			return agentId === undefined ? undefined : this.ports.agentName(agentId);
		};
		// The tab in front says who operates it; an ask names who asked.
		const actor =
			nameOf(active) ??
			(state.ask?.agentId === undefined
				? undefined
				: this.ports.agentName(state.ask.agentId));
		const prompt = this.prompts.get(workspaceId)?.[0];
		return {
			...(comments === undefined ? {} : { comments }),
			holder: state.holder,
			operated: active !== undefined && operated.has(active),
			...(actor === undefined ? {} : { actor }),
			...(state.lastAction === undefined
				? {}
				: { lastAction: state.lastAction }),
			...(state.ask === undefined ? {} : { ask: state.ask.text }),
			connections: state.connections,
			tabs: browser.tabs().map((tab) => ({
				id: tab.id,
				...browser.shownPage(tab),
				loading: !tab.contents.isDestroyed() && tab.contents.isLoading(),
				canGoBack:
					!tab.contents.isDestroyed() &&
					tab.contents.navigationHistory.canGoBack(),
				canGoForward:
					!tab.contents.isDestroyed() &&
					tab.contents.navigationHistory.canGoForward(),
				incognito: tab.incognito,
				container: tab.container,
				...(tab.folder === undefined ? {} : { folder: tab.folder }),
				...(tab.owner === undefined || tab.containerName === undefined
					? {}
					: { owner: tab.owner, containerName: tab.containerName }),
				...(tab.problem === undefined ? {} : { problem: tab.problem }),
				...(tab.unloaded === undefined ? {} : { unloaded: true }),
				...((name) => (name === undefined ? {} : { actor: name }))(nameOf(tab)),
			})),
			...(active === undefined ? {} : { activeTab: active.id }),
			...(active === undefined
				? { url: "", title: "" }
				: browser.shownPage(active)),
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
										...(prompt.file === undefined ? {} : { file: prompt.file }),
										keepable: prompt.keepable === true,
									}
								: prompt.kind === "dialog" && prompt.dialog !== undefined
									? {
											id: prompt.id,
											kind: "dialog" as const,
											dialogType: prompt.dialog.type,
											origin: prompt.dialog.site,
											message: prompt.dialog.message,
											...(prompt.dialog.defaultText === undefined
												? {}
												: { defaultText: prompt.dialog.defaultText }),
											...(prompt.dialog.agentId === undefined
												? {}
												: {
														agent: this.ports.agentName(prompt.dialog.agentId),
													}),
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
				...(one.waiting === true ? { waiting: true as const } : {}),
			})),
		};
	}

	// ----------------------------------------------------------- the person

	/** Something the person did in a page host's page. */
	async act(workspaceId: string, action: PageHostAction): Promise<void> {
		switch (action.kind) {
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
				else browser.navigate(tab, url);
				return;
			}
			case "select-tab":
				browser.activate(action.id);
				return;
			case "close-tab":
				browser.closeTab(action.id);
				return;
			case "move-tab":
				browser.move(action.id, action.index);
				return;
			case "take-over":
				this.takeOver(workspaceId);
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
				prompt!.answer(
					action.allow,
					action.remember,
					typeof action.text === "string" ? action.text : undefined,
				);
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
				this.showFront(workspaceId, true);
				return;
		}
	}

	/**
	 * A new tab of the person's, blank, shown with the keys: a blank page's
	 * pane puts them in its address (`BrowserPage`). In the front tab's
	 * container, a new secret one (`incognito`), or container `container`
	 * (0 the full session).
	 */
	private async personsNewTab(
		workspaceId: string,
		incognito: boolean,
		container?: number,
	): Promise<void> {
		await this.browser(workspaceId).openTab("about:blank", {
			person: true,
			incognito,
			...(container === undefined ? {} : { container }),
		});
	}

	/**
	 * Back or Forward in a tab's own history: the one way a person's Back is
	 * done in a page, whatever asked — the toolbar, the key, the mouse's side
	 * button over the page, the trackpad's swipe (`historyKeys.ts` says which
	 * of them are a page's). A tab with nowhere to go stays where it is, and
	 * nothing else moves: never the window's history in its place.
	 */
	private walk(tab: BrowserTab, direction: "back" | "forward"): void {
		if (tab.contents.isDestroyed()) return;
		const history = tab.contents.navigationHistory;
		if (direction === "back") {
			if (history.canGoBack()) history.goBack();
		} else if (history.canGoForward()) history.goForward();
	}

	/** Back or Forward in the tab in front of a Workspace's browser (`walk`). */
	history(workspaceId: string, direction: "back" | "forward"): void {
		const front = this.browsers.get(workspaceId)?.activeTab();
		if (front !== undefined) this.walk(front, direction);
	}

	/**
	 * A link clicked somewhere in DevHub, opened in this Workspace's browser,
	 * on the full session: the tab already showing the page brought to the
	 * front, else a new tab in front (`openOrActivate`, `docs/browser.md`).
	 * Only a web page: any other scheme is the system's (`opensInTheBrowser`).
	 * The click is the person's: a link to another app its page then asks
	 * for (a launcher page's) is asked again, though they answered it before
	 * (`OutsideQuestions.personActed`).
	 */
	async openLink(workspaceId: string, url: string): Promise<void> {
		if (!opensInTheBrowser(url))
			throw new Error(`${url} is not a web page DevHub's browser can open.`);
		this.outside.personActed();
		// Shown at its pane with the keys as it comes forward (`cameForward`).
		await this.browser(workspaceId).openOrActivate(url, FULL_SESSION);
	}

	/**
	 * A link the pointer rests on (`CHANNELS.linkRested`): a connection to
	 * its origin, in the profile the click loads it in — `openLink`'s, or for
	 * a link in a tab's page (`inTab`) that tab's own, which its page and its
	 * popups load in — so the click's request does not wait for the name,
	 * the connection and its TLS. Only the connection: no page is fetched or
	 * drawn. A tab that has gone connects nothing.
	 */
	preconnect(url: string, inTab?: BrowserTabRef): void {
		if (!opensInTheBrowser(url)) return;
		const session =
			inTab === undefined
				? this.profile()
				: this.browsers
						.get(inTab.workspaceId)
						?.tabs()
						.find((one) => one.id === inTab.tab)?.contents.session;
		session?.preconnect({ url: new URL(url).origin, numSockets: 1 });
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
	}

	/**
	 * The tab in front of a Workspace's browser shown in its layout, with the
	 * keys on `focus`; nothing when it has none.
	 */
	private showFront(workspaceId: string, focus: boolean): void {
		const front = this.browsers.get(workspaceId)?.activeTab();
		if (front !== undefined) this.ports.showTab(workspaceId, front.id, focus);
	}

	/**
	 * A Workspace's browser tabs as the layout's subjects (`browserPages.ts`):
	 * each tab of its browser (a popup's window is never in a pane), and
	 * before it is made, or while it is making them again (`restore`, one
	 * after another), the tabs kept from the last run, by the ids they had.
	 */
	tabPages(
		workspaceId: string,
	): readonly { readonly id: string; readonly label: string }[] {
		const browser = this.browsers.get(workspaceId);
		const open = [
			...(browser === undefined
				? []
				: browser
						.tabs()
						.filter((tab) => tab.popupWindow === undefined)
						.map((tab) => ({
							id: String(tab.id),
							label: tabLabel(browser, tab),
						}))),
		];
		const kept = this.stored.tabs?.[workspaceId];
		if (
			kept === undefined ||
			(browser !== undefined && !this.restoring.has(workspaceId))
		)
			return open;
		const have = new Set(open.map((one) => one.id));
		return [
			...open,
			...kept.ids.flatMap((id, index) =>
				have.has(String(id))
					? []
					: [{ id: String(id), label: kept.urls[index]! }],
			),
		];
	}

	/** The id of a Workspace's browser's tab in front; undefined: it has none. */
	frontTab(workspaceId: string): number | undefined {
		return this.browsers.get(workspaceId)?.activeTab()?.id;
	}

	/** A new tab in a Workspace's browser, for a pane, at `url` (absent: blank): its id. */
	async newTab(workspaceId: string, url = "about:blank"): Promise<number> {
		// For a pane the person opened: shown as soon as it is a tab. Not
		// `person`: the layout puts it in the pane it is making.
		const tab = await this.browser(workspaceId).openTab(url, {
			until: "shown",
		});
		return tab.id;
	}

	/** Where a tab of a Workspace's browser is now; undefined: nowhere yet. */
	tabUrl(workspaceId: string, tab: number): string | undefined {
		const found = this.browsers
			.get(workspaceId)
			?.tabs()
			.find((one) => one.id === tab);
		const url = found === undefined ? undefined : pageOf(found).url;
		return url === undefined || url === "" || url === "about:blank"
			? undefined
			: url;
	}

	/**
	 * Make a Workspace's browser for a pane that shows one of its tabs: the
	 * tabs kept from the last run are made again, not loaded (`restore`).
	 */
	ensureBrowser(workspaceId: string): void {
		if (this.stored.tabs?.[workspaceId] !== undefined)
			this.browser(workspaceId);
	}

	/** What the layout was last told of each Workspace's tabs. */
	private readonly saidTabs = new Map<string, string>();

	/**
	 * Tell the layout a Workspace's tabs, when they changed: settles once
	 * it has them; undefined when nothing changed.
	 */
	private tabsSaid(workspaceId: string): Promise<void> | undefined {
		const said = JSON.stringify(this.tabPages(workspaceId));
		if (this.saidTabs.get(workspaceId) === said) return undefined;
		this.saidTabs.set(workspaceId, said);
		return this.ports.tabsChanged(workspaceId);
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
			await openOutside(url, "システムブラウザで開く (a tab's page)");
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
		await openOutside(
			pathToFileURL(real).href,
			"システムブラウザで開く (a local folder's page)",
		);
	}

	/** The folder of the local profile `tab` is in, if it is one (`localFiles.ts`). */
	private localRootOf(tab: BrowserTab): string | undefined {
		for (const [partition, session] of this.localProfiles)
			if (session === tab.contents.session)
				return this.localRoots.get(partition);
		return undefined;
	}

	private focusAddress(workspaceId: string): void {
		this.ports
			.shell()
			?.pageHost(workspaceId)
			?.send(CHANNELS.pageHostFocusAddress);
	}

	/**
	 * A site asks for a permission (or to download `file`): the person
	 * answers, in the pane of the tab that asked. A page that is no tab's
	 * is refused unasked. What the person says for good is kept only for a
	 * site (`origin` not empty) of the kept profile, and only there is it
	 * offered (`keepable`).
	 */
	private askPermission(
		contents: Electron.WebContents,
		permission: string,
		origin: string,
		file?: string,
	): Promise<boolean> {
		const workspaceId = [...this.browsers].find(([, browser]) =>
			browser.tabs().some((tab) => tab.contents === contents),
		)?.[0];
		if (workspaceId === undefined) return Promise.resolve(false);
		const keepable = origin !== "" && contents.session === this.session;
		return new Promise((resolve) => {
			const queue = this.prompts.get(workspaceId) ?? [];
			queue.push({
				id: this.nextPrompt++,
				kind: "permission",
				origin,
				permission,
				...(file === undefined ? {} : { file }),
				keepable,
				answer: (allow, remember) => {
					if (remember && keepable) {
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
	 * A tab's page opened a dialog (`pageDialogs.ts`): asked in the pane's
	 * question float, as a site's permission is, whosever page it is — the
	 * person may answer it even while an Agent operates the page. What is
	 * returned takes the question down (answered elsewhere, or gone).
	 */
	private askDialog(
		workspaceId: string,
		tab: BrowserTab,
		dialog: PageDialog,
		answer: (accept: boolean, text: string | undefined) => void,
	): () => void {
		const id = this.nextPrompt++;
		const queue = this.prompts.get(workspaceId) ?? [];
		queue.push({
			id,
			kind: "dialog",
			origin: dialog.site,
			dialog,
			answer: (allow, _remember, text) => {
				answer(allow, text);
			},
		});
		this.prompts.set(workspaceId, queue);
		this.publish(workspaceId);
		// The person's own page asks them: it comes forward, as a tab they
		// opened does. An Agent's waits where it is, for either of them.
		if (dialog.agentId === undefined)
			this.ports.showTab(workspaceId, tab.id, false);
		return () => {
			const left = this.prompts.get(workspaceId) ?? [];
			const index = left.findIndex((one) => one.id === id);
			if (index < 0) return;
			left.splice(index, 1);
			this.publish(workspaceId);
		};
	}

	/**
	 * A page the person follows asks to leave for another scheme: asked
	 * (one an Agent follows is refused before it gets here,
	 * `WorkspaceBrowserImpl.handOut`).
	 */
	private external(workspaceId: string, url: string, tab: number): void {
		this.askExternal(workspaceId, url, "page", tab).catch((error: unknown) => {
			// Said, not hidden: the page's link was not asked.
			console.error(
				`[devhub] browser: a page's link to another app was not asked: ${String(error)}`,
			);
		});
	}

	/**
	 * Ask the person, in `workspaceId`'s browser pane, whether to open `url`
	 * in the app its scheme names: a page's link to one (`by` the page), or
	 * a link clicked in DevHub (`shell/outsideLinks.ts`). One that is never
	 * opened outside (`file:`, `data:`, DevHub's own) is refused, not asked.
	 *
	 * The app opens here only, from the yes. Whether this is a new question
	 * is `OutsideQuestions`' to say (#201, #229, #370): one already waiting
	 * is shown where it waits, a tab's page has one question at a time
	 * (`tab`, the tab whose page asked), and a page asking by itself about
	 * what the person already answered is not asked again.
	 *
	 * A page's question is shown, never given the keys: a page asks by
	 * itself, as it loads (a kept tab as it loads), and the person's
	 * typing elsewhere is not an answer. A page asking again while its
	 * question waits changes nothing on screen. The person's own click in
	 * DevHub brings the question forward with the keys.
	 */
	async askExternal(
		workspaceId: string,
		url: string,
		by: OutsideAsker = "person",
		tab?: number,
	): Promise<void> {
		const link = outsideLink(url);
		if (link.kind === "refused") throw new Error(link.why);
		const subject = {
			url,
			...(tab === undefined ? {} : { tab: `${workspaceId} ${String(tab)}` }),
		};
		const verdict = this.outside.ask(subject, workspaceId, by);
		if (verdict.kind === "answered") return;
		if (verdict.kind === "waiting") {
			if (by === "page") return;
			this.publish(verdict.workspaceId);
			this.showFront(verdict.workspaceId, true);
			return;
		}
		// Waiting from here on, so asking again while the pane is made is
		// this question. Asked in the pane of the tab in front: a blank one
		// when it has none.
		try {
			const browser = this.browser(workspaceId);
			if (browser.activeTab() === undefined)
				await browser.openTab("about:blank");
		} catch (error) {
			this.outside.withdraw(subject);
			throw error;
		}
		const queue = this.prompts.get(workspaceId) ?? [];
		queue.push({
			id: this.nextPrompt++,
			kind: "external",
			origin: originOf(url),
			url,
			answer: (allow) => {
				this.outside.answer(subject, allow);
				if (!allow) return;
				openOutside(
					url,
					`the person's 開く (${by === "page" ? "a page's link" : "a link in DevHub"})`,
				).catch((error: unknown) => {
					this.ports.failed(error, "別のアプリのリンクを開く処理");
				});
			},
		});
		this.prompts.set(workspaceId, queue);
		this.publish(workspaceId);
		this.showFront(workspaceId, by === "person");
	}

	/**
	 * The Mac's editing keys over a page (DevHub's menu registers none,
	 * `menu.ts`): the page's own text keys, not the table's. A browser's
	 * keys for the pane's acts are rows of the binding table, run as its
	 * commands (`command`); a key the table took is not seen here.
	 */
	private keys(
		tab: BrowserTab,
		event: Electron.Event,
		input: Electron.Input,
	): void {
		if (input.type !== "keyDown") return;
		if ((event as { defaultPrevented?: boolean }).defaultPrevented) return;
		if (process.platform !== "darwin") return;
		if (!input.meta || input.alt || input.control) return;
		const editing: Record<string, () => void> = {
			c: () => tab.contents.copy(),
			x: () => tab.contents.cut(),
			v: () => tab.contents.paste(),
			a: () => tab.contents.selectAll(),
			z: () => (input.shift ? tab.contents.redo() : tab.contents.undo()),
		};
		const run = editing[input.key.toLowerCase()];
		if (run === undefined) return;
		event.preventDefault();
		run();
	}

	/** Whether `contents` is a browser tab's page: its keys are the `browser` place's. */
	isTabPage(contents: Electron.WebContents): boolean {
		for (const browser of this.browsers.values())
			if (browser.tabs().some((tab) => tab.contents === contents)) return true;
		return false;
	}

	/**
	 * The page in front of a Workspace's browser, as its commands ask
	 * (`browserCommandAvailable`): none when it has no tab. What its
	 * toolbar draws, from the same chrome.
	 */
	pageFacts(workspaceId: string): BrowserPageFacts | undefined {
		const browser = this.browsers.get(workspaceId);
		if (browser?.activeTab() === undefined) return undefined;
		return browserPageFacts(this.chrome(workspaceId));
	}

	/**
	 * A browser pane's act (`BrowserCommandId`), from its key, the command
	 * line or the toolbar's button: on the tab whose page has the keys,
	 * else the tab in front, which the toolbar's pane made its own. Answers
	 * whether it took the key: `browser_stop` with nothing under way
	 * declines, so `Esc` is the page's own then.
	 */
	command(workspaceId: string, command: BrowserCommandId): boolean {
		const failed =
			(what?: string) =>
			(error: unknown): void => {
				this.ports.failed(error, what);
			};
		switch (command) {
			case "browser_new_tab":
			case "browser_new_secret_tab":
			case "browser_new_full_session_tab":
				void this.personsNewTab(
					workspaceId,
					command === "browser_new_secret_tab",
					command === "browser_new_full_session_tab" ? 0 : undefined,
				).catch(failed());
				return true;
			case "browser_pick_element":
				void this.togglePicking(workspaceId).catch(
					failed("要素へのコメントの開始"),
				);
				return true;
		}
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return false;
		const focused = browser
			.tabs()
			.find((one) => !one.contents.isDestroyed() && one.contents.isFocused());
		if (focused !== undefined && focused !== browser.activeTab())
			browser.activate(focused.id);
		const tab = focused ?? browser.activeTab();
		if (tab === undefined || tab.contents.isDestroyed()) return false;
		switch (command) {
			case "browser_back":
				this.walk(tab, "back");
				return true;
			case "browser_forward":
				this.walk(tab, "forward");
				return true;
			case "browser_reload":
				browser.reload(tab);
				return true;
			case "browser_stop":
				if (this.comments.isPicking(workspaceId)) {
					this.comments.escape(workspaceId);
					return true;
				}
				if (!tab.contents.isLoading()) return false;
				tab.contents.stop();
				return true;
			case "browser_focus_address":
				this.focusAddress(workspaceId);
				return true;
			case "browser_close_tab":
				browser.closeTab(tab.id);
				return true;
			case "browser_next_tab":
			case "browser_previous_tab": {
				const tabs = browser.tabs();
				const index = tabs.indexOf(tab);
				const by = command === "browser_next_tab" ? 1 : tabs.length - 1;
				const next = tabs[(index + by) % tabs.length];
				if (next === undefined || next === tab) return false;
				browser.activate(next.id);
				this.ports.showTab(workspaceId, next.id, true);
				return true;
			}
			case "browser_open_in_system_browser":
				void this.toSystemBrowser(tab).catch(failed());
				return true;
			case "browser_zoom_in":
				this.zoom(workspaceId, tab, "in");
				return true;
			case "browser_zoom_out":
				this.zoom(workspaceId, tab, "out");
				return true;
			case "browser_zoom_reset":
				this.zoom(workspaceId, tab, "reset");
				return true;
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
		const view = this.agentBrowser(workspaceId, agentId);
		const off = view.control.offReason();
		if (command.verb === "cdp-endpoint") {
			if (!caller.local)
				throw new Error(
					"the CDP endpoint is on this Mac only, and you run on a host: use the 'devhub --tell browser' verbs, which work everywhere.",
				);
			if (off !== undefined) throw new NotTheAgentsTurn(off);
			const url = await this.endpoint.endpointFor(agentId);
			return {
				message: `### Result\n${url}\nYour own endpoint into DevHub's browser: connect to it with Playwright's connectOverCDP (or Playwright MCP's --cdp-endpoint) only — never install Playwright or launch a browser of your own for it. It drives this workspace's browser only, as far as your own grants reach, and closes when the person takes away a container grant of yours.`,
				data: { endpoint: url },
			};
		}
		if (command.verb === "ask") {
			if (off !== undefined) throw new NotTheAgentsTurn(off);
			// The person is asked where they will see it: the tab in front's pane.
			this.showFront(workspaceId, false);
		}
		const passive = command.verb === "status" || command.verb === "log";
		if (!passive && off !== undefined) {
			this.audit.record({
				agentId,
				road: "cli",
				action: command.verb,
				outcome: "refused",
				detail: "not granted",
			});
			throw new NotTheAgentsTurn(off);
		}
		let driver = this.drivers.get(agentId);
		if (driver === undefined) {
			driver = new BrowserDriver(
				view,
				() => view.control.offReason(),
				() => this.grants(agentId),
				{
					credentials: this.ports.credentials?.(),
					toggle: (grant) =>
						commandById(grantCommand(grant))?.label ?? grantLabel(grant),
				},
			);
			this.drivers.set(agentId, driver);
		}
		const answer = await driver.run(command, {
			agentId,
			agentName: this.ports.agentName(agentId),
			local: caller.local,
			cwd: caller.cwd,
			...(caller.gone === undefined ? {} : { gone: caller.gone }),
		});
		// The Agent started using the browser: the person sees it beside
		// the Agent's pane, once; closed, it is not opened again.
		const using = driver.currentTab();
		if (!passive && using !== undefined && !this.shownFor.has(agentId)) {
			this.shownFor.add(agentId);
			this.ports.showBeside(workspaceId, using, agentId);
		}
		return answer;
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
		for (const agentId of new Set([
			...this.drivers.keys(),
			...this.agentViews.keys(),
		])) {
			if (!agents.has(agentId)) this.agentGone(agentId);
		}
	}

	/**
	 * An Agent went: its driver and its CDP token go too, and its containers
	 * with every tab in them.
	 */
	agentGone(agentId: string): void {
		this.drivers.get(agentId)?.dispose();
		this.drivers.delete(agentId);
		this.endpoint.revoke(agentId);
		this.shownFor.delete(agentId);
		this.grantsOfAgent.delete(agentId);
		const view = this.agentViews.get(agentId);
		this.agentViews.delete(agentId);
		if (view !== undefined)
			this.browsers.get(view.workspaceId)?.closeOwned(agentId);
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
			"ブラウザのサイトの許可、残したタブ、ズームは空から始めます",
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
		// grants are per Agent and kept for the run only.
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
