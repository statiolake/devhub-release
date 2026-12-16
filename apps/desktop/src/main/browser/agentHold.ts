/**
 * A page an Agent works on is a page in front (docs/decisions/window.md, 2).
 *
 * By default everything DevHub draws follows the platform's power saving:
 * Chromium throttles a hidden or covered window's pages, macOS naps a hidden
 * app. The one exception is a built-in browser page an Agent is working on.
 * It behaves as a visible page in the foreground for as long as the Agent
 * works on it, whatever the window's state and whether its tab is shown or
 * kept. An Agent's verb, script or CDP session on a stalled page would
 * otherwise wait for timers that do not fire, frames that are not drawn, or
 * a page that paused itself on `visibilitychange`, and fail.
 *
 * "An Agent is working on it" is the one fact of an operated page: an
 * Agent's turn acted on it (`model/appModel.ts` `touches`, read through
 * `BrowserHost`'s `operator`).
 * - It begins at the Agent's first act on the page in a turn: a verb of the
 *   CLI's driver, a script's call, a CDP command.
 * - It ends when that turn does (the prompt is the person's again), when the
 *   person takes the browser over, or with the Agent.
 * - A popup opened from an operated page is operated with it.
 *
 * While held, a page gets three things, and loses them when the hold ends:
 * - It is not throttled: `setBackgroundThrottling(false)` on its contents.
 *   Its timers and `requestAnimationFrame` run at their rate in a hidden
 *   window.
 * - It is told it is visible (`tellVisible`): a `<webview>`'s page reads
 *   its window's visibility, not its own.
 * - It has the focus: focus emulation is on for every attachment
 *   (`DebuggerMux`).
 * While any page is held, the app is kept from being suspended: on macOS,
 * App Nap would slow a hidden app's timers whatever Chromium does.
 *
 * Once let go, a page is at once as the platform has it: in a hidden
 * window, told `hidden`, its timers and frames throttled.
 * `setBackgroundThrottling(true)` hides a page whose window is hidden again,
 * and its renderer takes the visibility the browser last sent.
 */

import { electron } from "../electron.js";
import type { BrowserTab } from "./types.js";

const hostWindow = (host: Electron.WebContents) =>
	electron.BrowserWindow.fromWebContents(host) ?? undefined;

/** What holds the app awake while some page is held: macOS's power-save blocker. */
export interface AppAwake {
	start(): number;
	stop(id: number): void;
}

let awake: AppAwake | undefined;
let awakeId: number | undefined;
const heldPages = new Set<object>();
/** What each tab was last made: held (`true`) or as the platform has it. */
const applied = new WeakMap<BrowserTab, boolean>();

/** From now on, hold the app awake with `blocker` while a page is held. */
export function keepAppAwakeWith(blocker: AppAwake | undefined): void {
	awake = blocker;
}

function settleAwake(): void {
	if (heldPages.size > 0 && awakeId === undefined && awake !== undefined)
		awakeId = awake.start();
	else if (heldPages.size === 0 && awakeId !== undefined) {
		awake?.stop(awakeId);
		awakeId = undefined;
	}
}

/** Pages held now, app-wide (for tests). */
export function heldPageCount(): number {
	return heldPages.size;
}

/**
 * The operated tabs, out of `tabs`, each with the Agent operating it (by
 * id): each `operator` names, and each popup whose opener is operated, by
 * the opener's Agent.
 */
export function operatedTabs(
	tabs: readonly BrowserTab[],
	operator: (tab: BrowserTab) => string | undefined,
): Map<BrowserTab, string> {
	const operated = new Map<BrowserTab, string>();
	for (const tab of tabs) {
		const agent = operator(tab);
		if (agent !== undefined) operated.set(tab, agent);
	}
	let grew = true;
	while (grew) {
		grew = false;
		for (const tab of tabs) {
			if (operated.has(tab) || tab.openerId === undefined) continue;
			const opener = tabs.find((one) => one.id === tab.openerId);
			const agent = opener === undefined ? undefined : operated.get(opener);
			if (agent !== undefined) {
				operated.set(tab, agent);
				grew = true;
			}
		}
	}
	return operated;
}

