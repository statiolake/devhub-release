/**
 * The browsers' tabs no one has used for a while, put to sleep: a page that
 * is loaded costs its memory whether it is looked at or not. One asleep is
 * a tab not loaded yet (`BrowserTab.unloaded`), as one kept from the last run
 * is, and is loaded again the same way: once it is shown or an Agent
 * reaches it.
 *
 * A tab is in use while a pane on screen shows it, and while something of it
 * would be lost or cut short without its page
 * (`WorkspaceBrowserImpl.mayRest`). It sleeps once it has been out of use for
 * `[browser] sleep_minutes`.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { BrowserTab } from "./types.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";

/** How often the tabs are looked at. */
const LOOK_MS = 60_000;

export interface TabSleepPorts {
	readonly browsers: ReadonlyMap<
		WorkspaceId,
		Pick<WorkspaceBrowserImpl, "tabs" | "mayRest" | "rest">
	>;
	/** Whether a pane on screen shows it. */
	onScreen(tab: BrowserTab): boolean;
	/** `[browser] sleep_minutes`, in milliseconds; 0: none sleeps. */
	after(): number;
}

export class TabSleep {
	/** When each tab was last seen in use. */
	private readonly used = new WeakMap<BrowserTab, number>();
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private readonly ports: TabSleepPorts) {}

	start(): void {
		this.timer ??= setInterval(() => {
			this.look();
		}, LOOK_MS);
		this.timer.unref?.();
	}

	stop(): void {
		clearInterval(this.timer);
		this.timer = undefined;
	}

	look(now = Date.now()): void {
		const after = this.ports.after();
		for (const browser of this.ports.browsers.values())
			for (const tab of [...browser.tabs()]) {
				if (this.ports.onScreen(tab) || !browser.mayRest(tab)) {
					this.used.set(tab, now);
					continue;
				}
				const used = this.used.get(tab);
				if (used === undefined) this.used.set(tab, now);
				else if (after > 0 && now - used >= after) browser.rest(tab);
			}
	}
}
