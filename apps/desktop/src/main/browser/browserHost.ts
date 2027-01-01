/**
 * DevHub's browser, as the app holds it (`docs/browser.md`): one
 * `WorkspaceBrowser` per Workspace, made the first time it is needed, and
 * what they share: the profiles (`browserProfiles.ts`), what is kept across a
 * restart (`browserFile.ts`), where the pages are in the window
 * (`pagesLaid.ts`), what the person is asked (`pageQuestions.ts`) and what
 * files pass (`pageFiles.ts`), and the Agents, by the one way in
 * (`browserAgents.ts`). Here are the browsers themselves, what the pane is
 * told of each, and the person's acts on them.
 */

import type { PageAddress } from "../../model/browserStates.js";
import { COPY_PERMISSION } from "../shell/defaultPermissions.js";
import { joined } from "../../model/japaneseSpacing.js";
import { ALL_A_SITE_LEFT, siteCalled } from "../../model/site.js";
import type { PageId, AgentId, WorkspaceId } from "../../model/ids.js";
import type { PageOf } from "../../model/page.js";
import { commandLabel } from "../../model/commands.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import {
	containerLabel,
	FULL_SESSION,
	keeps,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { failureStack } from "../../model/failure.js";
import { siteAt } from "./documentGuard.js";
import { clearSite } from "./siteData.js";
import { Listeners } from "../../model/listeners.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER_CALLS, type BrowserTabRef } from "../../ipc/browser.js";
import {
	PAGE_HOST_CALLS,
	type KnownAddressWire,
	type BrowserChromeWire,
	type PageHostAction,
	type PageHostWire,
} from "../../ipc/pageHost.js";
import {
	PAGE_OVERLAY_CALLS,
	type PageOverlayAct,
} from "../../ipc/pageOverlay.js";
import { type BrowserCommandId } from "../../model/browserCommands.js";
import type { BrowserTrail } from "../../model/browserTrail.js";
import { isHtmlFile } from "../../model/fileOpeners.js";
import type { AgentGrant } from "../../model/grants.js";
import type { ClosedWebPage } from "../../model/recentlyClosed.js";
import { Refusal } from "../../model/refusal.js";
import { webAddress, pageOutside } from "../../model/outsideLinks.js";
import { electron } from "../electron.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { changed } from "../pageStates.js";
import { type Questions, CANCEL_ROW } from "../questions/questions.js";
import type { Credentials } from "../secrets/credentials.js";
import { preloadPath } from "../shell/appRoot.js";
import type { DocumentOutbox } from "../shell/documentOutbox.js";
import { isQuitting } from "../shell/lifecycle.js";
import type { BoardNotice } from "../shell/noticeBoard.js";
import type { RegionInstance } from "../shell/regionInstances.js";
import { SHELL_ORIGIN } from "../shell/shellPageProtocol.js";
import { openOutside } from "../shell/systemHandoff.js";
import { AppendedFile } from "../storage/appendedFile.js";
import { opensInTheBrowser } from "./addresses.js";
import {
	isBlankTab,
	notAnAddress,
	personUrl,
} from "../../model/browserAddress.js";
import { AuditLog } from "./audit.js";
import { BrowserAgents } from "./browserAgents.js";
import { BrowserComments, type CommentTarget } from "./browserComments.js";
import { BrowserFile, keptTabs, type SitePermissions } from "./browserFile.js";
import { BrowserProfiles } from "./browserProfiles.js";
import { chromeOf, browserTabPlace } from "./chrome.js";
import { PageFinds } from "./pageFind.js";
import { fileInside } from "./localFiles.js";
import { PageFiles } from "./pageFiles.js";
import { PageQuestions } from "./pageQuestions.js";
import { PagesLaid } from "./pagesLaid.js";
import { TabSleep } from "./tabSleep.js";
import { SiteZoom } from "./siteZoom.js";
import { TabViews } from "./tabViews.js";
import { commentPictures } from "./comments.js";
import { RunPictures } from "./runPictures.js";
import { inAPane, pageOf, type BrowserTab } from "./types.js";
import { WorkspaceBrowserImpl, type PlacedTab } from "./workspaceBrowser.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import type { PageEntry } from "../pane/ports.js";
import type { ZoomStep } from "../../model/terminalZoom.js";

