/**
 * One Workspace's browser: its tabs, each a page of its own in a view of
 * DevHub's window (`tabViews.ts`) in DevHub's profile (or an incognito one
 * of its own), which tab is in front, its control (who has it) and its log
 * (`docs/browser.md`). Shared by the Workspace's Agents, as its terminal is.
 *
 * A tab's page runs sandboxed and isolated, with no DevHub channel: it is
 * somebody else's document. Its one preload of DevHub's gives it back
 * Chromium's own `prompt` and nothing else (`preload/tabPage.ts`). Its zoom is its own
 * (`zoom.ts`), set on its contents. It is throttled when no one sees it,
 * except while an Agent works on it (`agentHold.ts`): an Agent drives a tab
 * the person is not looking at — another tab, the terminal's tab, another
 * Workspace — and a page whose timers or `requestAnimationFrame` stopped,
 * or a screenshot of a page that is not painted, is a page that does not
 * do what it says.
 *
 * A tab is made at once (`make`): its page is made for it, it is in the
 * strip — in front when made so — shown with the address it is loading,
 * and the page it is made for is loaded in it. The person waits for
 * nothing more: a server's time to its first byte is the page's own, drawn
 * as it loads. It is handed to Agents — their lists, their
 * listeners, the CDP endpoint — only once that first page has committed,
 * or its load ended without (`firstPageEnded`): a debugger attached while
 * the first page loads crashed a page (measured when tabs were `<webview>`
 * guests, kept until measured otherwise). That is bounded by `FIRST_PAGE_MS`.
 * The window's document starting over leaves every tab as it was.
 *
 * The tabs kept from the last run are made at once as the browser is made
 * (`reopen`), each in its place in the strip under its id, but loaded not
 * yet (`BrowserTab.unloaded`): a page restored at start is not a
 * page the person asked for now, and one that loads acts (a web client
 * tells its desktop app to open). Each loads once it is shown — the tab on
 * screen in a pane (`PagesLaid.relay`) — or an Agent reaches it
 * (`ready`, the one gate), whichever comes first; a link of the person's
 * to its page loads it too (`openOrActivate`).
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
 * `window.opener`, since a tab's page is made by DevHub and never by
 * Chromium's popup. A popup with features (`window.open(url, name,
 * "width=…")`, the shape an OAuth sign-in takes, which posts its result back
 * to its opener) opens in a small window of its own over DevHub's, which
 * keeps it (`pagePolicy.ts`). That window's page is a tab too
 * (`popupWindow`): an Agent signs in through it as through any tab, and a
 * script hears it as its opener's popup.
 */

import type { PageAddress } from "../../model/browserStates.js";
import { clamp } from "../../model/clamp.js";
import {
	type AgentId,
	mintId,
	type PageId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { TabViews } from "./tabViews.js";
import type { DrawnPin } from "../../model/pinMark.js";
import { webAddress, isFileUrl } from "../../model/outsideLinks.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import {
	FULL_SESSION,
	keeps,
	mayIgnoreCertificates,
	ownerOf,
	servesFiles,
	takesNewTabs,
	type BrowserContainer,
} from "../../model/browserContainer.js";
import { isBlankTab } from "../../model/browserAddress.js";
import { failureText } from "../../model/failure.js";
import { Listeners } from "../../model/listeners.js";
import { applyHolds } from "./agentHold.js";
import { AuditLog } from "./audit.js";
import { AgentCursor } from "./agentCursor.js";
import { CommentPins } from "./commentPins.js";
import {
	BrowserControl,
	type ControlHandoverPorts,
	NotTheAgentsTurn,
} from "./control.js";
import { documentNow, documentWent } from "./pageDocument.js";
import { standing } from "../standing.js";
import { letPersonCopy } from "./clipboardKept.js";
import { DebuggerMux } from "./debuggerMux.js";
import { DownloadList } from "./downloadList.js";
import { readAgain } from "./guestCommands.js";
import { HeldDialogs, type PageDialogPorts } from "./heldDialogs.js";
import { DocumentGuard, siteTouches, sitesNamed } from "./documentGuard.js";
import type { SitePage } from "./siteData.js";
import { pageNavigable, type PageGoes } from "./policy.js";
import { TabContainers, type TabContainersPorts } from "./tabContainers.js";
import { linkTabAction, type ReusableTab } from "./tabReuse.js";
import {
	LOAD_ABORTED,
	pageOf,
	type BrowserFileChooser,
	type BrowserTab,
	type FileInputRequest,
	hasPage,
	inAPane,
} from "./types.js";
import { electron } from "../electron.js";
import { openOutside } from "../shell/systemHandoff.js";
import { isKeyInteraction, isPointerInteraction } from "../shell/keyboard.js";
import {
	popupDisposition,
	popupWindowOptions,
	type TabDisposition,
} from "./pagePolicy.js";
import { filesToHand, type PageFile, SENT_NOTHING } from "./pageFile.js";
import type { CursorState } from "../../ipc/pageOverlay.js";
import { trailOf, type BrowserTrail } from "../../model/browserTrail.js";
import type { KeptTabs } from "./browserFile.js";
import { Refusal } from "../../model/refusal.js";
import type { ZoomStep } from "../../model/terminalZoom.js";

