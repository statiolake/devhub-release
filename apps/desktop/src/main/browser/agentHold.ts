/**
 * What a page an Agent operates (`docs/browser.md`, "Operated pages") is given
 * meanwhile, whatever the window's state and whether its tab is shown. An
 * Agent's verb, script or CDP session on a stalled page would otherwise wait
 * for timers that do not fire, frames that are not drawn, or a page that paused
 * itself on `visibilitychange`, and fail.
 *
 * Here: its throttling is off, by which it also reads `visible`; and the app is
 * kept from being suspended, since macOS's App Nap would slow a hidden app's
 * timers whatever Chromium does. It is drawn unseen by where it is laid
 * (`tabViews.ts`, rule c), and has the focus by emulation (`DebuggerMux`).
 *
 * Let go, it is at once as the platform has it: `setBackgroundThrottling(true)`
 * hides a page whose window is hidden again, and its renderer takes the
 * visibility the browser last sent.
 */

import type { PowerBlocker } from "../shell/keepAwake.js";
import type { AgentId } from "../../model/ids.js";
import type { BrowserTab } from "./types.js";

export type AppAwake = Pick<PowerBlocker, "start" | "stop">;

let awake: AppAwake | undefined;
let awakeId: number | undefined;
const heldPages = new Set<object>();
/** As each tab was last made. */
const applied = new WeakMap<BrowserTab, boolean>();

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

/** For tests. */
export function heldPageCount(): number {
	return heldPages.size;
}

/**
 * `held`: the operated ones (`WorkspaceBrowser.operated`). `gone` tabs are let
 * go.
 */
export function applyHolds(
	tabs: readonly BrowserTab[],
	held: ReadonlyMap<BrowserTab, AgentId>,
	gone: readonly BrowserTab[] = [],
): void {
	for (const tab of [...tabs, ...gone]) {
		const on = held.has(tab) && !gone.includes(tab);
		if (on) heldPages.add(tab);
		else heldPages.delete(tab);
		// A page starts as the platform has it: each is touched only as its hold
		// begins and ends.
		if ((applied.get(tab) ?? false) === on) continue;
		applied.set(tab, on);
		if (tab.contents.isDestroyed()) continue;
		tab.contents.setBackgroundThrottling(!on);
	}
	settleAwake();
}
