/**
 * What the two roads in, the CLI's driver and the CDP endpoint, need of a
 * Workspace's browser.
 */

import type { PageId, AgentId, WorkspaceId } from "../../model/ids.js";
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

export interface KeptPage extends PageAddress {
	readonly trail?: BrowserTrail | undefined;
}

/** One tab: a page of `tabViews.ts`, or a popup's own window. */
export interface BrowserTab {
	/** Stable while it is open, as the strip's order is not. */
	readonly id: PageId;
	/** What a person and an Agent call it by. */
	readonly number: number;
	readonly contents: Electron.WebContents;
	readonly mux: DebuggerMux;
	/** For a popup: the tab that opened it. */
	readonly openerId?: PageId;
	/**
	 * A popup with features (`pagePolicy.ts`): its page is in this window. It is a
	 * tab for Agents and scripts (they drive it, and see its opener), never in the
	 * page's place, and never kept across a restart.
	 */
	readonly popupWindow?: Electron.BrowserWindow;
	/** Its popups are in it too. */
	readonly container: BrowserContainer;
	/** Its site's (`zoom.ts`). A popup's window has none. */
	zoom?: number;
	/** Once asked (`targetIdOf`). */
	targetId?: string;
	/**
	 * Why its page shows nothing: its last navigation failed, or its renderer
	 * went. Cleared when the next navigation starts.
	 */
	problem?: PageProblem;
	/**
	 * A tab kept from the last run, or put to sleep (`tabSleep.ts`), and not
	 * loaded yet: its page as it was kept, nothing loaded in its contents. It
	 * loads once a pane shows it or an Agent reaches it
	 * (`WorkspaceBrowser.ready`).
	 */
	unloaded?: KeptPage;
}

/** Any but a popup with a window of its own. */
export function inAPane(tab: BrowserTab): boolean {
	return tab.popupWindow === undefined;
}

/** DevHub's units over the page's CSS pixels. */
export function zoomOf(tab: BrowserTab): number {
	return tab.zoom ?? 1;
}

/** Loaded, and no problem to say in its place. */
export function hasPage(tab: BrowserTab): boolean {
	return tab.problem === undefined && tab.unloaded === undefined;
}

/** What a page's script came to, as an Agent reads it. */
export function resultShown(value: unknown): string {
	return value === undefined ? "undefined" : JSON.stringify(value, null, 2);
}

const NO_PAGE: PageAddress = { url: "", title: "" };

/**
 * What a list says of a tab, the page as it was kept while it is not loaded
 * yet. Reading it loads nothing.
 */
export function pageOf(tab: BrowserTab): PageAddress {
	if (tab.unloaded !== undefined)
		return { url: tab.unloaded.url, title: tab.unloaded.title };
	if (tab.contents.isDestroyed()) return NO_PAGE;
	return { url: tab.contents.getURL(), title: tab.contents.getTitle() };
}

/** Of no tab, no page. */
export function pageInFront(tab: BrowserTab | undefined): PageAddress {
	return tab === undefined ? NO_PAGE : pageOf(tab);
}

export interface BrowserDownload extends Omit<BrowserDownloadWire, "name"> {
	readonly url: string;
	readonly path: string;
	/**
	 * The Agent whose act began it (`WorkspaceBrowserImpl.agentOf`), or in whose
	 * container it began. The person's own have none.
	 */
	readonly agentId?: AgentId;
	/** When it could not be saved at all. */
	readonly failure?: string;
}

/**
 * A page's file chooser (`<input type=file>`), opened during an Agent's act and
 * held for it.
 */
export interface BrowserFileChooser {
	/** Of the input it is for. */
	readonly backendNodeId: number;
	/** The frame's session, when the input is in a frame of another process. */
	readonly cdpSession?: string;
	readonly multiple: boolean;
}