export interface BrowserHostPorts {
	readonly userData: string;
	/** The window, to lay pages into and to tell the page host's pages. */
	shell(): BrowserHostShell | undefined;
	/**
	 * Show a tab of a Workspace's browser in its layout (`TreeLayout.show`):
	 * at the pane that shows it, else a new one; with the keys on `focus`.
	 */
	showTab(workspaceId: WorkspaceId, tabId: PageId, focus: boolean): void;
	/**
	 * An Agent started using the browser at `tab`: when no browser view is
	 * in the tab of the Agent's pane, one opens right of that pane, without
	 * the keys. With a view there, nothing: the web tab is in its strip.
	 */
	showBeside(workspaceId: WorkspaceId, tabId: PageId, agentId: AgentId): void;
	/**
	 * A Workspace's tabs came, went or are called anew: the panes showing
	 * them follow (`browserPages.ts`). Settles once the layout has them.
	 */
	tabsChanged(workspaceId: WorkspaceId): Promise<void>;
	/** The person closed a tab of the full session that was at `url`: it can be opened again. */
	tabClosed(workspaceId: WorkspaceId, page: ClosedWebPage, label: string): void;
	/** The web pages of a Workspace the person closed and can open again, the last first. */
	closedPages(workspaceId: WorkspaceId): readonly PageAddress[];
	workspaceExists(workspaceId: WorkspaceId): boolean;
	agentName(agentId: AgentId): string;
	workspaceOfAgent(agentId: AgentId): WorkspaceId | undefined;
	/** Something the person asked for by a key failed: say it to them, with what they were doing. */
	failed(error: unknown, doing?: string): void;
	/**
	 * Say something of the browser's in the notification center (a fact,
	 * with `key`, until `unsay`): a download of the person's own that
	 * ended, an Agent's download waiting for the person's answer.
	 */
	say(notice: BoardNotice): void;
	unsay(key: string): void;
	/**
	 * Agent `agentId` acts on tab `tab` (`AgentBrowser.touch`): it operates
	 * the page for the rest of its turn (`AppModel.touchPage`).
	 */
	touched(workspaceId: WorkspaceId, tabId: PageId, agentId: AgentId): void;
	/**
	 * The person has the Workspace's browser (they took it over, were asked,
	 * or switched Agents off): no Agent operates its tabs.
	 */
	handedOver(workspaceId: WorkspaceId): void;
	/**
	 * The Agent operating tab `tab`, by id, or nobody: the model's one fact
	 * (`AppModel.touchPage`). `operationsChanged` is called when it moves.
	 */
	operator(workspaceId: WorkspaceId, tabId: PageId): AgentId | undefined;
	/**
	 * A Workspace's folder on this Mac: where its Agents' downloads are
	 * kept, and what 「確かめずに送る」 sends from. Undefined for one
	 * on a host.
	 */
	workspaceFolder(workspaceId: WorkspaceId): string | undefined;
	/** Every question DevHub puts to the person (`questions/questions.ts`). */
	readonly questions: Pick<
		Questions,
		"put" | "standing" | "answer" | "withdraw" | "act" | "pick"
	>;
	/**
	 * What the settings let every Agent do, under what the person set on it:
	 * `[browser] agent_access` with `[secrets] agent_access`
	 * (`defaultGrants`), read at each ask.
	 */
	defaultGrants(): readonly AgentGrant[];
	/** `[browser] sleep_minutes`, read at each look. */
	sleepMinutes(): number;
	/** An Agent's grants changed: said where they are drawn (the snapshot). */
	grantsChanged(agentId: AgentId): void;
	/**
	 * The logins and secrets an Agent may ask to have filled, the person's
	 * approval of each (`secrets/credentials.ts`).
	 */
	credentials(): Credentials;
	/**
	 * The Agent the person's comments on a page go to: the one beside the
	 * Workspace's pages (`AppModel.agentBeside`).
	 */
	commentTarget(workspaceId: WorkspaceId): CommentTarget | undefined;
	/**
	 * Queue the comments' message for the Agent, origin `browser-comments`,
	 * the pictures as its image blocks; `done` told whether it was delivered.
	 */
	deliverComments(
		agentId: AgentId,
		text: string,
		pictures: readonly string[],
		done: (delivered: boolean) => void,
	): void;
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
	/** The window's document has the keys, taken from a frame of its own. */
	documentHasKeys(): void;
	/**
	 * The same document as it is told things: with the rest of the turn
	 * (`main/shell/documentOutbox.ts`).
	 */
	readonly document: Pick<DocumentOutbox, "tell" | "isDestroyed">;
	/** A Workspace's page host in the document, while it has one. */
	pageHost(workspaceId: WorkspaceId): RegionInstance | undefined;
	/** The page host instance `id` of the document; throws for any other. */
	pageHostInstance(id: unknown): RegionInstance;
}

const browserPage = (id: PageId): PageOf<"browser"> => ({
	id,
	content: { kind: "browser" },
});