export interface WorkspaceBrowserOptions extends TabContainersPorts {
	readonly workspaceId: WorkspaceId;
	/**
	 * Its first new tab's number: past those of the tabs kept from the last
	 * run, which are made again with theirs.
	 */
	readonly firstNumber?: number;
	readonly audit: AuditLog;
	/** Where tabs' pages are made and ended: views of DevHub's window (`tabViews.ts`). */
	readonly pages: Pick<TabViews, "make" | "end" | "preferences">;
	/** The link under the pointer in a tab's page: where it leads, `""` when none. */
	targetUrl(tab: BrowserTab, url: string): void;
	/**
	 * Something the pane draws moved: a tab, a title, a load, who has it,
	 * which tab is in front or what is in its page's place.
	 */
	changed(): void;
	/** Whether a pane on screen shows the tab's page (`PagesLaid.shows`), or its popup's window is there. */
	isOnScreen(tab: BrowserTab): boolean;
	/**
	 * Whether what is drawn over this Workspace's browser page in front is
	 * seen now: the Agent's cursor, in its overlay over the live page.
	 */
	onScreen(): boolean;
	/**
	 * Whether this Workspace's browser page in front is live on screen: its
	 * pins are drawn over it then (`commentPins.ts`), in boxes of their own.
	 */
	pageOnScreen(): boolean;
	/** What the document draws over the tab in front: the Agent's cursor, or the comments' pins. */
	overlay(
		part:
			| {
					readonly kind: "cursor";
					readonly cursor: CursorState;
					readonly glideMs: number;
					readonly glide: number;
			  }
			| { readonly kind: "pins"; readonly pins: readonly DrawnPin[] },
	): void;
	/** The window a popup with features opens over (`pagePolicy.ts`, rule f). */
	popupParent(): Electron.BaseWindow | undefined;
	/**
	 * A page the person follows asked to leave the web for another scheme
	 * (`mailto:`, an app's): ask the person, and open it in the system when
	 * they say yes; `tab` is the tab whose page asked, one question at a
	 * time (`OutsideQuestions`). One an Agent follows never gets here
	 * (`handOut`).
	 */
	external(url: string, tab: BrowserTab): void;
	/** Clear what `site` keeps in the profile of `session`, in every Workspace's tabs (`siteData.ts`). */
	clearSite(session: Electron.Session, site: string): Promise<void>;
	/** A key on a tab's page the table did not take: the Mac's editing keys (`BrowserHost.keys`). */
	keys(tab: BrowserTab, event: Electron.Event, input: Electron.Input): void;
	/** The mouse's side button released over a tab's page: Back or Forward in it. */
	history(tab: BrowserTab, direction: NavigationDirection): void;
	/**
	 * A press (`press`) or a key of the person's in a tab's page: one no
	 * Agent operates (an operated page takes none, `operator`).
	 */
	personInput(tab: BrowserTab, press: boolean): void;
	/**
	 * The person's mouse went down over a tab's page, about to reach whatever
	 * is there: an iframe of another site included. Told and not asked
	 * whether to hold it back: Electron raises the event at the widget the
	 * press is for, an iframe's own included, without saying which one, so
	 * nothing tells for certain a press into an iframe from one on the page.
	 */
	pressing(tab: BrowserTab): void;
	/**
	 * A tab came forward for the person (`make`, `openOrActivate`): a tab they opened in
	 * front, or the one a link of theirs brought forward. The browser's tab
	 * in front already; shown at its pane, with the keys (`TreeLayout.show`).
	 */
	cameForward(tab: BrowserTab): void;
	/** An Agent acts on a tab (`AgentBrowser.touch`): it operates it from now. */
	touched(tab: BrowserTab, agentId: AgentId): void;
	/**
	 * The Agent operating a tab, by id, or nobody: its turn acted on it
	 * (`model/appModel.ts` `touches`). A tab its page opened is its Agent's
	 * too (`touch`, `place`).
	 */
	operator(tab: BrowserTab): AgentId | undefined;
	/**
	 * The factor a document of a tab in `where` is drawn at: its Workspace's
	 * (or its secret container's) for the site of `url` (`zoom.ts`).
	 */
	zoomFor(container: BrowserContainer, url: string): number;
	/** The person asked the page to zoom: Ctrl and the wheel, or a pinch. */
	zoomStep(tab: BrowserTab, step: ZoomStep): void;
	/** Files between pages and this Mac, as the person allows (`PageFiles`). */
	readonly files: BrowserFilePorts;
	/** A page's dialogs, asked of the person in the pane (`pageDialogs.ts`). */
	readonly dialogs: PageDialogPorts;
	/** What an Agent asks the person to do in the browser (`browser ask`). */
	readonly handover: Omit<ControlHandoverPorts, "workspaceId">;
}

/** Files an Agent names for a page, to be approved (`BrowserFilePorts.approve`). */
export interface FileApproval {
	readonly agent: { readonly id: AgentId; readonly label: string };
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
	approve(request: FileApproval): Promise<readonly PageFile[]>;
	/**
	 * The person's own file chooser, while an Agent has the page (Chromium's
	 * dialog is held then): DevHub's open dialog, and the files they choose
	 * set in the input.
	 */
	personChooses(tab: BrowserTab, chooser: BrowserFileChooser): void;
}

/** What a mouse button of Electron's `before-mouse-event` means in a page's history, or nothing. */
export function sideButtonDirection(
	button: string | undefined,
): NavigationDirection | undefined {
	return button === "back" || button === "forward" ? button : undefined;
}

interface Tab extends BrowserTab {
	/**
	 * The address DevHub last sent it to, for the time before Chromium says
	 * (`getURL` is "" until a navigation is under way): a second click on a
	 * link finds the tab the first one opened (`tabReuse.ts`).
	 */
	requested?: string;
	/**
	 * It was made for a page (a `target=_blank` link, a link clicked in
	 * DevHub, an Agent's `newTab`) and no page has committed in it yet: it
	 * has nothing of its own to show (`handOut`). Never a tab kept from the
	 * last run (`reopen`): that one is the person's page, and stays theirs
	 * whatever its first load does.
	 */
	awaitingFirstPage?: true;
	/** The person typed in the page shown: what they wrote may be nowhere else (`mayRest`). */
	typedIn?: true;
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
	const parsed = webAddress(linkURL);
	if (parsed === undefined) return [];
	return [
		{
			label: "リンクをシステムブラウザで開く",
			click: () => {
				openExternal(parsed.href);
			},
		},
	];
}

/**
 * When an opened tab is handed back: once its page has loaded (`loaded`,
 * what an Agent's verb waits for), or as soon as it is a tab (`shown`: a
 * tab the person opened is in front at once, with the address it is
 * loading, and draws its page as it comes; a page that fails is its
 * problem all the same).
 */
export type OpenedWhen = "loaded" | "shown";

/** What a tab loads first: a page, with the Back and Forward it is on if it has any. */
interface FirstPage {
	/** The page a tab is made for: drawn at its site's zoom, and loaded. */
	readonly url: string;
	readonly options?: Electron.LoadURLOptions;
	/** The Back and Forward it is made with, `url` where it is on them. */
	readonly trail?: BrowserTrail | undefined;
}

/** A tab just made, and when its first page has loaded (or its load ended without). */
interface Made {
	readonly tab: Tab;
	readonly loaded: Promise<void>;
}

/**
 * How long a new tab's first page may take to commit: else that load is
 * stopped, and the tab is there with the time-out as its problem.
 */
export const FIRST_PAGE_MS = 15_000;

/** How often a page is sent away that another load keeps up (`pagesOf`). */
const LEAVES = 5;

/** The hosts a profile has cookies of. */
async function cookieHosts(session: Electron.Session): Promise<string[]> {
	return (await session.cookies.get({})).map((one) => one.domain ?? "");
}

/**
 * The origins of a page's frames, an empty one's the one it was given. A
 * frame whose renderer has gone has none, and Electron throws when asked.
 */
function originsOf(contents: Electron.WebContents): string[] {
	if (contents.isDestroyed() || contents.mainFrame.isDestroyed()) return [];
	return contents.mainFrame.framesInSubtree
		.filter((frame) => !frame.isDestroyed())
		.map((frame) => frame.origin);
}

/** A tab's mux, its guard told which page, profile and container it is of. */
function muxOf(
	contents: Electron.WebContents,
	container: BrowserContainer,
): DebuggerMux {
	return new DebuggerMux(
		contents,
		contents,
		new DocumentGuard(Date.now, {
			url: () => (contents.isDestroyed() ? "" : contents.getURL()),
			sites: siteTouches(contents.session),
			origins: () => originsOf(contents),
			cookieHosts: () => cookieHosts(contents.session),
			certificates: mayIgnoreCertificates(container),
		}),
	);
}

/** A page's tab, and the browser it is in. */
export interface PlacedTab {
	readonly browser: WorkspaceBrowserImpl;
	readonly tab: BrowserTab;
}

export class WorkspaceBrowserImpl {
	readonly workspaceId: WorkspaceId;
	readonly control: BrowserControl;
	readonly audit: AuditLog;
	private readonly options: WorkspaceBrowserOptions;
	private readonly tabList: Tab[] = [];
	private active: Tab | undefined;
	private nextNumber: number;
	private readonly added = new Listeners<(tab: BrowserTab) => void>();
	private readonly closed = new Listeners<(tab: BrowserTab) => void>();
	/** The downloads of its tabs (`downloadList.ts`). */
	readonly downloads: DownloadList;
	/** The dialogs its pages hold open (`heldDialogs.ts`). */
	readonly dialogs: HeldDialogs;
	/** What its tabs are in (`tabContainers.ts`). */
	readonly containers: TabContainers;
	/** The file chooser each tab's page holds open for an Agent, by tab. */
	private readonly choosers = new Map<PageId, BrowserFileChooser>();

