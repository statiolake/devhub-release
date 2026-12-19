/**
 * Back and Forward without the prefix — the mouse's side buttons and the
 * trackpad — and which of the two histories each one means.
 *
 * DevHub has two Back buttons' worth of history and they must not be
 * confused. The app's (`model/navigationHistory.ts`) is the places the window
 * has shown: a Workspace, an Agent, a split. A page has its own: the
 * Editor's over cursor positions and files, a browser tab's over its
 * addresses. So everything here is decided **per region** of the window's
 * document (and per web contents for what is not the document).
 *
 * # No key of its own
 *
 * From the keyboard, Back and Forward are `Cmd+Q ,` / `Cmd+Q .` and
 * nothing else (`navigate_back` / `navigate_forward` in `model/commands.ts`,
 * `docs/keybindings.md` "Only the prefix"). A key of DevHub's that is not
 * the page's own is always after the prefix, so `Cmd+[` / `Cmd+]` and
 * `Alt+Left` / `Alt+Right` are left to whatever has the keyboard: a
 * terminal's program, the Editor, a browser pane (whose own Back they are,
 * `browser_back` in the `browser` and `pageHost` places). The pointer's gestures are not keys and
 * take nothing from a page, so they stay.
 */

import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import {
	regionOf,
	type DocumentRegion,
	type KeySurface,
} from "./keySurface.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";

/**
 * Whether input on this surface is somebody doing something *in the place on
 * screen*, which is what enters it into the app's history
 * (`AppModel.noteInteraction`): the Agents, the conversations, a terminal, and
 * any page that is not DevHub's own (a browser tab's). Not the Sidebar — a
 * click there is choosing where to go, not being somewhere — nor the title
 * bar (the Back and Forward live there), the modals, the page host's chrome,
 * the Editor, the Settings window, or a Web Inspector.
 */
export function isDestinationSurface(surface: KeySurface): boolean {
	const region = regionOf(surface);
	if (region !== undefined) return DESTINATION_REGIONS.includes(region);
	const url = "url" in surface ? surface.url : "";
	if (url.startsWith(`${SHELL_ORIGIN}/`)) return false;
	return (
		url !== "" &&
		!url.startsWith("devtools:") &&
		!url.startsWith("chrome:") &&
		url !== "about:blank"
	);
}

const DESTINATION_REGIONS: readonly DocumentRegion[] = [
	"agents",
	"conversations",
	"terminal",
];

/** The regions whose only history is the window's. */
const WINDOW_HISTORY_REGIONS: readonly DocumentRegion[] = [
	"shell",
	"sidebar",
	"agents",
	"conversations",
	"terminal",
];

/**
 * Whose history Back and Forward walk from a surface: the one place that
 * says so, for every way they are asked without the prefix (a browser
 * pane's own Back key over its chrome, the trackpad's swipe, the mouse's
 * side buttons, a toolbar's button).
 *
 * - `page`: a browser tab's page, and its pane's own chrome (the address,
 *   the strip, the toolbar). The tab's own web history
 *   (`BrowserHost.history`), and nothing else: a tab with nowhere to go
 *   back to stays, it does not fall through to the window's.
 * - `window`: the regions whose only history is the app's
 *   (`WINDOW_HISTORY_REGIONS`).
 * - neither: the Editor (its own keys), a modal, the Settings window.
 *
 * `Cmd+Q ,` / `.` are the window's from anywhere: the prefix is how the
 * window is reached from a page or an Editor.
 */
export type HistoryOwner = "page" | "window";

export function historyOwner(surface: KeySurface): HistoryOwner | undefined {
	const region = regionOf(surface);
	if (region === "pageHost") return "page";
	if (region !== undefined)
		return WINDOW_HISTORY_REGIONS.includes(region) ? "window" : undefined;
	// Not the document: a page of somebody else's is a browser tab's.
	return isDestinationSurface(surface) ? "page" : undefined;
}

/** Whether this surface is one of DevHub's own that walk app history. */
export function isAppHistorySurface(surface: KeySurface): boolean {
	const region = regionOf(surface);
	return region !== undefined && WINDOW_HISTORY_REGIONS.includes(region);
}

/**
 * What a macOS `swipe` on the window means, or nothing.
 *
 * Only a horizontal swipe is a navigation. Swiping left goes Back, as it does
 * in Safari; this is the system's three-finger "swipe between pages", which
 * only arrives at all when the person set the trackpad to it.
 */
export function swipeDirection(
	direction: string,
): NavigationDirection | undefined {
	if (direction === "left") return "back";
	if (direction === "right") return "forward";
	return undefined;
}
