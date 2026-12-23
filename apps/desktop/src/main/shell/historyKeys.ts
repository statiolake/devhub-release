/**
 * Back and Forward without the prefix — the mouse's side buttons and the
 * trackpad — and which of the two histories each one means.
 *
 * DevHub has two Back buttons' worth of history and they must not be
 * confused. The app's (`model/navigationHistory.ts`) is the places the window
 * has shown: a Workspace, an Agent, a split. A browser tab's is over its
 * addresses. So which one is meant is decided **per region** of the window's
 * document.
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

import { isBlankTab } from "../../model/browserAddress.js";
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
 * (`AppModel.noteInteraction`): the Agents (a group's chat and the board with
 * them), a terminal, an extension's page, and any page that is not DevHub's
 * own (a browser tab's). Not the Sidebar — a click there is choosing where to
 * go, not being somewhere — nor the title bar (the Back and Forward live
 * there), the modals, the page host's chrome, the Editor, the Settings
 * window, or a Web Inspector.
 */
export function isDestinationSurface(surface: KeySurface): boolean {
	const region = regionOf(surface);
	if (region !== undefined) return DESTINATION_REGIONS.includes(region);
	const url = "url" in surface ? surface.url : "";
	if (url.startsWith(`${SHELL_ORIGIN}/`)) return false;
	return (
		!isBlankTab(url) &&
		!url.startsWith("devtools:") &&
		!url.startsWith("chrome:")
	);
}

const DESTINATION_REGIONS: readonly DocumentRegion[] = [
	"agents",
	"terminal",
	"page",
];

/**
 * Whose history Back and Forward walk, asked without the prefix over or from
 * a region of the window's document (the mouse's side buttons, the trackpad's
 * swipe: `KeyboardPlace.history`):
 *
 * - `page`: a browser pane, its page and its own chrome (the address, the
 *   strip, the toolbar). The tab's own web history (`BrowserHost.history`),
 *   and nothing else: a tab with nowhere to go back to stays, it does not
 *   fall through to the window's.
 * - neither: a modal, which is answered and not left.
 * - `window`: everywhere else. An Editor has a history of its own for its
 *   keys (the jump list, `<C-o>`) and none for the pointer.
 *
 * `Cmd+Q ,` / `.` are the window's from anywhere: the prefix is how the
 * window is reached from a page.
 */
export type HistoryOwner = "page" | "window";

export function historyOwner(region: DocumentRegion): HistoryOwner | undefined {
	if (region === "pageHost") return "page";
	return region === "modal" ? undefined : "window";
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