	constructor(options: WorkspaceBrowserOptions) {
		this.workspaceId = options.workspaceId;
		this.nextNumber = options.firstNumber ?? 1;
		this.audit = options.audit;
		this.options = options;
		this.downloads = new DownloadList(() => {
			options.changed();
		});
		this.dialogs = new HeldDialogs({
			ask: (tab, dialog, answer) => options.dialogs.ask(tab, dialog, answer),
			agentOf: (tab) => this.agentOf(tab),
			audit: options.audit,
			changed: () => {
				options.changed();
			},
		});
		this.containers = new TabContainers(options);
		this.control = new BrowserControl(
			() => {
				options.changed();
				this.cursor.sync();
			},
			{ workspaceId: options.workspaceId, ...options.handover },
		);
		this.cursor = new AgentCursor({
			driving: (tab) => [...this.operated().keys()].some((one) => one === tab),
			output: (cursor, glide) =>
				options.overlay({
					kind: "cursor",
					cursor,
					glideMs: glide.ms,
					glide: glide.n,
				}),
		});
		this.pins = new CommentPins((pins) =>
			options.overlay({ kind: "pins", pins }),
		);
	}

	/** Where an Agent looks and acts in the tab in front (`agentCursor.ts`). */
	readonly cursor: AgentCursor;
	/** The person's comments, drawn over the tab in front (`commentPins.ts`). */
	readonly pins: CommentPins;

	/**
	 * Agent `agentId` acts on `tab`: said to the host (`BrowserHost`
	 * `touched`), with every tab opened from it that no Agent operates.
	 */
	touch(tab: BrowserTab, agentId: AgentId): void {
		this.options.touched(tab, agentId);
		for (const one of this.tabList)
			if (one.openerId === tab.id && this.operatorOf(one) === undefined)
				this.touch(one, agentId);
	}

	/** Every operated tab, with its Agent's id. */
	operated(): Map<BrowserTab, AgentId> {
		return new Map(
			this.tabList.flatMap((tab) => {
				const agentId = this.operatorOf(tab);
				return agentId === undefined ? [] : [[tab, agentId] as const];
			}),
		);
	}

	/** The Agent operating `tab`, by id, or nobody. */
	operatorOf(tab: BrowserTab): AgentId | undefined {
		return this.options.operator(tab);
	}

	/**
	 * Whose the input `tab`'s page receives now is: an Agent's own (one of
	 * its `Input` commands is in flight, `DebuggerMux.agentInputActive`), the
	 * person's on a page an Agent operates (`guarded`: the page takes none of
	 * it, `control.ts`), or the person's on a page of theirs.
	 */
	private inputOn(tab: Tab): "agent" | "guarded" | "person" {
		if (tab.mux.agentInputActive()) return "agent";
		return this.operatorOf(tab) === undefined ? "person" : "guarded";
	}

