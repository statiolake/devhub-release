/**
 * What the two roads in — the CLI's driver and the CDP endpoint — need of a
 * Workspace's browser, said once so both are written against the same thing
 * and a test can hand them a real one without the window.
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { type AgentRoad, type AuditLog } from "./audit.js";
import type { BrowserContainer } from "../../model/browserContainer.js";
import type { BrowserTrail } from "../../model/browserTrail.js";
import type { PageProblem, PageAddress } from "../../model/browserStates.js";
import type { AgentControl } from "./control.js";
import type { DebuggerMux } from "./debuggerMux.js";
import type { PageFile } from "./pageFile.js";
import type { PageDialog } from "./pageDialogs.js";
import type { TabDisposition } from "./pagePolicy.js";
import type { BrowserDownloadWire } from "../../ipc/pageHost.js";

/**
 * Chromium's ERR_ABORTED: a load superseded by another, stopped by the
 * person, or turned into a download. Nothing failed.
 */
export const LOAD_ABORTED = -3;

/** A page as it is kept: its address, title, and Back and Forward. */
export interface KeptPage extends PageAddress {
	readonly trail?: BrowserTrail | undefined;
}

/** One tab: a page in DevHub's profile (or a secret one): a view main lays over the window (`tabViews.ts`), or a popup's own window. */
export interface BrowserTab {
	/** DevHub's id for it, stable while it is open (the strip's order is not). */
	readonly id: BrowserTabId;
	readonly contents: Electron.WebContents;
	readonly mux: DebuggerMux;
	/** The tab that opened it, for a popup. */
	readonly openerId?: BrowserTabId;
	/**
	 * A popup with features (`pagePolicy.ts`, rule f): its page is in a small
	 * window of its own over DevHub's, not a view in DevHub's. It is
	 * a tab for Agents and scripts (they drive it, and see its opener), never
	 * in the page's place, and never kept across a restart.
	 */
	readonly popupWindow?: Electron.BrowserWindow;
	/**
	 * Its container (`model/browserContainer.ts`): which profile it is in,
	 * whose, and what may be done in it. Its popups are in it too.
	 */
	readonly container: BrowserContainer;
	/**
	 * The zoom its page is drawn at, DevHub's (`zoom.ts`): its site's, said
	 * as each navigation starts and when the person zooms; its page's own
	 * factor in Chromium's isolated zoom mode. A popup's window has none (100 %).
	 */
	zoom?: number;
	/** Chromium's id for the tab, once asked (`targetIdOf`). */
	targetId?: string;
	/**
	 * Why its page shows nothing: its last navigation failed, or its
	 * renderer went. Electron draws neither (no error page of Chromium's, no
	 * sad tab): the pane says it, with a reload, in the page's place. Cleared
	 * when the next navigation starts.
	 */
	problem?: PageProblem;
	/**
	 * A tab kept from the last run, or put to sleep (`tabSleep.ts`), not loaded yet: its page's
	 * address, title and Back and Forward as they were kept, and nothing
	 * loaded in its contents. It loads once it is shown (the tab on screen in a pane) or
	 * an Agent reaches it (`WorkspaceBrowser.ready`). Until then a list says it as it was kept (`pageOf`).
	 */
	unloaded?: KeptPage;
}

/** Whether its page is a view in DevHub's window, which a pane shows: any but a popup with a window of its own. */
export function inAPane(tab: BrowserTab): boolean {
	return tab.popupWindow === undefined;
}

/** The zoom the tab's page is drawn at: DevHub's units over the page's CSS pixels. */
export function zoomOf(tab: BrowserTab): number {
	return tab.zoom ?? 1;
}

/** Whether a tab has its page to show: loaded, and no problem to say in its place. */
export function hasPage(tab: BrowserTab): boolean {
	return tab.problem === undefined && tab.unloaded === undefined;
}

/** What a page's script came to, as an Agent reads it. */
export function resultShown(value: unknown): string {
	return value === undefined ? "undefined" : JSON.stringify(value, null, 2);
}

/**
 * What a tab's page is, as a list says it: its address and title, the
 * kept ones while it is not loaded yet (`BrowserTab.unloaded`). Reading it
 * loads nothing.
 */
export function pageOf(tab: BrowserTab): PageAddress {
	if (tab.unloaded !== undefined)
		return { url: tab.unloaded.url, title: tab.unloaded.title };
	if (tab.contents.isDestroyed()) return { url: "", title: "" };
	return { url: tab.contents.getURL(), title: tab.contents.getTitle() };
}

/** The page in front of the person: of no tab, no page. */
export function pageInFront(tab: BrowserTab | undefined): PageAddress {
	return tab === undefined ? { url: "", title: "" } : pageOf(tab);
}

export interface BrowserDownload extends Omit<BrowserDownloadWire, "name"> {
	readonly url: string;
	readonly path: string;
	/**
	 * The Agent whose act began it (`WorkspaceBrowserImpl.agentOf`), or in
	 * whose container it began: saved in the Workspace's folder, and that
	 * Agent's `browser downloads` lists it. The person's own have none.
	 */
	readonly agentId?: AgentId;
	/** Why it did not start, when it could not be saved at all. */
	readonly failure?: string;
}

/**
 * A page's file chooser (`<input type=file>`), opened during an Agent's
 * act and held for it: no dialog is shown, the Agent names the file
 * (`browser file-upload --path`).
 */