export interface FileInputRequest {
	/** Absolute, on this Mac. */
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

export interface OpenTabOptions {
	readonly disposition?: TabDisposition;
	readonly incognito?: boolean;
	/** A container of the Agent's own by name, or `full`. */
	readonly named?: string;
	/**
	 * Told, before anything can refuse it, that it is to open where nothing is
	 * kept.
	 */
	readonly unkept?: () => void;
}

export interface WorkspaceBrowser {
	readonly workspaceId: WorkspaceId;
	/** The Agent's own grants, the browser's holder. */
	readonly control: AgentControl;
	readonly audit: AuditLog;
	/** In the strip's order. */
	tabs(): readonly BrowserTab[];
	/** A popup's window too; undefined: it is closed. */
	tab(id: PageId): BrowserTab | undefined;
	/**
	 * The last one opened or chosen in the browser, whether or not a pane shows it
	 * (`isOnScreen`).
	 */
	activeTab(): BrowserTab | undefined;
	/** In a pane, or in a popup's own window. */
	isOnScreen(tab: BrowserTab): boolean;
	/**
	 * The one gate of every Agent's road to a tab's page (a verb, a screenshot, a
	 * script's page): one not loaded yet (`BrowserTab.unloaded`) is loaded first,
	 * and this waits for that load.
	 */
	ready(tab: BrowserTab): Promise<void>;
	openTab(url: string, options?: OpenTabOptions): Promise<BrowserTab>;
	activate(id: PageId): void;
	closeTab(id: PageId): void;
	/** A popup, a `newPage`, the person's own. */
	onTabAdded(listener: (tab: BrowserTab) => void): () => void;
	onTabClosed(listener: (tab: BrowserTab) => void): () => void;
	downloads(): readonly BrowserDownload[];
	/** Held for an Agent. */
	fileChooser(tab: BrowserTab): BrowserFileChooser | undefined;
	/**
	 * As the person allows (`docs/browser.md`, "Files: downloads and uploads").
	 * The files sent; a refusal says why nothing was.
	 */
	sendFiles(
		tab: BrowserTab,
		request: FileInputRequest,
	): Promise<readonly string[]>;
	/**
	 * Asked for and answered as `sendFiles` asks, for the one act that hands them
	 * over itself (a drag's drop).
	 */
	allowFiles(
		tab: BrowserTab,
		paths: readonly string[],
	): Promise<readonly PageFile[]>;
	/** Waiting for its answer; none: the page is not asking. */
	dialog(tab: BrowserTab): PageDialog | undefined;
	/**
	 * `accept`: OK, with `text` for a prompt (none keeps its default); else
	 * cancel. Throws when the page holds none. Returns the dialog it answered.
	 */
	answerDialog(
		tab: BrowserTab,
		accept: boolean,
		text: string | undefined,
		road: AgentRoad,
	): PageDialog;
	onDialog(listener: (tab: BrowserTab, dialog: PageDialog) => void): () => void;
	/** The kept profile's. */
	cookies(): Promise<readonly Electron.Cookie[]>;
	setCookies(cookies: readonly Electron.CookiesSetDetails[]): Promise<void>;
	/**
	 * What `site` keeps in the profile of `tab`, chosen by the person in a fill's
	 * question. No verb, script or CDP command reaches it.
	 */
	clearSite(tab: BrowserTab, site: string): Promise<void>;
	clearCookies(): Promise<void>;
	/**
	 * `agentId` operates the page from now until its turn ends
	 * (`model/appModel.ts`, `touches`).
	 */
	touch(tab: BrowserTab, agentId: AgentId): void;
}

/** Chromium's own, which Playwright keys its main frame by. */
export async function targetIdOf(tab: BrowserTab): Promise<string> {
	if (tab.targetId !== undefined) return tab.targetId;
	const answer = (await tab.mux.internal("Target.getTargetInfo")) as {
		targetInfo: { targetId: string };
	};
	tab.targetId = answer.targetInfo.targetId;
	return tab.targetId;
}