	/** The person's key or pointer on a tab's page: before a chord is whole, so its copy is theirs. */
	private personPressed(tab: Tab): void {
		void letPersonCopy(tab.mux).catch((error: unknown) => {
			console.error(
				`[devhub] browser: the page may still not copy for the person, a few seconds after an Agent's press: ${failureText(error)}`,
			);
		});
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

	/** The tab with this number, a popup's window too; undefined: it is closed. */
	tab(id: PageId): BrowserTab | undefined {
		return this.tabList.find((one) => one.id === id);
	}

	tabs(): readonly BrowserTab[] {
		return this.tabList;
	}

	activeTab(): BrowserTab | undefined {
		return this.active;
	}

	isOnScreen(tab: BrowserTab): boolean {
		return this.options.isOnScreen(tab);
	}

	onTabAdded(listener: (tab: BrowserTab) => void): () => void {
		return this.added.add(listener);
	}

	onTabClosed(listener: (tab: BrowserTab) => void): () => void {
		return this.closed.add(listener);
	}

	/**
	 * Make again the tabs this browser had when DevHub last ran, on the full
	 * session, in their order and under their ids, the one in front in
	 * front — at once, and none of them loaded (`BrowserTab.unloaded`):
	 * each loads once it is shown or an Agent reaches it (`ready`). A link
	 * clicked as the browser is made (from the Orchestrator's screen) opens
	 * after them, and a link to a page one of them is for is that tab
	 * (`openOrActivate`).
	 */
	reopen(kept: KeptTabs): void {
		kept.tabs.forEach(({ id, number, ...page }, at) => {
			this.make({
				container: FULL_SESSION,
				disposition: "background",
				id,
				number,
				at,
				url: page.url,
				kept: page,
			});
		});
		if (kept.frontId !== undefined) this.activate(kept.frontId);
	}

	/**
	 * Open a tab at `url`. Its place is its `disposition` (absent: in
	 * front); one the person opened (`person`) and in front also comes
	 * forward for them, at its pane with the keys (`make`, the one rule).
	 */
	async openTab(
		url: string,
		options: {
			readonly disposition?: TabDisposition;
			readonly person?: boolean;
			readonly incognito?: boolean;
			readonly container?: BrowserContainer;
			readonly until?: OpenedWhen;
			readonly id?: PageId;
			/** The Back and Forward it has, `url` where it is on them. */
			readonly trail?: BrowserTrail | undefined;
		} = {},
	): Promise<BrowserTab> {
		const { tab, loaded } = this.make({
			container: this.containerFor(options),
			disposition: options.disposition ?? "foreground",
			person: options.person === true,
			url,
			...(options.id === undefined ? {} : { id: options.id }),
			trail: options.trail,
		});
		if ((options.until ?? "loaded") === "loaded") await loaded;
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
		// Not loaded yet: this is its first page, loaded as any first page is.
		if (tab.unloaded !== undefined)
			return this.wake(tab, {
				url,
				...(options === undefined ? {} : { options }),
			});
		tab.requested = url;
		this.zoomTo(tab, url);
		return tab.contents.loadURL(url, options).catch(() => undefined);
	}

	/**
	 * Every tab this browser has, by the page it is for: the page shown,
	 * the one asked for before its first page commits, or the one kept from
	 * the last run while it is not loaded. What a tab is for is known from
	 * the moment it is decided, not once Chromium has loaded it: a link to
	 * it finds it all the same.
	 */
	private knownTabs(): ReusableTab[] {
		return this.tabList
			.filter((tab) => this.isLivePage(tab))
			.map((tab) => ({
				id: tab.id,
				container: tab.container,
				url: tab.unloaded?.url ?? shownOrAsked(tab),
			}));
	}

	/**
	 * A link clicked in DevHub (`docs/browser.md`): the tab of `container`
	 * already for its page (`knownTabs`) brought forward for the person, to
	 * the link's fragment when it names another; else a new tab in front
	 * (`linkTabAction`, the one rule). A tab whose page failed is loaded
	 * again as it comes forward, and one not loaded yet is loaded: the
	 * person asked for the page. A new one has the Back and Forward of
	 * `trail`, when it is a page that was closed with them.
	 */
	async openOrActivate(
		url: string,
		container: BrowserContainer,
		trail?: BrowserTrail,
	): Promise<BrowserTab> {
		const action = linkTabAction(
			this.knownTabs(),
			this.active?.id,
			url,
			container,
		);
		// The person waits for it: the tab is in front as soon as it is a
		// tab, with the address it is loading, and draws its page as it
		// comes — never after the server's first byte, nor its last
		// image.
		if (action.kind === "open")
			return this.openTab(url, {
				container,
				person: true,
				until: "shown",
				trail,
			});
		const tab = this.tab(action.id);
		// Gone meanwhile: the page in a tab of its own.
		if (tab === undefined)
			return this.openTab(url, { container, person: true, until: "shown" });
		this.activate(tab.id);
		this.options.cameForward(tab);
		if (action.navigate !== undefined) {
			void this.load(tab, action.navigate);
		} else if (!hasPage(tab) || url.startsWith("file:"))
			// A local file is shown as it is now: the Agent that wrote it may
			// have written it again since.
			this.reload(tab);
		return tab;
	}

	/**
	 * 内蔵ブラウザで開く on a local file main granted (`localFiles.ts`):
	 * `fileUrl` in a container of its folder's own — the one the folder's
	 * pages are in already, else a new one — its tab brought forward if one
	 * shows it, and shown as it is now.
	 */
	async openLocal(fileUrl: string, root: string): Promise<BrowserTab> {
		return this.openOrActivate(fileUrl, this.containers.ofFolder(root));
	}

	/**
	 * An Agent ended: its containers go, every tab in them closed and what
	 * they held wiped (`forget`, a secret container goes with its last tab).
	 */
	closeOwned(agentId: AgentId): void {
		for (const tab of [...this.tabList])
			if (ownerOf(tab.container) === agentId) this.closeTab(tab.id);
		for (const container of this.containers.ofAgent(agentId))
			this.containers.release(container);
	}

	/**
	 * The container a new tab goes in: the one named, a fresh secret one for
	 * `incognito`, else the one the tab in front is in (`takesNewTabs`), else
	 * the full session.
	 * The person may open any of them; an Agent's view (`AgentBrowser`) holds
	 * back the full session unless it is granted Full Session.
	 */
	private containerFor(options: {
		readonly incognito?: boolean;
		readonly container?: BrowserContainer;
	}): BrowserContainer {
		if (options.container !== undefined) return options.container;
		if (options.incognito === true) return this.containers.fresh();
		const front = this.active?.container;
		return front !== undefined && takesNewTabs(front) ? front : FULL_SESSION;
	}

	/**
	 * Make a tab, with its page (`tabViews.ts`), and put it in the strip,
	 * then load the page it is for. One made for a page waits for it
	 * (`awaitingFirstPage`) and is handed to Agents once it comes
	 * (`loadFirst`). One kept from the last run (`kept`, `reopen`) is loaded
	 * nothing (`BrowserTab.unloaded`): it is listed to Agents as it was kept,
	 * and handed to their listeners (a CDP connection's targets) once its
	 * page has come (`wake`).
	 */
	private make(
		how: FirstPage & {
			readonly container: BrowserContainer;
			/**
			 * Its place: in front of the strip, or behind. One the person opened
			 * (`person`) in front also comes forward for them (`cameForward`):
			 * the one rule of a new tab's place, whatever road opened it.
			 */
			readonly disposition: TabDisposition;
			readonly person?: boolean;
			readonly opener?: Tab;
			readonly id?: PageId;
			/** Its number and its index in the strip, when it had them (`reopen`). */
			readonly number?: number;
			readonly at?: number;
			/** Kept from the last run: its page as kept, not loaded. */
			readonly kept?: NonNullable<BrowserTab["unloaded"]>;
		},
	): Made {
		const { partition } = this.containers.profileOf(how.container);
		const id = how.id ?? mintId<PageId>();
		const number = how.number ?? this.nextNumber;
		this.nextNumber = Math.max(this.nextNumber, number + 1);
		const zoom = this.options.zoomFor(how.container, how.url);
		const contents = this.options.pages.make(partition);
		// One that closed meanwhile opened nothing that is still there.
		const opener =
			how.opener !== undefined && this.tabList.includes(how.opener)
				? how.opener
				: undefined;
		const tab: Tab = {
			id,
			number,
			contents,
			mux: muxOf(contents, how.container),
			container: how.container,
			zoom,
			...(opener === undefined ? {} : { openerId: opener.id }),
		};
		// Made by DevHub, never by Chromium for the page that asked: neither
		// holds the other's window, so it is in no group but its own.
		tab.mux.guard.made(number);
		this.place(tab, opener, how.at);
		if (how.disposition === "foreground" || this.active === undefined) {
			this.active = tab;
			this.placeOverlay();
		}
		if (how.kept !== undefined) tab.unloaded = how.kept;
		else {
			tab.requested = how.url;
			tab.awaitingFirstPage = true;
			this.loadingFirst.add(tab);
		}
		this.applyZoom(tab);
		this.options.changed();
		const loaded =
			how.kept === undefined
				? this.loadFirst(tab, {
						url: how.url,
						trail: how.trail,
						...(how.options === undefined ? {} : { options: how.options }),
					})
				: Promise.resolve();
		if (how.disposition === "foreground" && how.person === true)
			this.options.cameForward(tab);
		return { tab, loaded };
	}

	/** A tab goes in the strip: at `at`, else beside its opener, else last. */
	private place(tab: Tab, opener: Tab | undefined, at?: number): void {
		const beside = opener === undefined ? -1 : this.tabList.indexOf(opener);
		this.tabList.splice(
			at ?? (beside < 0 ? this.tabList.length : beside + 1),
			0,
			tab,
		);
		this.wire(tab);
		this.cursor.watch(tab);
		// Opened from a page an Agent operates, it is operated with it.
		const operator = opener === undefined ? undefined : this.operatorOf(opener);
		if (operator !== undefined) this.touch(tab, operator);
	}

	/**
	 * What a tab shows the person (the strip, the address, a pane's name):
	 * its page's address and title, or — before its first page commits —
	 * the address it is loading, with no title yet.
	 */
	shownPage(tab: BrowserTab): PageAddress {
		// Not loaded yet: the page as it was kept.
		if (tab.unloaded !== undefined || tab.contents.isDestroyed())
			return pageOf(tab);
		const url = tab.contents.getURL();
		const own = this.tabList.find((one) => one === tab);
		const asked = own === undefined ? url : shownOrAsked(own);
		return asked === url
			? { url, title: tab.contents.getTitle() }
			: { url: asked, title: "" };
	}

	/** The pages of a tab's Back and Forward, the newest first. */
	wentThrough(tab: BrowserTab): readonly PageAddress[] {
		if (tab.unloaded !== undefined)
			return untitled(tab.unloaded.trail?.urls ?? []).reverse();
		if (tab.contents.isDestroyed()) return [];
		return tab.contents.navigationHistory
			.getAllEntries()
			.map(({ url, title }) => ({ url, title }))
			.reverse();
	}

	/** A tab's Back and Forward, as they are kept (`browserTrail.ts`). */
	trail(tab: BrowserTab): BrowserTrail | undefined {
		if (tab.unloaded !== undefined) return tab.unloaded.trail;
		if (tab.contents.isDestroyed()) return undefined;
		const history = tab.contents.navigationHistory;
		return trailOf(
			history.getAllEntries().map((entry) => entry.url),
			history.getActiveIndex(),
			this.shownPage(tab).url,
		);
	}

	/**
	 * The tabs whose first page is loading, from before anything is told of
	 * it: the person's already, no Agent's yet, and their page not on screen
	 * (`firstPageEnded`).
	 */
	private readonly loadingFirst = new Set<BrowserTab>();

	/**
	 * Whether `tab` is handed to Agents: its first page has committed, or
	 * its load ended without. Before that a debugger attached to it crashed
	 * its renderer (measured when tabs were `<webview>` guests), so no road of
	 * theirs, nor DevHub's own debugger, may touch it; nor is its page on
	 * screen (`PagesLaid.relay`).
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
	private loadFirst(tab: Tab, first: FirstPage): Promise<void> {
		const contents = tab.contents;
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			contents.stop();
		}, FIRST_PAGE_MS);
		timer.unref?.();
		const end = () => {
			clearTimeout(timer);
			contents.off("did-navigate", end);
			this.firstPageEnded(tab);
		};
		contents.on("did-navigate", end);
		// A failure is the page's to say (`did-fail-load`, `wire`), as for
		// every later load; only the time-out is said here.
		return (
			first.trail === undefined
				? contents.loadURL(first.url, first.options)
				: contents.navigationHistory.restore({
						entries: untitled(first.trail.urls),
						index: first.trail.at,
					})
		)
			.then(
				() => undefined,
				() => undefined,
			)
			.then(() => {
				if (this.loadingFirst.has(tab)) end();
				if (timedOut && !contents.isDestroyed())
					this.setProblem(tab, {
						kind: "failed",
						url: first.url,
						code: -7,
						error: "ERR_TIMED_OUT",
					});
			});
	}

	/**
	 * A new tab's first page committed, or its load ended without: the tab, if it is still there, is handed to Agents.
	 */
	private firstPageEnded(tab: Tab): void {
		if (!this.loadingFirst.delete(tab)) return;
		if (!this.tabList.includes(tab)) return;
		this.added.tell(tab);
		this.options.changed();
	}

	/**
	 * A popup with features opened its window (rule f): its page is a tab,
	 * beside its opener, in its container, never in front of the strip.
	 */
	private adoptPopup(window: Electron.BrowserWindow, opener: Tab): void {
		const contents = window.webContents;
		const number = this.nextNumber++;
		const tab: Tab = {
			id: mintId<PageId>(),
			number,
			contents,
			mux: muxOf(contents, opener.container),
			container: opener.container,
			openerId: opener.id,
			popupWindow: window,
		};
		tab.mux.guard.made(number, opener.mux.guard);
		this.place(tab, opener);
		this.added.tell(tab);
		this.options.changed();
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
		contents.on("audio-state-changed", () => this.options.changed());
		this.dialogs.watch(tab);
		// A page an Agent operates is a page in front (`agentHold.ts`); a
		// popup comes in operated when its opener is.
		applyHolds(this.tabList, this.operated());
		contents.setWindowOpenHandler((details) => {
			const { url } = details;
			const where = pageNavigable(url);
			if (where === "external") {
				this.handOut(tab, url, "window.open");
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
						this.inputOn(tab) !== "person",
						this.options.pages.preferences(),
					),
				};
			}
			// Every other open is a tab of DevHub's own, beside its opener, in
			// the opener's container, where its disposition puts it. The
			// person's click (no Agent acting in the page) is theirs: in
			// front, it comes forward at its pane as any tab they open.
			try {
				this.make({
					container: tab.container,
					opener: tab,
					disposition,
					person: this.inputOn(tab) === "person",
					url,
					options: {
						httpReferrer: {
							url: details.referrer.url,
							policy: details.referrer.policy,
						},
					},
				});
			} catch (error: unknown) {
				// Said, not hidden: the link's tab did not open.
				console.error(
					`[devhub] browser: a page's link did not open its tab: ${failureText(error)}`,
				);
			}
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
				void openOutside(
					url,
					"リンクをシステムブラウザで開く (a page's link menu)",
				);
			});
			if (items.length === 0) return;
			electron.Menu.buildFromTemplate(items).popup();
		});
		const guard =
			(road: string) =>
			(event: Electron.Event, url: string): void => {
				const where = this.whereTo(tab.container, url);
				if (where === "go") return;
				event.preventDefault();
				if (where === "external") this.handOut(tab, url, road);
			};
		contents.on("will-navigate", guard("will-navigate"));
		// A frame's too: a launcher page's hidden frame sent to `slack:` is
		// the same link out of the page, asked as the page's own is.
		contents.on("will-frame-navigate", (details) => {
			const where = this.whereTo(tab.container, details.url);
			if (where === "go") return;
			details.preventDefault();
			if (where === "external")
				this.handOut(
					tab,
					details.url,
					`will-frame-navigate${details.isMainFrame ? "" : ` (a subframe of ${details.frame?.url ?? "?"})`}`,
				);
		});
		contents.on("will-redirect", guard("will-redirect"));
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
			const whose = this.inputOn(tab);
			if (whose === "agent") return;
			// An operated page takes none of the person's keys: they do
			// nothing there and hand nothing over (`control.ts`). DevHub's
			// chords were the router's already (`keyboard.ts`).
			if (whose === "guarded") {
				event.preventDefault();
				return;
			}
			this.personPressed(tab);
			this.options.keys(tab, event, input);
			if (
				isKeyInteraction(input) &&
				!(event as { defaultPrevented?: boolean }).defaultPrevented
			) {
				tab.typedIn = true;
				this.options.personInput(tab, false);
			}
		});
		// The person's pointer over a page an Agent operates is its overlay's,
		// not the page's (`pageOverlay/`): the overlay says it moved there.
		contents.on("input-event", (_event, input) => {
			// The person's act only: a press or a scroll that moves, as for
			// every surface (`isPointerInteraction`) — not a hover, nor fingers
			// resting on a trackpad. The Agent's own presses arrive here too;
			// its Input commands in flight say which they are.
			if (!isPointerInteraction(input)) return;
			// An operated page is under its overlay's guard, which takes the
			// person's pointer (`pageOverlay/`, `tabViews.ts` rule e).
			if (this.inputOn(tab) !== "person") return;
			this.personPressed(tab);
			this.options.personInput(tab, input.type === "mouseDown");
		});
		contents.on("did-navigate", () => {
			delete tab.awaitingFirstPage;
			delete tab.typedIn;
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
		// The page ended: its tab goes. A popup's window closed (an OAuth
		// popup's `window.close()`); a tab DevHub closed has gone already.
		contents.on("destroyed", () => {
			this.forget(tab);
		});
		// The page closed itself (`window.close()`): its tab goes, as the
		// person's close does (`closeTab`). A popup's window closes itself.
		contents.on("close" as "destroyed", () => {
			// One put to sleep has left its id to the tab in its place.
			if (tab.popupWindow === undefined && this.tabList.includes(tab))
				this.closeTab(tab.id);
		});
		// The link under the pointer: where it leads, in the window's status
		// bar (empty when the pointer leaves the link).
		contents.on("update-target-url", (_event, url) => {
			this.options.targetUrl(tab, url);
		});
		// An operated page takes none of the person's pointer: its pane's
		// guard says who has it and how to take it over (`control.ts`). The
		// Agent's own presses come through its Input commands, which say so.
		contents.on("before-mouse-event", (event, mouse) => {
			const whose = this.inputOn(tab);
			if (whose === "agent") return;
			if (whose === "guarded") {
				if (mouse.type === "mouseMove" || mouse.type === "mouseLeave") return;
				event.preventDefault();
				return;
			}
			if (mouse.type === "mouseDown") this.options.pressing(tab);
			// The mouse's side buttons are DevHub's Back and Forward, at the
			// release, as a browser acts on them (`history`, the one road).
			// Kept from the page: Chromium may walk a view's history on them
			// itself (measured on Linux: one release, two steps).
			const side = sideButtonDirection(mouse.button);
			if (side === undefined) return;
			if (mouse.type !== "mouseDown" && mouse.type !== "mouseUp") return;
			event.preventDefault();
			if (mouse.type === "mouseUp") this.options.history(tab, side);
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
			// Its contents' zoom holds from one document to the next once a
			// document has had it; the first is given it as it starts
			// (measured: set before any navigation, it was lost).
			this.applyZoom(tab);
		});
		contents.on("did-fail-load", (_event, code, error, url, isMainFrame) => {
			if (!isMainFrame || code === LOAD_ABORTED) return;
			this.setProblem(tab, { kind: "failed", url, code, error });
		});
		contents.on("render-process-gone", (_event, details) => {
			console.error(
				`[devhub] browser: tab ${String(tab.number)}'s page went (${details.reason}, exit code ${String(details.exitCode)}).`,
			);
			tab.mux.pageGone(details.reason);
			this.setProblem(tab, { kind: "crashed", reason: details.reason });
		});
		// A script that does not end takes no input, and holds up the page
		// asked for next; it may yet end by itself.
		contents.on("unresponsive", () => {
			if (tab.problem === undefined) this.setProblem(tab, { kind: "hung" });
		});
		contents.on("responsive", () => {
			if (tab.problem?.kind === "hung") this.setProblem(tab, undefined);
		});
	}

	/**
	 * `load` a page in `tab`: at once, or, over a hung page, which would hold
	 * it up for ever, as that page's renderer has been ended (measured: a
	 * reload asked for before it has gone goes with it).
	 */
	private overHung(tab: BrowserTab, load: () => void): void {
		if (tab.problem?.kind !== "hung") {
			load();
			return;
		}
		tab.contents.once("render-process-gone", load);
		tab.contents.forcefullyCrashRenderer();
	}

	/**
	 * Where a page in `container` may go (`pageNavigable`). A local folder's
	 * page goes to another of its files as a page goes anywhere
	 * (`servesFiles`); every other profile serves no file at all.
	 */
	private whereTo(container: BrowserContainer, url: string): PageGoes {
		return servesFiles(container) && isFileUrl(url) ? "go" : pageNavigable(url);
	}

	/**
	 * `contents`' page goes to `url`, another app's, by a road no guard of
	 * its tab heard (Chromium's own launch, `handlePermissions`): handed out
	 * as its tab's every other link out is. False when `contents` is no tab
	 * of this browser's.
	 */
	leave(contents: Electron.WebContents, url: string): boolean {
		const tab = this.tabList.find((one) => one.contents === contents);
		if (tab === undefined) return false;
		if (pageNavigable(url) === "external")
			this.handOut(tab, url, "Chromium's own launch");
		else
			console.error(
				`[devhub] browser: Chromium asked to open ${url} outside; it is never opened from a page`,
			);
		return true;
	}

	/**
	 * `tab`'s page goes outside DevHub (`mailto:`, an app's scheme): the one
	 * road for every such navigation, a link, a redirect, a `window.open`.
	 * Every guard that calls this has already stopped the navigation, at
	 * once: nothing leaves while the person is asked. Asked of the person;
	 * refused, unasked, while an Agent follows the page.
	 * A tab made for a page that never came — its only navigation went
	 * outside, as a `target=_blank` link redirected to `slack:` does — has
	 * nothing to show: it closes whatever the answer, before the question,
	 * which is then asked in the tab left in front (a blank one only when
	 * none is left, `PageQuestions.askExternal`). A tab kept from the last run
	 * is never such a tab (`awaitingFirstPage`).
	 */
	private handOut(tab: Tab, url: string, road: string): void {
		// A navigation heard twice (`will-navigate`, `will-frame-navigate`)
		// after its tab closed for the first: handed out already.
		if (!this.tabList.includes(tab)) return;
		const operated = this.operatorOf(tab) !== undefined;
		// Every link out of a page is on the log with its road and its page
		// (`docs/browser.md`, "Handed to the system"), the refused included.
		console.log(
			`[devhub] browser: tab ${String(tab.number)} (contents ${tab.contents.isDestroyed() ? "gone" : `${String(tab.contents.id)}, ${tab.contents.getURL()}`}) goes to ${url} by ${road}: ${operated ? "refused, an Agent follows the page" : "asked"}`,
		);
		if (tab.awaitingFirstPage === true) this.closeTab(tab.id);
		if (!operated) this.options.external(url, tab);
	}

	/**
	 * Draw a tab's document at `factor` now: the person zoomed its site. A
	 * popup's window is drawn at 100 % (`zoom.ts`).
	 */
	setZoom(tab: BrowserTab, factor: number): void {
		const own = this.tab(tab.id);
		if (own === undefined || own.popupWindow !== undefined) return;
		if (tab.zoom === factor) return;
		tab.zoom = factor;
		this.applyZoom(own);
		this.options.changed();
	}

	/** Of its tab, whichever page it goes to, until it closes. */
	toggleMute(id: PageId): void {
		const contents = this.tab(id)?.contents;
		if (contents === undefined || contents.isDestroyed()) return;
		contents.setAudioMuted(!contents.isAudioMuted());
		this.options.changed();
	}

	/** Whether `tab` is a page of the browser's own that stands: no popup's window, nor one of contents gone. */
	private isLivePage(tab: Tab): boolean {
		return tab.popupWindow === undefined && !tab.contents.isDestroyed();
	}

	/** A tab's zoom on its own contents (`zoom.ts`): isolated, never its site's in the profile. */
	private applyZoom(tab: Tab): void {
		if (!this.isLivePage(tab)) return;
		const factor = tab.zoom ?? 1;
		if (tab.contents.getZoomFactor() !== factor)
			tab.contents.setZoomFactor(factor);
	}

	/** The zoom of `tab`'s page at `url`, its element's from now on. */
	private zoomTo(tab: Tab, url: string): void {
		if (!this.isLivePage(tab)) return;
		this.setZoom(tab, this.options.zoomFor(tab.container, url));
	}

	private setProblem(tab: Tab, problem: Tab["problem"]): void {
		if (tab.problem === undefined && problem === undefined) return;
		if (problem === undefined) delete tab.problem;
		else tab.problem = problem;
		if (tab === this.active) this.placeOverlay();
		this.options.changed();
	}

	activate(id: PageId): void {
		const tab = this.tab(id);
		// A popup's window is never in the page's place.
		if (tab === undefined || tab.popupWindow !== undefined) return;
		if (tab === this.active) return;
		this.active = tab;
		this.placeOverlay();
		this.options.changed();
	}

	/** The tabs being loaded for the first time after the last run (`wake`), and when that load ends. */
	private readonly waking = new Map<Tab, Promise<void>>();

	/**
	 * Load a tab kept from the last run (`BrowserTab.unloaded`): its kept
	 * page with its Back and Forward, or `elsewhere` when a road sent it to
	 * another first (the person's address, a link's fragment), the kept page
	 * the one behind it. Loaded as any tab's first page is
	 * (`loadFirst`): handed to Agents' listeners once that page has
	 * committed. Settled once it has loaded (or failed, or timed out); at
	 * once for a tab that is loaded.
	 */
	private wake(tab: Tab, elsewhere?: FirstPage): Promise<void> {
		const unloaded = tab.unloaded;
		if (unloaded === undefined)
			return this.waking.get(tab) ?? Promise.resolve();
		delete tab.unloaded;
		const { url = unloaded.url, options } = elsewhere ?? {};
		const kept = unloaded.trail ?? { urls: [unloaded.url], at: 0 };
		const page: FirstPage =
			options === undefined
				? { url, trail: trailOf(kept.urls, kept.at, url) }
				: { url, options };
		tab.requested = page.url;
		this.loadingFirst.add(tab);
		this.zoomTo(tab, page.url);
		const done = this.loadFirst(tab, page).finally(() => {
			this.waking.delete(tab);
		});
		this.waking.set(tab, done);
		// Its page is in the area's place now, with what is drawn over it.
		if (tab === this.active) this.placeOverlay();
		this.options.changed();
		return done;
	}

	/**
	 * The one gate of an Agent's road to a tab's page (`WorkspaceBrowser.ready`):
	 * a tab not loaded yet is loaded, and this waits for it.
	 */
	ready(tab: BrowserTab): Promise<void> {
		const own = this.tabList.find((one) => one === tab);
		return own === undefined ? Promise.resolve() : this.wake(own);
	}

	/**
	 * A tab shown: the tab on screen in a pane (`PagesLaid.relay`). One
	 * not loaded yet is loaded now.
	 */
	shown(tab: BrowserTab): void {
		void this.ready(tab);
	}

	/** The person's address, entered in a tab's toolbar. */
	navigate(tab: BrowserTab, url: string): void {
		const own = this.tabList.find((one) => one === tab);
		if (own === undefined) return;
		this.overHung(own, () => void this.load(own, url));
	}

	/**
	 * The person reloads a tab's page: one not loaded yet is loaded, and one
	 * that is the answer to a form is asked about first (`sendAgain`): the
	 * debugger's own reload sends the form again, body and all.
	 */
	reload(tab: BrowserTab): void {
		if (tab.unloaded !== undefined) this.shown(tab);
		else if (!tab.contents.isDestroyed())
			this.overHung(tab, () => {
				void readAgain(tab.contents).then((begun) => {
					if (begun || tab.contents.isDestroyed()) return;
					this.dialogs.sendAgain(tab, () => {
						void tab.mux.devhub("Page.reload").catch((error: unknown) => {
							console.error(
								`[devhub] browser: the form was not sent again: ${failureText(error)}`,
							);
						});
					});
				});
			});
	}

	/**
	 * What is drawn over the page follows the tab whose page is shown, and
	 * whether the browser's page is on screen: called as either changes.
	 */
	placeOverlay(): void {
		const shown = this.pageShown();
		this.cursor.place(shown, shown !== undefined && this.options.onScreen());
		this.pins.place(shown, shown !== undefined && this.options.pageOnScreen());
	}

	/** Close a tab: it leaves the strip, and its page ends. */
	closeTab(id: PageId): void {
		const tab = this.tab(id);
		if (tab === undefined) return;
		this.forget(tab, () => {
			if (tab.popupWindow !== undefined) {
				if (!tab.popupWindow.isDestroyed()) tab.popupWindow.destroy();
			} else this.options.pages.end(tab.contents);
		});
	}

	/**
	 * A tab is gone — closed by the person or an Agent, or its page closed
	 * itself. The tab beside it comes in front, and a container that is not kept
	 * goes with its last tab. `endPage`: for a page that has not ended by itself.
	 */
	private forget(tab: Tab, endPage: () => void = () => undefined): void {
		const index = this.tabList.indexOf(tab);
		if (index < 0) return;
		this.tabList.splice(index, 1);
		this.letGo(tab);
		const wasActive = this.active === tab;
		if (wasActive) {
			// The tab beside it: the next one, else the one before (a popup's
			// window is never in the page's place).
			this.active =
				this.tabList.slice(index).find(inAPane) ??
				this.tabList.slice(0, index).findLast(inAPane);
			this.placeOverlay();
		}
		this.closed.tell(tab);
		this.options.changed();
		// Ended before the wipe: a page still there could write again after it.
		endPage();
		if (
			!keeps(tab.container) &&
			!this.tabList.some((one) => one.container === tab.container)
		)
			this.wipe(tab.container);
	}

	private wipe(container: BrowserContainer): void {
		const { session } = this.containers.profileOf(container);
		this.containers.release(container);
		void Promise.all([session.clearStorageData(), session.clearCache()]).catch(
			(error: unknown) => {
				console.error(
					`[devhub] browser: container ${String(container.number)} lost its last tab, but what its pages left was not wiped; it stays in memory until DevHub quits: ${failureText(error)}`,
				);
			},
		);
	}

	/** `tab`, out of the strip, is followed no more, and what waited on its page is told so. */
	private letGo(tab: Tab): void {
		this.cursor.forget(tab);
		this.pins.forget(tab);
		this.choosers.delete(tab.id);
		this.dialogs.gone(tab, "タブが閉じた");
		tab.mux.dispose();
		applyHolds(this.tabList, this.operated(), [tab]);
	}

	/**
	 * Whether `tab`'s page can go and be loaded again with nothing lost or cut
	 * short: a page of the full session, whose tabs come back as they were
	 * kept, that is loaded and whole, with no Agent on it, no debugger or
	 * window of its own, no dialog, no sound, no download under way, no secret filled
	 * in and nothing the person typed in it.
	 */
	mayRest(tab: BrowserTab): boolean {
		const own = this.tabList.find((one) => one === tab);
		if (own === undefined) return false;
		const { contents } = own;
		return (
			hasPage(own) &&
			own.container === FULL_SESSION &&
			own.popupWindow === undefined &&
			own.typedIn === undefined &&
			this.handedOut(own) &&
			this.agentOf(own) === undefined &&
			!own.mux.hasClients() &&
			!own.mux.guard.locked() &&
			this.dialogs.of(own) === undefined &&
			!this.choosers.has(own.id) &&
			!this.tabList.some(
				(one) => one.openerId === own.id && one.popupWindow !== undefined,
			) &&
			!this.downloads.all().some((one) => one.state === "progressing") &&
			!contents.isDestroyed() &&
			!isBlankTab(contents.getURL()) &&
			!contents.isLoading() &&
			!contents.isCurrentlyAudible() &&
			!contents.isBeingCaptured() &&
			!contents.isDevToolsOpened()
		);
	}

	/**
	 * Put `tab` to sleep (`tabSleep.ts`): in its place, under its id, a tab
	 * not loaded yet that is kept as one is over a restart, and its page ended.
	 * A page's Back and Forward can be given only to contents that have
	 * loaded nothing, so they are others.
	 */
	rest(tab: BrowserTab): void {
		const at = this.tabList.findIndex((one) => one === tab);
		const own = this.tabList[at];
		if (own === undefined || !this.mayRest(own)) return;
		const kept = { ...this.shownPage(own), trail: this.trail(own) };
		// In front, so is the one in its place (`make`: none is).
		if (this.active === own) this.active = undefined;
		this.tabList.splice(at, 1);
		this.letGo(own);
		this.closed.tell(own);
		const { tab: asleep } = this.make({
			container: own.container,
			disposition: "background",
			id: own.id,
			number: own.number,
			at,
			url: kept.url,
			kept,
		});
		asleep.contents.setAudioMuted(own.contents.isAudioMuted());
		this.placeOverlay();
		this.options.pages.end(own.contents);
	}

	/** End every tab: its Workspace was closed. */
	dispose(): void {
		this.control.end();
		for (const tab of [...this.tabList]) this.closeTab(tab.id);
		this.cursor.dispose();
		this.pins.dispose();
	}

	/** Move a tab to `index` in the strip: the person's drag, or the keys. */
	move(id: PageId, index: number): void {
		const from = this.tabList.findIndex((one) => one.id === id);
		if (from < 0) return;
		const [tab] = this.tabList.splice(from, 1);
		this.tabList.splice(clamp(index, 0, this.tabList.length), 0, tab!);
		this.options.changed();
	}

	/**
	 * The tab whose page is in the area's place: the one in front, unless
	 * its page has a problem to say instead (the pane's own page says what
	 * happened, with a reload, where the page would be), or is not loaded
	 * yet (the pane says so until it is).
	 */
	pageShown(): Tab | undefined {
		const tab = this.active;
		return tab === undefined || !hasPage(tab) ? undefined : tab;
	}

	/**
	 * The Agent whose doing what a tab's page does now is, by id: the one
	 * operating it, else the one whose container it is in; undefined: the
	 * person's. A download of an Agent's is saved in the Workspace's folder,
	 * and its page's file chooser and dialogs are held for it.
	 */
	agentOf(tab: BrowserTab): AgentId | undefined {
		return this.operatorOf(tab) ?? ownerOf(tab.container);
	}

	/**
	 * A page opened a file chooser while an Agent had it, and Chromium showed
	 * no dialog (`DebuggerMux.onFileChooser`). Opened by an Agent's act, it
	 * is held for the Agent, who names the file (`sendFiles`); opened by the
	 * person's own click, they get DevHub's open dialog, as they would
	 * Chromium's.
	 */
	private chooserOpened(tab: Tab, chooser: BrowserFileChooser): void {
		if (this.agentOf(tab) !== undefined) {
			this.choosers.set(tab.id, chooser);
			this.options.changed();
			return;
		}
		this.options.files.personChooses(tab, chooser);
	}

	fileChooser(tab: BrowserTab): BrowserFileChooser | undefined {
		return this.choosers.get(tab.id);
	}

	/**
	 * Agent `agent` sends files to a tab's input, or to the chooser its page
	 * holds open: as the person allows (`BrowserFilePorts.approve`), then set
	 * by DevHub itself — no Agent's command sets an input's files
	 * (`policy.ts`).
	 */
	async sendFilesAs(
		agent: { readonly id: AgentId; readonly label: string },
		tab: BrowserTab,
		request: FileInputRequest,
	): Promise<readonly string[]> {
		await tab.mux.guard.watched();
		const of = documentNow(tab);
		const chooser =
			request.node === undefined ? this.choosers.get(tab.id) : undefined;
		if (request.node === undefined && chooser === undefined)
			throw new Refusal(
				"このタブで開いているファイル選択はない。先にページのアップロードのボタンを押す (ファイル選択は開いたまま待つ) か、入力欄の --ref を渡す。",
			);
		// The person allows the files for the page they read of: not for the
		// one its tab, or a chooser opened since, shows once they answered.
		const page = standing(() => {
			const went =
				documentWent(tab, of) ??
				(chooser !== undefined && this.choosers.get(tab.id) !== chooser
					? "ページのファイル選択が閉じた"
					: undefined);
			if (went !== undefined)
				throw new NotTheAgentsTurn(
					`承認を待つあいだに${went}ため、${SENT_NOTHING}いまのページに送るなら、もう一度実行する。`,
				);
		});
		const allowed = page.after(
			await this.allowFilesAs(agent, tab, request, chooser?.multiple),
		);
		const files = page.after(await filesToHand(allowed));
		await tab.mux.devhub(
			"DOM.setFileInputFiles",
			{
				files,
				...(chooser === undefined
					? request.node
					: { backendNodeId: chooser.backendNodeId }),
			},
			chooser?.cdpSession ?? request.cdpSession,
		);
		if (
			chooser !== undefined &&
			this.choosers.get(tab.id) === chooser &&
			this.choosers.delete(tab.id)
		)
			this.options.changed();
		return files;
	}

	/** The files of `request` the page may have, as the person allows. */
	allowFilesAs(
		agent: { readonly id: AgentId; readonly label: string },
		tab: BrowserTab,
		request: Pick<FileInputRequest, "paths" | "gone">,
		multiple = true,
	): Promise<readonly PageFile[]> {
		return this.options.files.approve({
			agent,
			tab,
			paths: request.paths,
			multiple,
			...(request.gone === undefined ? {} : { gone: request.gone }),
		});
	}

	cookies(): Promise<readonly Electron.Cookie[]> {
		return this.options.profile.session.cookies.get({});
	}

	/** Clear what `site` keeps in the profile `tab` is in: the person chose it. */
	clearSite(tab: BrowserTab, site: string): Promise<void> {
		return this.options.clearSite(tab.contents.session, site);
	}

	/** The loaded tabs in the profile of `session`, to be left for a site's data to be cleared. */
	pagesOf(session: Electron.Session): readonly SitePage[] {
		return this.tabList
			.filter(
				({ unloaded, contents }) =>
					unloaded === undefined &&
					!contents.isDestroyed() &&
					contents.session === session,
			)
			.map((tab) => {
				const { contents } = tab;
				const { url } = this.shownPage(tab);
				return {
					number: tab.number,
					contents,
					guard: tab.mux.guard,
					origins: () => originsOf(contents),
					leave: async () => {
						this.dialogs.mayLeave(tab);
						// The strip goes on showing the address it comes back to.
						tab.requested = url;
						await new Promise<void>((resolve) => {
							this.overHung(tab, resolve);
						});
						// A load is told as failed when the one before it is ended by
						// it, so what it says is not whether the page went.
						// An empty page a page opened is of that one's origin; the
						// one loaded here is of none.
						const there = () =>
							!contents.isDestroyed() &&
							isBlankTab(contents.getURL()) &&
							originsOf(contents).every((one) => one === "null");
						for (let i = 0; i < LEAVES && !there(); i += 1)
							await contents.loadURL("about:blank").catch(() => undefined);
						// It outlives the documents of a tab.
						if (there())
							await contents.mainFrame.executeJavaScript('window.name = ""; 0');
					},
					back: () => void this.load(tab, url),
				};
			});
	}

	/** Cookies an Agent sets: it wrote to the sites they are of (`SiteTouches`). */
	async setCookies(
		cookies: readonly Electron.CookiesSetDetails[],
	): Promise<void> {
		const { session } = this.options.profile;
		const at = Date.now();
		for (const cookie of cookies) {
			siteTouches(session).keep(sitesNamed({ ...cookie }), {
				what: "Storage.setCookies",
				at,
			});
			await session.cookies.set(cookie);
		}
	}

	/** Cookies an Agent clears: as those it sets, for every site that had one. */
	async clearCookies(): Promise<void> {
		const { session } = this.options.profile;
		siteTouches(session).keep(await cookieHosts(session), {
			what: "Storage.clearCookies",
			at: Date.now(),
		});
		await session.clearStorageData({
			storages: ["cookies"],
		});
	}
}

/**
 * A tab's page: the one it shows, or the one it was sent to while its
 * element's own empty page still stands (before Chromium commits the load).
 */
function shownOrAsked(tab: Tab): string {
	const shown = tab.contents.getURL();
	return isBlankTab(shown) ? (tab.requested ?? shown) : shown;
}

/** The pages of a trail as an unloaded tab keeps them: by address, their titles not kept. */
function untitled(urls: readonly string[]): PageAddress[] {
	return urls.map((url) => ({ url, title: "" }));
}