export interface BrowserFileChooser {
	/** The input it is for. */
	readonly backendNodeId: number;
	/** The frame's session, when the input is in a frame of another process. */
	readonly cdpSession?: string;
	readonly multiple: boolean;
}

/** Files an Agent names for a page's file input (`WorkspaceBrowser.sendFiles`). */
export interface FileInputRequest {
	/** Absolute paths on this Mac. */
	readonly paths: readonly string[];
	/**
	 * The input, as CDP names a node (`backendNodeId`, `nodeId` or
	 * `objectId`); absent: the file chooser the page holds open.
	 */
	readonly node?: Readonly<Record<string, unknown>>;
	readonly cdpSession?: string;
	/** The asking command went away: the person's question is withdrawn. */
	readonly gone?: AbortSignal;
}

/** How an Agent opens a tab. */
export interface OpenTabOptions {
	readonly disposition?: TabDisposition;
	readonly incognito?: boolean;
	/** A container of the Agent's own by name, or `full`. */
	readonly named?: string;
	/** Told before anything can refuse it, when it is to open where nothing is kept. */
	readonly unkept?: () => void;
}

/** One Workspace's browser, as an Agent's roads in see it (`AgentBrowser`). */
export interface WorkspaceBrowser {
	readonly workspaceId: WorkspaceId;
	/** The Agent's view of the browser's control: its own grants, the browser's holder. */
	readonly control: AgentControl;
	readonly audit: AuditLog;
	/** In the strip's order. */
	tabs(): readonly BrowserTab[];
	/** The tab with this number, a popup's window too; undefined: it is closed. */
	tab(id: BrowserTabId): BrowserTab | undefined;
	/** The tab in front of the browser: the last one opened or chosen in it, whether or not a pane shows it (`isOnScreen`). */
	activeTab(): BrowserTab | undefined;
	/** Whether the person has the tab's page on screen now: in a pane, or in a popup's own window. */
	isOnScreen(tab: BrowserTab): boolean;
	/**
	 * The one gate of every Agent's road to a tab's page (a verb, a
	 * screenshot, a script's page): a tab not loaded yet
	 * (`BrowserTab.unloaded`) is loaded first, and this waits for that
	 * load. Settled at once for a tab that is loaded. Listing the tabs
	 * never goes through it: a list loads nothing.
	 */
	ready(tab: BrowserTab): Promise<void>;
	/** Open a tab loading `url`, in front unless its disposition says behind. */
	openTab(url: string, options?: OpenTabOptions): Promise<BrowserTab>;
	activate(id: BrowserTabId): void;
	closeTab(id: BrowserTabId): void;
	/** Hear a tab arriving — a popup, a `newPage`, the person's own. */
	onTabAdded(listener: (tab: BrowserTab) => void): () => void;
	onTabClosed(listener: (tab: BrowserTab) => void): () => void;
	downloads(): readonly BrowserDownload[];
	/** The file chooser a tab's page holds open for an Agent, if any. */
	fileChooser(tab: BrowserTab): BrowserFileChooser | undefined;
	/**
	 * Send files to a tab's file input as the person allows
	 * (`docs/browser.md`, "Files: downloads and uploads"): asked of them,
	 * or inside the Workspace's folder when they left it to Agents. The
	 * files sent; a refusal says why nothing was.
	 */
	sendFiles(
		tab: BrowserTab,
		request: FileInputRequest,
	): Promise<readonly string[]>;
	/**
	 * The files a page may be handed, asked for and answered as `sendFiles`
	 * asks, for the one act that hands them over itself (a drag's drop).
	 */
	allowFiles(
		tab: BrowserTab,
		paths: readonly string[],
	): Promise<readonly PageFile[]>;
	/**
	 * The JavaScript dialog a tab's page holds open, waiting for its
	 * answer (`pageDialogs.ts`); none: the page is not asking.
	 */
	dialog(tab: BrowserTab): PageDialog | undefined;
	/**
	 * This Agent answers the dialog of a tab's page, by `road`: OK
	 * (`accept`, with `text` for a prompt; none keeps its default) or
	 * cancel. Throws when the page holds none. The dialog it answered.
	 */
	answerDialog(
		tab: BrowserTab,
		accept: boolean,
		text: string | undefined,
		road: AgentRoad,
	): PageDialog;
	/** Hear a dialog a tab's page opens. */
	onDialog(listener: (tab: BrowserTab, dialog: PageDialog) => void): () => void;
	/** The kept profile's cookies, for `Storage.getCookies`. */
	cookies(): Promise<readonly Electron.Cookie[]>;
	setCookies(cookies: readonly Electron.CookiesSetDetails[]): Promise<void>;
	/**
	 * Clear what `site` keeps in the profile of `tab`: chosen by the person in
	 * a fill's question. No verb, script or CDP command reaches it.
	 */
	clearSite(tab: BrowserTab, site: string): Promise<void>;
	clearCookies(): Promise<void>;
	/**
	 * Agent `agentId` acts on `tab`: it operates the page from now until its
	 * turn ends (`model/appModel.ts` `touches`).
	 */
	touch(tab: BrowserTab, agentId: AgentId): void;
}

/** Chromium's own id for a tab, which Playwright keys its main frame by. */
export async function targetIdOf(tab: BrowserTab): Promise<string> {
	if (tab.targetId !== undefined) return tab.targetId;
	const answer = (await tab.mux.internal("Target.getTargetInfo")) as {
		targetInfo: { targetId: string };
	};
	tab.targetId = answer.targetInfo.targetId;
	return tab.targetId;
}