export class BrowserHost {
	private readonly ports: BrowserHostPorts;
	private readonly browsers = new Map<WorkspaceId, WorkspaceBrowserImpl>();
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
			preload: preloadPath("pageOverlay"),
		}),
		tabPreload: () => preloadPath("tabPage"),
		seenChanged: () => {
			// The cursor is on screen where its overlay draws it, and the
			// pins over the live page in front.
			this.screenChanged();
		},
		stillTaken: (contents, url, rect) => {
			this.laid.sendStill(contents, url, rect);
		},
	});
	private readonly audit: AuditLog;
	/** What is kept across a restart (`browser.json`). */
	private readonly file: BrowserFile;
	private readonly siteZoom: SiteZoom;
	private readonly profiles: BrowserProfiles;
	/** Where the pages are, and what is over them. */
	private readonly laid: PagesLaid;
	/** Puts the tabs no one uses to sleep. */
	private readonly sleep: TabSleep;
	private readonly files: PageFiles;
	/** What the pages have the person asked. */
	readonly questions: PageQuestions;
	/** The find bars over the tabs' pages. */
	private readonly finds = new PageFinds((contents) => {
		const at = this.tabOf(contents);
		if (at !== undefined) this.publish(at.browser.workspaceId);
	});
	/** The Agents: their grants, and their way in. */
	readonly agents: BrowserAgents;
	/** The person's comments on elements of pages (`docs/browser.md`, "Comments on a page"). */
	readonly comments: BrowserComments;
	/** The pictures of pages that are not kept: this run's. */
	private readonly runPictures: RunPictures;

	constructor(ports: BrowserHostPorts) {
		this.ports = ports;
		this.file = new BrowserFile(ports.userData);
		this.runPictures = new RunPictures(ports.userData);
		this.siteZoom = new SiteZoom(this.file);
		this.audit = new AuditLog(
			new AppendedFile(
				join(ports.userData, STATE_FILES.browserAudit),
				"エージェントがブラウザでしたことの記録",
			),
		);
		const { browsers } = this;
		const agentName = (agentId: AgentId): string => ports.agentName(agentId);
		const publish = (workspaceId: WorkspaceId): void => {
			this.publish(workspaceId);
		};
		const showFront = (workspaceId: WorkspaceId, focus: boolean): void => {
			this.showFront(workspaceId, focus);
		};
		const failed = (error: unknown, doing?: string): void => {
			ports.failed(error, doing);
		};
		this.laid = new PagesLaid({
			browsers,
			views: this.views,
			shell: () => ports.shell(),
			agentName,
		});
		this.sleep = new TabSleep({
			browsers,
			onScreen: (tab) => this.laid.shows(tab.contents),
			after: () => ports.sleepMinutes() * 60_000,
		});
		this.sleep.start();
		this.questions = new PageQuestions({
			questions: ports.questions,
			agentName,
			tabOf: (contents) => this.tabOf(contents),
			keepForGood: (site, permission, allowed) => {
				this.file.keepPermission(site, permission, allowed);
			},
			publish,
			showTab: (workspaceId, tabId, focus) => {
				ports.showTab(workspaceId, tabId, focus);
			},
			showFront,
			ensureTab: async (workspaceId) => {
				const browser = this.browser(workspaceId);
				if (browser.activeTab() === undefined)
					await browser.openTab("about:blank");
			},
			failed,
		});
		this.agents = new BrowserAgents({
			browser: (workspaceId) => this.browser(workspaceId),
			existing: (workspaceId) => browsers.get(workspaceId),
			audit: this.audit,
			workspaceExists: (workspaceId) => ports.workspaceExists(workspaceId),
			workspaceOfAgent: (agentId) => ports.workspaceOfAgent(agentId),
			workspaceFolder: (workspaceId) => ports.workspaceFolder(workspaceId),
			agentName,
			defaultGrants: () => ports.defaultGrants(),
			grantsChanged: (agentId) => {
				ports.grantsChanged(agentId);
			},
			credentials: () => ports.credentials(),
			handedOver: (workspaceId) => {
				ports.handedOver(workspaceId);
			},
			showBeside: (workspaceId, tabId, agentId) => {
				ports.showBeside(workspaceId, tabId, agentId);
			},
			showFront,
			publish,
		});
		this.files = new PageFiles({
			questions: ports.questions,
			tabOf: (contents) => this.tabOf(contents),
			workspaceFolder: (workspaceId) => ports.workspaceFolder(workspaceId),
			agentName,
			grants: (agentId) => this.agents.grants(agentId),
			askPermission: (...asked) => this.questions.askPermission(...asked),
			permission: (site, permission) => this.file.permission(site, permission),
			window: () => ports.shell()?.window,
			showFront,
			say: (notice) => {
				ports.say(notice);
			},
			unsay: (key) => {
				ports.unsay(key);
			},
			failed,
		});
		this.profiles = new BrowserProfiles(
			{
				askPermission: (contents, permissions, origin) =>
					this.questions.askPermission(contents, permissions, origin).allowed,
				heldPermission: (contents, permission, origin) =>
					permission === COPY_PERMISSION
						? this.mayCopy(contents)
						: this.questions.heldPermission(contents, permission, origin),
				rememberedPermission: (origin, permission) =>
					this.file.permission(origin, permission),
				outside: (contents, url) => {
					this.pageLeaves(contents, url);
				},
				downloads: this.files.downloads(),
			},
			this.file,
		);
		this.comments = new BrowserComments(
			{
				folder: commentPictures(ports.userData),
				runPictures: this.runPictures,
				browser: (workspaceId) => this.browser(workspaceId),
				existing: (workspaceId) => this.browsers.get(workspaceId),
				publish: (workspaceId) => this.publish(workspaceId),
				showChrome: (workspaceId) => {
					this.showFront(workspaceId, true);
				},
				target: (workspaceId) => ports.commentTarget(workspaceId),
				deliver: (agentId, text, pictures, done) => {
					ports.deliverComments(agentId, text, pictures, done);
				},
				save: (all) => {
					this.file.keepComments(all);
				},
			},
			this.file.comments(),
			this.file.read,
		);
	}

	/**
	 * Whether the page may write to the clipboard by itself: not while it
	 * holds a secret DevHub filled in and an Agent has it (`clipboardKept.ts`).
	 */
	private mayCopy(contents: Electron.WebContents): boolean {
		const found = this.tabOf(contents);
		return (
			found === undefined ||
			!found.tab.mux.guard.locked() ||
			found.browser.operatorOf(found.tab) === undefined
		);
	}

	/** DevHub quits: nothing of a page that is not kept stays. */
	quit(): void {
		this.sleep.stop();
		this.runPictures.end();
	}

	/** Why `browser.json` was set aside at start, for the person (`BrowserFile`). */
	get refused(): FileSaid | undefined {
		return this.file.refused;
	}

	/**
	 * The command line's and `Cmd+Shift+C`'s: pick an element of the page in
	 * front to comment on, or stop picking.
	 */
	async togglePicking(workspaceId: WorkspaceId): Promise<void> {
		if (this.comments.isPicking(workspaceId))
			this.comments.stopPicking(workspaceId);
		else await this.comments.startPicking(workspaceId);
	}

	/**
	 * The person takes a Workspace's browser over from its Agent: the
	 * toolbar's 引き継ぐ, the operated page's, its notice's (`control.ts`).
	 */
	takeOver(workspaceId: WorkspaceId): void {
		this.browsers.get(workspaceId)?.control.takeOver();
	}

	/** `Cmd+Q Cmd+T`: take over a Workspace's browser, or hand it back. */
	toggleTakeOver(workspaceId: WorkspaceId): void {
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		browser.control.toggle();
	}

	// ------------------------------------------------------------ browsers

	/** A Workspace's browser, made the first time it is asked for. */
	browser(workspaceId: WorkspaceId): WorkspaceBrowserImpl {
		const known = this.browsers.get(workspaceId);
		if (known !== undefined) return known;
		const browser: WorkspaceBrowserImpl = new WorkspaceBrowserImpl({
			workspaceId,
			firstNumber:
				Math.max(
					0,
					...(this.file.tabs(workspaceId)?.tabs ?? []).map(
						({ number }) => number,
					),
				) + 1,
			profile: this.profiles.full(),
			incognitoProfile: (container) =>
				this.profiles.secret(workspaceId, container),
			localProfile: (root) => this.profiles.folder(root),
			audit: this.audit,
			pages: {
				make: (partition) => this.views.make(partition),
				end: (contents) => {
					this.views.end(contents);
				},
				preferences: () => this.views.preferences(),
			},
			targetUrl: (tab, url) => {
				this.ports.shell()?.document.tell(BROWSER_CALLS.onBrowserTargetUrl, {
					workspaceId,
					pageId: tab.id,
					url,
				});
			},
			changed: () => {
				// A tab came or went, or its page shows nothing now: the pages
				// are laid again where the document last said.
				this.laid.relay();
				const layoutFollows = this.tabsSaid(workspaceId);
				this.keep(workspaceId);
				this.comments.changed(workspaceId);
				// The tabs came or went: the panes follow first, then the
				// chrome is said. Said before, a pane showing a closed tab
				// was drawn empty until its view moved to the next one (a
				// flicker on every close): the document never sees a
				// pane naming a tab its browser no longer has.
				if (layoutFollows === undefined) this.publish(workspaceId);
				else
					void layoutFollows.finally(() => {
						this.publish(workspaceId);
					});
			},
			isOnScreen: (tab) =>
				tab.popupWindow?.isVisible() ?? this.laid.shows(tab.contents),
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
				this.laid.draw(workspaceId, part);
			},
			popupParent: () => this.ports.shell()?.window,
			external: (url, tab) => {
				this.questions.external(workspaceId, url, tab.id);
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
			clearSite: (session, site) => this.clearSite(session, site),
			personInput: (tab, press) => {
				this.questions.personActed();
				// A press in a tab's page: its pane has the keys, and it is
				// the browser's tab in front.
				if (press) {
					this.bringForward(workspaceId, browser, tab.id);
				}
			},
			pressing: (tab) => {
				void this.comments.pressed(workspaceId, tab).catch((error: unknown) => {
					console.warn(
						"[devhub] browser: where a press while picking went is not known:",
						failureStack(error),
					);
				});
			},
			cameForward: (tab) => {
				this.publish(workspaceId);
				this.ports.showTab(workspaceId, tab.id, true);
			},
			zoomFor: (container, url) =>
				this.siteZoom.factor(workspaceId, container, url),
			zoomStep: (tab, step) => {
				this.zoom(workspaceId, tab, step);
			},
			dialogs: {
				ask: (tab, dialog, answer) =>
					this.questions.askDialog(workspaceId, tab, dialog, answer),
			},
			handover: {
				questions: this.ports.questions,
				agentName: (agentId) => this.ports.agentName(agentId),
			},
			files: {
				approve: (request) => this.files.approve(workspaceId, request),
				personChooses: (tab, chooser) => {
					this.files.personChooses(workspaceId, tab, chooser);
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
	private restore(
		workspaceId: WorkspaceId,
		browser: WorkspaceBrowserImpl,
	): void {
		const kept = this.file.tabs(workspaceId);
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

	private readonly restoring = new Set<WorkspaceId>();
	/** Every Workspace `prune` has been told is open, this run. */
	private readonly seenOpen = new Set<WorkspaceId>();
	/** Keep a Workspace's tabs for the next run, when they changed. */
	private keep(workspaceId: WorkspaceId): void {
		const browser = this.browsers.get(workspaceId);
		if (
			browser === undefined ||
			// DevHub quitting: tabs going with it are not tabs the person closed.
			isQuitting() ||
			this.restoring.has(workspaceId)
		)
			return;
		const active = browser.activeTab();
		this.file.keepTabs(
			workspaceId,
			keptTabs(
				browser
					.tabs()
					.filter(inAPane)
					.map((tab) => ({
						id: tab.id,
						number: tab.number,
						container: tab.container,
						// The page it shows, or the one it is loading: a link's tab
						// is kept from the moment it is in front, not once its
						// server has answered. One not loaded yet, as it
						// was kept.
						...browser.shownPage(tab),
						trail: browser.trail(tab),
						front: tab === active,
					})),
			),
		);
	}

	/** The person zoomed a tab's page (`siteZoom.ts`). */
	zoom(workspaceId: WorkspaceId, tab: BrowserTab, step: ZoomStep): void {
		const browser = this.browsers.get(workspaceId);
		if (browser !== undefined) this.siteZoom.step(browser, tab, step);
	}

	/** What the person said of sites for good, for Settings ▸ 信頼. */
	get sitePermissions(): SitePermissions {
		return this.file;
	}

	/** The last pane showing a Workspace's browser was closed: what waited there for the person goes. */
	paneClosed(workspaceId: WorkspaceId): void {
		this.questions.paneClosed(workspaceId);
		this.browsers.get(workspaceId)?.control.paneClosed();
	}

	/** A Workspace closed: its tabs go with it. */
	forget(workspaceId: WorkspaceId): void {
		this.file.forget(workspaceId);
		this.comments.forget(workspaceId);
		const browser = this.browsers.get(workspaceId);
		if (browser === undefined) return;
		this.browsers.delete(workspaceId);
		this.agents.workspaceClosed(workspaceId);
		browser.dispose();
		this.questions.withdraw(workspaceId);
		this.laid.relay();
	}

	/**
	 * The kept profile's cookie jar: where the person's import from Chrome
	 * or Edge is set (`cookieImport.ts`), the same one every full-session
	 * tab uses.
	 */
	keptCookies(): Electron.Cookies {
		return this.profiles.kept().cookies;
	}

	/** A page's tab, and the browser it is in. */
	private tabOf(contents: Electron.WebContents): PlacedTab | undefined {
		for (const browser of this.browsers.values()) {
			const tab = browser.tabs().find((one) => one.contents === contents);
			if (tab !== undefined) return { browser, tab };
		}
		return undefined;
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
		// A page held or let go is drawn unseen, or hidden, where no one sees it.
		this.laid.relay();
	}

	/** Which Agent is beside a Workspace's pages may have moved: whom its comments go to. */
	commentTargetsMoved(): void {
		this.comments.targetsMoved();
	}

	/**
	 * The tabs Agents operate in each Workspace's browser, in its strip's
	 * order: those a pane can show (a popup is a window of its own).
	 */
	operatedTabs(): readonly {
		readonly workspaceId: WorkspaceId;
		readonly tabIds: readonly PageId[];
	}[] {
		return [...this.browsers].flatMap(([workspaceId, browser]) => {
			const operated = browser.operated();
			const tabIds = browser
				.tabs()
				.filter((tab) => inAPane(tab) && operated.has(tab))
				.map((tab) => tab.id);
			return tabIds.length === 0 ? [] : [{ workspaceId, tabIds }];
		});
	}

	/**
	 * The window's document started over (a reload, its renderer gone): the
	 * tabs' pages are as they were, and are seen again once the new
	 * document lays them; what it draws over them is said again.
	 */
	documentRestarted(): void {
		this.laid.restarted();
		for (const browser of this.browsers.values()) browser.pins.redraw();
	}

	// -------------------------------------------------------- the pages

	/** An overlay said something: about the page it is over, and no other. */
	private overlayAct(sender: Electron.WebContents, act: PageOverlayAct): void {
		const page = this.views.pageUnder(sender);
		if (page === undefined)
			throw new Error("Only a browser page's overlay speaks for it.");
		const browser = this.tabOf(page)?.browser;
		if (browser === undefined) return;
		switch (act.kind) {
			case "listening":
				this.laid.listening(browser.workspaceId, sender);
				return;
			case "arrived":
				browser.cursor.arrived(act.glide);
				return;
			case "person-moved":
				if (browser.activeTab()?.contents === page)
					browser.cursor.personMoved();
				return;
			case "take-over":
				browser.control.takeOver();
				return;
		}
	}

	/** A page took the keys, or let them go: the document hears which. */
	private pageFocusChanged(
		contents: Electron.WebContents,
		focused: boolean,
	): void {
		const document = this.ports.shell()?.document;
		if (document === undefined || document.isDestroyed()) return;
		const found = focused ? this.tabOf(contents) : undefined;
		const page: BrowserTabRef | undefined =
			found === undefined
				? undefined
				: { workspaceId: found.browser.workspaceId, pageId: found.tab.id };
		// Only the page that holds them is said; a blur after another
		// page's focus says nothing.
		if (!focused && this.views.focused() !== undefined) return;
		document.tell(BROWSER_CALLS.onBrowserPageFocus, page);
	}

	/** What the page hosts, the overlays and the document ask of it, answered on `ipc`. */
	install(ipc: PageAnswers): void {
		answerCalls(
			ipc,
			PAGE_HOST_CALLS,
			{
				onPageHost: ({ workspaceId }) => {
					// A pane shows one of its tabs: those kept from the last run are made
					// again as it begins to listen (loaded as each is shown). Read again,
					// they are there, and a Workspace that was closed has none kept.
					this.ensureBrowser(workspaceId);
					return this.pageHost(workspaceId);
				},
				getKnownAddresses: ({ workspaceId }, tabId) =>
					this.knownAddresses(workspaceId, tabId),
				act: async ({ workspaceId }, action) => {
					await this.act(workspaceId, action);
				},
			},
			(id) => {
				const shell = this.ports.shell();
				if (shell === undefined) throw new Error("DevHub has no window.");
				return shell.pageHostInstance(id);
			},
		);
		answerCalls(
			ipc,
			BROWSER_CALLS,
			{
				browserPlaces: (places) => {
					this.laid.placed(places);
				},
				focusBrowserPage: ({ workspaceId, pageId }) => {
					const page = this.laid.tabAt(workspaceId, pageId);
					if (page !== undefined) this.views.focus(page.contents);
				},
				documentTookKeys: () => {
					if (this.views.focused() !== undefined)
						this.ports.shell()?.giveDocumentKeys();
					else this.ports.shell()?.documentHasKeys();
				},
				linkRested: (url, inTab) => {
					this.preconnect(url, inTab);
				},
			},
			() => this.ports.shell()?.contents,
		);
		answerCalls(ipc, PAGE_OVERLAY_CALLS, {
			act: (overlay, act) => {
				this.overlayAct(overlay, act);
			},
		});
	}

	private readonly listeners = new Listeners<
		(workspaceId: WorkspaceId, chrome: BrowserChromeWire) => void
	>();

	/** Hear every Workspace's browser as it is published (the phone's). */
	onChanged(
		listener: (workspaceId: WorkspaceId, chrome: BrowserChromeWire) => void,
	): () => void {
		return this.listeners.add(listener);
	}

	/**
	 * What a Workspace's browser holds moved, or may have: its page host, if
	 * it has one, is told how it stands, and so is whoever hears them all.
	 */
	publish(workspaceId: WorkspaceId): void {
		// The person has it, or no Agent may act: no page is operated. Said
		// to the model only while one is, so it is said once.
		const browser = this.browsers.get(workspaceId);
		if (
			browser !== undefined &&
			(browser.control.personHolds() || browser.control.state().off) &&
			browser.operated().size > 0
		)
			this.ports.handedOver(workspaceId);
		if (this.listeners.size > 0) {
			const chrome = this.chrome(workspaceId);
			this.listeners.tell(workspaceId, chrome);
		}
		const host = this.ports.shell()?.pageHost(workspaceId);
		if (host !== undefined) changed(PAGE_HOST_CALLS.onPageHost, host);
	}

	/** What a page host's page draws. */
	pageHost(workspaceId: WorkspaceId): PageHostWire {
		return {
			workspaceId,
			browser: this.chrome(workspaceId),
		};
	}

	/** A Workspace's browser as its toolbar draws it: never made by asking. */
	chrome(workspaceId: WorkspaceId): BrowserChromeWire {
		return chromeOf(this.browsers.get(workspaceId), {
			comments: this.comments.wire(workspaceId),
			prompts: this.questions.prompts(workspaceId),
			agentName: (agentId) => this.ports.agentName(agentId),
			foundOn: (tab) => this.finds.foundOn(tab),
		});
	}

	// ----------------------------------------------------------- the person

	/** Something the person did in a page host's page. */
	async act(workspaceId: WorkspaceId, action: PageHostAction): Promise<void> {
		switch (action.kind) {
			case "comment-edit":
				this.comments.edit(workspaceId, action.id, action.text);
				return;
			case "comment-remove":
				this.comments.remove(workspaceId, action.id);
				return;
			case "comment-send":
				this.comments.send(workspaceId, action.texts);
				return;
		}
		const browser = this.browser(workspaceId);
		const tab = browser.activeTab();
		switch (action.kind) {
			case "navigate": {
				const url = personUrl(action.url);
				if (url === undefined)
					throw new Refusal(
						`${action.url} is not an address DevHub's browser can open.`,
						notAnAddress(action.url),
					);
				if (tab === undefined) await browser.openTab(url);
				else browser.navigate(tab, url);
				return;
			}
			case "select-tab": {
				const popup = browser.tab(action.pageId)?.popupWindow;
				if (popup === undefined) browser.activate(action.pageId);
				else {
					if (popup.isMinimized()) popup.restore();
					popup.show();
				}
				return;
			}
			case "close-tab":
				this.personClosed(workspaceId, action.pageId);
				return;
			case "toggle-mute":
				browser.toggleMute(action.pageId);
				return;
			case "move-tab":
				browser.move(action.pageId, action.index);
				return;
			case "take-over":
				this.takeOver(workspaceId);
				return;
			case "hand-back":
				browser.control.handBack(action.words);
				return;
			case "decline":
				browser.control.decline(action.words);
				return;
			case "answer-prompt": {
				this.questions.answer(workspaceId, action.id, action);
				return;
			}
			case "show-download": {
				const download = browser.downloads
					.all()
					.find((one) => one.id === action.id);
				if (download !== undefined)
					electron.shell.showItemInFolder(download.path);
				return;
			}
			case "find":
			case "find-step": {
				const found = browser.tab(action.pageId);
				if (found === undefined) return;
				if (action.kind === "find-step") this.finds.step(found, action.delta);
				else this.finds.find(found, action.query, action.caseSensitive);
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
	 * container, or where `where` says.
	 */
	private async personsNewTab(
		workspaceId: WorkspaceId,
		where:
			| { readonly incognito: true }
			| { readonly container: BrowserContainer }
			| undefined,
	): Promise<void> {
		await this.browser(workspaceId).openTab("about:blank", {
			person: true,
			...where,
		});
	}

	/**
	 * Back or Forward in a tab's own history: the one way a person's Back is
	 * done in a page, whatever asked — the toolbar, the key, the mouse's side
	 * button over the pane, the trackpad's swipe (`historyKeys.ts` says which
	 * of them are a page's). A tab with nowhere to go stays where it is, and
	 * nothing else moves: never the window's history in its place.
	 */
	private walk(tab: BrowserTab, direction: NavigationDirection): void {
		if (tab.contents.isDestroyed()) return;
		const history = tab.contents.navigationHistory;
		if (direction === "back") {
			if (history.canGoBack()) history.goBack();
		} else if (history.canGoForward()) history.goForward();
	}

	/** Back or Forward in a tab of a Workspace's browser, or in the one in front (`walk`). */
	history(
		workspaceId: WorkspaceId,
		direction: NavigationDirection,
		id?: PageId,
	): void {
		const browser = this.browsers.get(workspaceId);
		const tab = id === undefined ? browser?.activeTab() : browser?.tab(id);
		if (tab !== undefined) this.walk(tab, direction);
	}

	/**
	 * A link clicked somewhere in DevHub, opened in this Workspace's browser,
	 * on the full session: the tab already showing the page brought to the
	 * front, else a new tab in front (`openOrActivate`, `docs/browser.md`).
	 * Only a web page: any other scheme is the system's (`opensInTheBrowser`).
	 * The click is the person's: a link to another app its page then asks
	 * for (a launcher page's) is asked again, though they answered it before
	 * (`OutsideQuestions.personActed`). `trail`: the Back and Forward a new
	 * tab has, for a page that was closed with them.
	 */
	async openLink(
		workspaceId: WorkspaceId,
		url: string,
		trail?: BrowserTrail,
	): Promise<void> {
		if (!opensInTheBrowser(url))
			throw new Refusal(
				`${url} is not a web page DevHub's browser can open.`,
				`${url} は DevHub のブラウザで開けるウェブページではありません。`,
			);
		this.questions.personActed();
		// Shown at its pane with the keys as it comes forward (`cameForward`).
		await this.browser(workspaceId).openOrActivate(url, FULL_SESSION, trail);
	}

	/**
	 * A link the pointer rests on (`linkRested`): a connection to
	 * its origin, in the profile the click loads it in — `openLink`'s, or for
	 * a link in a tab's page (`inTab`) that tab's own, which its page and its
	 * popups load in — so the click's request does not wait for the name,
	 * the connection and its TLS. Only the connection: no page is fetched or
	 * drawn. A tab that has gone connects nothing, nor does a link that would
	 * not open in DevHub's browser (mail, another app's).
	 */
	preconnect(url: string, inTab?: BrowserTabRef): void {
		if (!opensInTheBrowser(url)) return;
		const session =
			inTab === undefined
				? this.profiles.kept()
				: this.browsers.get(inTab.workspaceId)?.tab(inTab.pageId)?.contents
						.session;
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
		workspaceId: WorkspaceId,
		fileUrl: string,
		root: string,
	): Promise<void> {
		if (!fileUrl.startsWith("file:///"))
			throw new Refusal(
				`${fileUrl} is not a local file's address.`,
				`${fileUrl} はこのマシンのファイルのアドレスではありません。`,
			);
		await this.browser(workspaceId).openLocal(fileUrl, root);
	}

	/**
	 * The tab in front of a Workspace's browser shown in its layout, with the
	 * keys on `focus`; nothing when it has none.
	 */
	private showFront(workspaceId: WorkspaceId, focus: boolean): void {
		const front = this.browsers.get(workspaceId)?.activeTab();
		if (front !== undefined) this.ports.showTab(workspaceId, front.id, focus);
	}

	/**
	 * A Workspace's browser tabs as the layout's subjects (`browserPages.ts`):
	 * each tab of its browser (a popup's window is never in a pane), and
	 * before it is made, or while it is making them again (`restore`, one
	 * after another), the tabs kept from the last run, by the ids they had.
	 */
	tabPages(workspaceId: WorkspaceId): readonly PageEntry<"browser">[] {
		const browser = this.browsers.get(workspaceId);
		const open = [
			...(browser === undefined
				? []
				: browser
						.tabs()
						.filter(inAPane)
						.map((tab) => ({
							page: browserPage(tab.id),
							number: tab.number,
							...browserTabPlace(browser, tab),
						}))),
		];
		const kept = this.file.tabs(workspaceId);
		if (
			kept === undefined ||
			(browser !== undefined && !this.restoring.has(workspaceId))
		)
			return open;
		const have = new Set(open.map((one) => one.page.id));
		return [
			...open,
			...kept.tabs.flatMap(({ id, number, url }) =>
				have.has(id) ? [] : [{ page: browserPage(id), number, label: url }],
			),
		];
	}

	/** The id of a Workspace's browser's tab in front; undefined: it has none. */
	frontTab(workspaceId: WorkspaceId): PageId | undefined {
		return this.browsers.get(workspaceId)?.activeTab()?.id;
	}

	/** A new tab in a Workspace's browser, for a pane, at `url` (absent: blank). */
	async newTab(
		workspaceId: WorkspaceId,
		id: PageId,
		url = "about:blank",
	): Promise<void> {
		// For a pane the person opened: shown as soon as it is a tab. Not
		// `person`: the layout puts it in the pane it is making.
		await this.browser(workspaceId).openTab(url, { id, until: "shown" });
	}

	/** The person closed a tab: what it showed can be opened again. */
	private personClosed(workspaceId: WorkspaceId, id: PageId): void {
		const page = this.closedPage(workspaceId, id);
		const label = this.tabPages(workspaceId).find(
			(one) => one.page.id === id,
		)?.label;
		this.browser(workspaceId).closeTab(id);
		if (page !== undefined)
			this.ports.tabClosed(workspaceId, page, label ?? page.url);
	}

	private bringForward(
		workspaceId: WorkspaceId,
		browser: WorkspaceBrowserImpl,
		tabId: PageId,
	): void {
		browser.activate(tabId);
		this.ports.showTab(workspaceId, tabId, true);
	}

	/**
	 * What opening a tab again needs: of one that may be written down, a web
	 * page of the full session, never a secret tab's.
	 */
	closedPage(
		workspaceId: WorkspaceId,
		tabId: PageId,
	): ClosedWebPage | undefined {
		const browser = this.browsers.get(workspaceId);
		const found = browser?.tab(tabId);
		if (browser === undefined || found === undefined || !keeps(found.container))
			return undefined;
		const url = this.tabUrl(workspaceId, tabId);
		if (url === undefined || !opensInTheBrowser(url)) return undefined;
		return { kind: "browser", url, trail: browser.trail(found) };
	}

	/**
	 * What a tab's address offers while one is typed: the web pages this
	 * browser's tabs are on and went through, then those the person closed.
	 * Only what DevHub holds for its own reasons, no record of visits. Of
	 * the tab's own container alone: a secret one is not told of outside it,
	 * nor told what is.
	 */
	private knownAddresses(
		workspaceId: WorkspaceId,
		tabId: PageId,
	): readonly KnownAddressWire[] {
		const browser = this.browsers.get(workspaceId);
		const own = browser?.tab(tabId);
		if (browser === undefined || own === undefined) return [];
		const beside = browser
			.tabs()
			.filter(
				(one) => one !== own && one.container.number === own.container.number,
			);
		const known: KnownAddressWire[] = [
			...beside.map((one) => ({
				...browser.shownPage(one),
				from: "open" as const,
			})),
			...[own, ...beside].flatMap((one) =>
				browser
					.wentThrough(one)
					.map((page) => ({ ...page, from: "trail" as const })),
			),
			...(keeps(own.container)
				? this.ports
						.closedPages(workspaceId)
						.map((page) => ({ ...page, from: "closed" as const }))
				: []),
		];
		const here = browser.shownPage(own).url;
		const offered = new Map<string, KnownAddressWire>();
		for (const one of known)
			if (
				one.url !== here &&
				opensInTheBrowser(one.url) &&
				!offered.has(one.url)
			)
				offered.set(one.url, one);
		return [...offered.values()];
	}

	/** Where a tab of a Workspace's browser is now; undefined: nowhere yet. */
	tabUrl(workspaceId: WorkspaceId, tabId: PageId): string | undefined {
		const found = this.browsers.get(workspaceId)?.tab(tabId);
		const url = found === undefined ? undefined : pageOf(found).url;
		return url === undefined || isBlankTab(url) ? undefined : url;
	}

	/**
	 * Make a Workspace's browser for a pane that shows one of its tabs: the
	 * tabs kept from the last run are made again, not loaded (`restore`).
	 */
	ensureBrowser(workspaceId: WorkspaceId): void {
		if (this.file.tabs(workspaceId) !== undefined) this.browser(workspaceId);
	}

	/** What the layout was last told of each Workspace's tabs. */
	private readonly saidTabs = new Map<WorkspaceId, string>();

	/**
	 * Tell the layout a Workspace's tabs, when they changed: settles once
	 * it has them; undefined when nothing changed.
	 */
	private tabsSaid(workspaceId: WorkspaceId): Promise<void> | undefined {
		const said = JSON.stringify(this.tabPages(workspaceId));
		if (this.saidTabs.get(workspaceId) === said) return undefined;
		this.saidTabs.set(workspaceId, said);
		return this.ports.tabsChanged(workspaceId);
	}

	/**
	 * システムブラウザで開く: the page of a tab in `container` handed to the
	 * system browser, `url` being what the strip shows, by which the button is
	 * offered. A blank tab has nothing to hand over: said, not ignored.
	 */
	private async toSystemBrowser(
		url: string,
		container: BrowserContainer,
	): Promise<void> {
		if (isBlankTab(url))
			throw new Refusal(
				"This tab shows no page to open in the system browser.",
				"このタブには、システムブラウザで開くページが表示されていません。",
			);
		// The web only; a local folder's page goes as the file it is, when it
		// is still an HTML file inside its folder (`localFiles.ts`).
		const page = pageOutside(url, container);
		if (page.kind === "refused") throw new Refusal(page.reason);
		if (page.kind === "web") {
			await openOutside(url, "システムブラウザで開く (a tab's page)");
			return;
		}
		const real = await fileInside(url, page.folder);
		if (real === undefined || !isHtmlFile(real))
			throw new Refusal(
				`${url} は ${page.folder} の中の HTML ファイルではないため、システムブラウザでは開きません。`,
			);
		await openOutside(
			pathToFileURL(real).href,
			"システムブラウザで開く (a local folder's page)",
		);
	}

	private focusAddress(workspaceId: WorkspaceId): void {
		this.ports
			.shell()
			?.pageHost(workspaceId)
			?.tell(PAGE_HOST_CALLS.onFocusAddress, undefined);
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
		return this.tabOf(contents) !== undefined;
	}

	/**
	 * A browser pane's act (`BrowserCommandId`), from its key, the command
	 * line or the toolbar's button: on the tab whose page has the keys,
	 * else the tab in front, which the toolbar's pane made its own. Answers
	 * whether it took the key: `browser_stop` with nothing under way
	 * declines, so `Esc` is the page's own then.
	 */
	command(workspaceId: WorkspaceId, command: BrowserCommandId): boolean {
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
					command === "browser_new_secret_tab"
						? { incognito: true }
						: command === "browser_new_full_session_tab"
							? { container: FULL_SESSION }
							: undefined,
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
				this.personClosed(workspaceId, tab.id);
				return true;
			case "browser_next_tab":
			case "browser_previous_tab": {
				const strip = browser.tabs().filter(inAPane);
				// -1 from a popup's window: the strip's first or last.
				const at = strip.indexOf(tab);
				const next =
					command === "browser_next_tab"
						? strip[(at + 1) % strip.length]
						: strip.at(at <= 0 ? -1 : at - 1);
				if (next === undefined || next === tab) return false;
				this.bringForward(workspaceId, browser, next.id);
				return true;
			}
			case "browser_open_in_system_browser":
				void this.toSystemBrowser(
					browser.shownPage(tab).url,
					tab.container,
				).catch(failed());
				return true;
			case "browser_toggle_mute":
				browser.toggleMute(tab.id);
				return true;
			case "browser_clear_site_data":
				void this.askToClear(workspaceId, tab).catch(failed());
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

	/** The person clears what the site in front keeps: asked first, as it ends their sign-in. */
	private async askToClear(
		workspaceId: WorkspaceId,
		tab: BrowserTab,
	): Promise<void> {
		if (webAddress(tab.contents.getURL()) === undefined)
			throw new Refusal(
				"This tab shows no site to clear the data of.",
				"このタブにはサイトのページが表示されていないため、消すデータがありません。",
			);
		const { questions } = this.ports;
		const act = questions.act();
		const { session } = tab.contents;
		const site = siteAt(tab.contents.getURL());
		const word = await questions.pick({
			act,
			workspaceId,
			about: { kind: "site", site },
			title: commandLabel("browser_clear_site_data"),
			question: `「${containerLabel(tab.container).short}」のブラウザに ${site} が残したもの${ALL_A_SITE_LEFT}を消し、開いているこのサイトのページを読み込み直します。このサイトへのサインインは切れます。`,
			rows: [
				CANCEL_ROW,
				{
					word: "clear",
					label: "消す",
					english: "Clear",
					destroys: true,
				},
			],
		});
		if (word === "clear")
			// A failure is said there.
			await this.clearSite(session, site).catch(() => undefined);
	}

	/**
	 * Clear what `site` (or `EVERY_SITE`) keeps in a profile, whichever way the
	 * person chose it. That it did not is said to them here, and thrown.
	 */
	private async clearSite(
		session: Electron.Session,
		site: string,
	): Promise<void> {
		try {
			await clearSite(session, site, () =>
				[...this.browsers.values()].flatMap((one) => one.pagesOf(session)),
			);
		} catch (error) {
			this.ports.failed(error, joined(siteCalled(site), "のデータの消去"));
			throw error;
		}
	}

	/**
	 * What is still open: a Workspace's browser whose Workspace closed goes
	 * with its tabs; an Agent that went takes its driver and its CDP token.
	 */
	prune(
		workspaceIds: ReadonlySet<WorkspaceId>,
		agentIds: ReadonlySet<AgentId>,
	): void {
		for (const workspaceId of [...this.browsers.keys()]) {
			if (!workspaceIds.has(workspaceId)) this.forget(workspaceId);
		}
		// Kept tabs of a Workspace closed in a run that never made its
		// browser: only one this run has seen open, and that then went. One
		// merely not in the set may be one not yet read (a host's, a
		// container's) and keeps its tabs.
		for (const workspaceId of this.file.workspaces()) {
			if (this.seenOpen.has(workspaceId) && !workspaceIds.has(workspaceId))
				this.file.forget(workspaceId);
		}
		for (const workspaceId of this.file.comments().keys()) {
			if (this.seenOpen.has(workspaceId) && !workspaceIds.has(workspaceId))
				this.comments.forget(workspaceId);
		}
		for (const workspaceId of workspaceIds) this.seenOpen.add(workspaceId);
		this.agents.prune(agentIds);
	}
}
