/**
 * What the two roads in — the CLI's driver and the CDP endpoint — need of a
 * Workspace's browser, said once so both are written against the same thing
 * and a test can hand them a real one without the window.
 */

import type { AuditLog } from "./audit.js";
import type { BrowserControl } from "./control.js";
import type { DebuggerMux } from "./debuggerMux.js";

/** One tab: a page in DevHub's profile (or an incognito one), in its own view. */
export interface BrowserTab {
	/** DevHub's id for it, stable while it is open (the strip's order is not). */
	readonly id: number;
	readonly contents: Electron.WebContents;
	readonly mux: DebuggerMux;
	/** The tab that opened it, for a popup. */
	readonly openerId?: number;
	/**
	 * Its session is not kept: an in-memory profile of its own (with its
	 * popups), gone when it closes.
	 */
	readonly incognito: boolean;
	/** The Agent acting on it last, while it does: the strip names it. */
	actor?: string;
	/** Chromium's id for the tab, once asked (`targetIdOf`). */
	targetId?: string;
}

export interface BrowserDownload {
	readonly id: number;
	readonly url: string;
	readonly path: string;
	readonly state: "progressing" | "completed" | "cancelled" | "interrupted";
	readonly received: number;
	readonly total: number;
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
	/** Open a tab loading `url`, in front when `activate`. */
	openTab(
		url: string,
		options?: {
			readonly activate?: boolean;
			readonly incognito?: boolean;
			readonly actor?: string;
		},
	): Promise<BrowserTab>;
	activate(id: number): void;
	closeTab(id: number): void;
	/** Hear a tab arriving — a popup, a `newPage`, the person's own. */
	onTabAdded(listener: (tab: BrowserTab) => void): () => void;
	onTabClosed(listener: (tab: BrowserTab) => void): () => void;
	downloads(): readonly BrowserDownload[];
	/** The kept profile's cookies, for `Storage.getCookies`. */
	cookies(): Promise<readonly Electron.Cookie[]>;
	setCookies(cookies: readonly Electron.CookiesSetDetails[]): Promise<void>;
	clearCookies(): Promise<void>;
	/** An Agent is acting on a tab (or stopped: `undefined`): the strip names it. */
	setActor(tab: BrowserTab, agentId: string | undefined): void;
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
