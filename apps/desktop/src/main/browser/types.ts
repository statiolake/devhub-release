/**
 * What the two roads in — the CLI's driver and the CDP endpoint — need of a
 * Workspace's browser, said once so both are written against the same thing
 * and a test can hand them a real one without the window.
 */

import type { BrowserPageProblemWire } from "../../ipc/contract.js";
import type { AuditLog } from "./audit.js";
import type { BrowserControl } from "./control.js";
import type { DebuggerMux } from "./debuggerMux.js";
import type { TabDisposition } from "./pagePolicy.js";

/** One tab: a page in DevHub's profile (or a secret one): a view main lays over the window (`tabViews.ts`), or a popup's own window. */
export interface BrowserTab {
	/** DevHub's id for it, stable while it is open (the strip's order is not). */
	readonly id: number;
	readonly contents: Electron.WebContents;
	readonly mux: DebuggerMux;
	/** The tab that opened it, for a popup. */
	readonly openerId?: number;
	/**
	 * A popup with features (`pagePolicy.ts`, rule f): its page is in a small
	 * window of its own over DevHub's, not a view in DevHub's. It is
	 * a tab for Agents and scripts (they drive it, and see its opener), never
	 * in the page's place, and never kept across a restart.
	 */
	readonly popupWindow?: Electron.BrowserWindow;
	/**
	 * Its session is not kept: an in-memory profile of its own (with its
	 * popups), gone when it closes.
	 */
	readonly incognito: boolean;
	/**
	 * Its container: 0 the full session (the kept profile), 1, 2, 3 … a
	 * secret container, shared by every tab in it.
	 */
	readonly container: number;
	/**
	 * The trusted folder whose local files its container serves
	 * (`localFiles.ts`), by real path: none for the full session and a
	 * secret container. What the container is, by name, is
	 * `model/browserContainer.ts`.
	 */
	readonly folder?: string;
	/**
	 * The Agent whose container it is in, as the Sidebar names it, and the
	 * container's name in that Agent's namespace; absent: the person's.
	 */
	readonly owner?: string;
	readonly containerName?: string;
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
	problem?: BrowserPageProblemWire;
}

export interface BrowserDownload {
	readonly id: number;
	readonly url: string;
	readonly path: string;
	readonly state: "progressing" | "completed" | "cancelled" | "interrupted";
	readonly received: number;
	readonly total: number;
	/**
	 * It began during an Agent's act (`WorkspaceBrowserImpl.agentActs`), or
	 * in an Agent's container: saved in the Workspace's folder, and
	 * `browser downloads` lists it. The person's own are no Agent's business.
	 */
	readonly agent: boolean;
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
	readonly sessionId?: string;
	readonly multiple: boolean;
}

/** Files an Agent names for a page's file input (`WorkspaceBrowser.sendFiles`). */
export interface FileRequest {
	/** Absolute paths on this Mac. */
	readonly paths: readonly string[];
	/**
	 * The input, as CDP names a node (`backendNodeId`, `nodeId` or
	 * `objectId`); absent: the file chooser the page holds open.
	 */
	readonly node?: Readonly<Record<string, unknown>>;
	readonly sessionId?: string;
	/** The asking command went away: the person's question is withdrawn. */
	readonly gone?: AbortSignal;
}

/** One Workspace's browser, as the roads in see it. */
export interface WorkspaceBrowser {
	readonly workspaceId: string;
	readonly control: BrowserControl;
	readonly audit: AuditLog;
	/** In the strip's order. */
	tabs(): readonly BrowserTab[];
	/** The tab in front, the one the person sees. */
	activeTab(): BrowserTab | undefined;
	/** Open a tab loading `url`, in front unless its disposition says behind. */
	openTab(
		url: string,
		options?: {
			readonly disposition?: TabDisposition;
			readonly incognito?: boolean;
			/** A container by number; absent, `incognito` or the front tab's. */
			readonly container?: number;
			/**
			 * An Agent's own container by name (`AgentBrowser`): the person's
			 * roads name none.
			 */
			readonly named?: string;
			readonly id?: number;
		},
	): Promise<BrowserTab>;
	activate(id: number): void;
	closeTab(id: number): void;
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
	sendFiles(tab: BrowserTab, request: FileRequest): Promise<readonly string[]>;
	/** The kept profile's cookies, for `Storage.getCookies`. */
	cookies(): Promise<readonly Electron.Cookie[]>;
	setCookies(cookies: readonly Electron.CookiesSetDetails[]): Promise<void>;
	clearCookies(): Promise<void>;
	/**
	 * Agent `agentId` acts on `tab`: it operates the page from now until its
	 * turn ends (`model/appModel.ts` `touches`).
	 */
	touch(tab: BrowserTab, agentId: string): void;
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