/**
 * Make each tab as the hold says, now: `held` are the operated ones
 * (`operatedTabs`). Level-triggered, so calling it again changes nothing
 * that is already so. `gone` tabs are let go.
 */
export function applyHolds(
	tabs: readonly BrowserTab[],
	held: ReadonlyMap<BrowserTab, string>,
	gone: readonly BrowserTab[] = [],
): void {
	for (const tab of [...tabs, ...gone]) {
		const on = held.has(tab) && !gone.includes(tab);
		if (on) heldPages.add(tab);
		else heldPages.delete(tab);
		// A page starts as the platform has it (throttled, told the truth):
		// only a change is made, so each tab is touched when its hold begins
		// and when it ends.
		if ((applied.get(tab) ?? false) === on) continue;
		applied.set(tab, on);
		if (tab.contents.isDestroyed()) continue;
		tab.contents.setBackgroundThrottling(!on);
		tellVisible(tab.contents, on);
	}
	settleAwake();
}

/**
 * Electron's channel to a `<webview>`'s page for its `document.hidden` and
 * `visibilityState`. These are Electron's, not Chromium's: Electron
 * defines them on the guest's `document` from the embedder window's
 * `isVisible() && !isMinimized()`, sent on every show, hide, minimize and
 * restore and on each `dom-ready` (its `guest-view-manager` and
 * `window-setup`, read in 44.12.2's source). The page's throttling does
 * not reach them, so a held guest in a hidden window drew at full rate and
 * read `hidden` (measured). There is no public API for them.
 */
const GUEST_VISIBILITY = "GUEST_INSTANCE_VISIBILITY_CHANGE";

interface GuestInternals {
	_sendInternal?: (channel: string, ...args: unknown[]) => void;
	[SENT]?: (channel: string, ...args: unknown[]) => void;
}
const SENT = Symbol("devhub.agentHold.sendInternal");
/** Guests told they are visible now, whatever their window says. */
const toldVisible = new WeakSet<object>();
/** What Electron last told each guest of its window, while it was held. */
const windowSaid = new WeakMap<object, unknown>();

/**
 * Tell a guest's page it is visible (`on`) for as long as it is held, or
 * what its window says once the hold ends. Electron's own messages to a
 * held guest are kept back, and the last one is said when it ends. Not a
 * guest (a popup's window, a stand-in): nothing to do, its visibility is
 * Chromium's and its throttling covers it.
 */
function tellVisible(contents: Electron.WebContents, on: boolean): void {
	const guest = contents as unknown as GuestInternals;
	if (typeof guest._sendInternal !== "function") return;
	if (contents.getType() !== "webview") return;
	if (guest[SENT] === undefined) {
		const send = guest._sendInternal.bind(contents);
		guest[SENT] = send;
		guest._sendInternal = (channel: string, ...args: unknown[]) => {
			if (channel === GUEST_VISIBILITY && toldVisible.has(contents)) {
				windowSaid.set(contents, args[0]);
				return;
			}
			send(channel, ...args);
		};
	}
	const send = guest[SENT];
	if (on) {
		toldVisible.add(contents);
		send(GUEST_VISIBILITY, "visible");
		return;
	}
	toldVisible.delete(contents);
	const said = windowSaid.get(contents);
	windowSaid.delete(contents);
	if (said !== undefined) send(GUEST_VISIBILITY, said);
	else send(GUEST_VISIBILITY, windowVisibility(contents));
}

/** What Electron would tell a guest of its window now. */
function windowVisibility(contents: Electron.WebContents): string {
	const host = contents.hostWebContents as Electron.WebContents | null;
	const window = host === null ? undefined : hostWindow(host);
	return window === undefined || (window.isVisible() && !window.isMinimized())
		? "visible"
		: "hidden";
}
