/**
 * What a tab's page of a Workspace's browser may be, and how what it opens
 * opens (`docs/browser.md`, "A tab is a view" and "Where a new tab goes").
 */
import { clamp } from "../../model/clamp.js";
import { PAGE_CONFINES } from "../pageConfines.js";

/**
 * `preload`: the path of DevHub's tab preload (`preload/tabPage.ts`), built.
 * Throttled in the background as the platform does it; `agentHold.ts` lifts
 * that while an Agent works on the page. A popup's window is given the same
 * (`popupWindowOptions`).
 */
export function guestPreferences(preload: string): Electron.WebPreferences {
	return {
		preload,
		...PAGE_CONFINES,
		spellcheck: false,
		// Electron focuses a web contents on every navigation unless told not to, and
		// an Agent drives a tab while the person types in a terminal.
		focusOnNavigation: false,
	};
}

/** In front of the strip, or behind the tab in front. */
export type TabDisposition = "foreground" | "background";

export type PopupDisposition = "window" | TabDisposition;

/**
 * Chrome's rule, by what Chromium says of the open: `new-window` is a popup
 * with features, `background-tab` a link the person asked to open behind.
 */
export function popupDisposition(
	details: Pick<Electron.HandlerDetails, "disposition">,
): PopupDisposition {
	if (details.disposition === "new-window") return "window";
	if (details.disposition === "background-tab") return "background";
	return "foreground";
}

/**
 * The window a popup with features opens in: small, over DevHub's, in the
 * opener's session (Electron keeps it for a popup), with a tab's `preferences`.
 * One an Agent's act opened is not shown here, since a window shown is a window
 * focused, which ends what the person was typing: its opener shows it without
 * the focus (`showInactive`) once made.
 */
export function popupWindowOptions(
	parent: Electron.BaseWindow | undefined,
	features: string,
	byAgent: boolean,
	preferences: Electron.WebPreferences,
): Electron.BrowserWindowConstructorOptions {
	const size = (name: string, fallback: number): number => {
		const match = new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*(\\d+)`, "u").exec(
			features,
		);
		const value = match === null ? fallback : Number(match[1]);
		return clamp(value, 200, 1600);
	};
	return {
		width: size("width", 600),
		height: size("height", 700),
		...(parent === undefined ? {} : { parent }),
		show: !byAgent,
		autoHideMenuBar: true,
		webPreferences: preferences,
	};
}
