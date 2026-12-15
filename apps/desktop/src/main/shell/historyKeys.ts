/**
 * Back and Forward from the keyboard, the mouse's side buttons and the
 * trackpad — and which of the two histories each one means.
 *
 * DevHub has two Back buttons' worth of history and they must not be
 * confused. The app's (`model/navigationHistory.ts`) is the places the window
 * has shown: a Workspace, an Agent, a split. The Editor has its own, over
 * cursor positions and files. **In the Editor, the Editor's keys win**: that
 * is where the person was typing, and a key that threw them out to another
 * Agent instead would lose their place in the file. So everything here is
 * decided **per region** of the window's document (and per web contents for
 * what is not the document), the same shape of answer as the terminal zoom keys'
 * and `editingCommands.ts`, and for the same reason: only the layer in front
 * of every surface (`keyboard.ts`) knows which surface the key landed on.
 *
 * # The keys: `Cmd+[` and `Cmd+]`, and `Alt+Left`/`Alt+Right` off the Mac
 *
 * Off macOS the platform's own Back and Forward are `Alt+Left` and
 * `Alt+Right` (every Linux browser and file manager), answered as well — see
 * `altArrowDirection` for where. `Cmd` there is the Super key, and
 * `Super+[`/`Super+]` keep working for whoever learned them on a Mac.
 *
 * The Mac's own Back and Forward — Finder, Safari, Xcode, Mail, the App Store
 * all spell them this way — and free on every page DevHub draws: chords are
 * behind the `Cmd+Q` prefix, nothing in the menu has an accelerator
 * (`menu.ts`), and a text box on macOS gives these keys no meaning.
 *
 * They are DevHub's default bindings of `navigate_back` / `navigate_forward`
 * (`model/commands.ts`, the one key-binding table, `docs/keybindings.md`),
 * claimed **only in `APP_HISTORY_REGIONS`** and
 * left alone everywhere else. In the Editor `Cmd+[`/`Cmd+]` are Monaco's
 * Outdent and Indent Line, which no one should lose to an app-level binding.
 * That is the editor-first rule for the keyboard: DevHub takes no key in an
 * editor at all, so the editor's bindings are the editor's.
 *
 * `Ctrl+-` was the other candidate, and it was turned down because the
 * Agents region holds terminals, where `Ctrl+-` is a control character
 * (readline's undo) that a TUI Agent is entitled to receive. The modals'
 * region is left out on purpose: a question that is up holds the
 * keyboard, and leaving the place it was asked about from under it would be
 * answering it by walking away.
 *
 * Like every key of the table, the bracket is matched by the *character*
 * (`model/vimKeys.ts` `readKey`): `[` and `]` move between the US and JIS
 * layouts, and what the person means is the bracket printed on the key.
 */

import { APP_HISTORY_REGIONS } from "../../model/commands.js";
import type { KeyStroke } from "./chords.js";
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

/**
 * Whose history Back and Forward walk from a surface: the one place that
 * says so, for every way they are asked without the prefix (the key, the
 * trackpad's swipe, the mouse's side buttons, a toolbar's button).
 *
 * - `page`: a browser tab's page, and its pane's own chrome (the address,
 *   the strip, the toolbar). The tab's own web history
 *   (`BrowserHost.history`), and nothing else: a tab with nowhere to go
 *   back to stays, it does not fall through to the window's.
 * - `window`: the regions whose only history is the app's
 *   (`APP_HISTORY_REGIONS`).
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
		return APP_HISTORY_REGIONS.includes(region) ? "window" : undefined;
	// Not the document: a page of somebody else's is a browser tab's.
	return isDestinationSurface(surface) ? "page" : undefined;
}

/** Whether this surface is one of DevHub's own that walk app history. */
export function isAppHistorySurface(surface: KeySurface): boolean {
	const region = regionOf(surface);
	return region !== undefined && APP_HISTORY_REGIONS.includes(region);
}

/**
 * `Alt+Left` / `Alt+Right`, exactly: Back and Forward as every browser and
 * file manager on Linux (and Windows) spells them.
 */
export function altArrowDirection(
	stroke: KeyStroke,
): NavigationDirection | undefined {
	if (!stroke.option || stroke.command || stroke.control || stroke.shift)
		return undefined;
	if (stroke.code === "ArrowLeft") return "back";
	if (stroke.code === "ArrowRight") return "forward";
	return undefined;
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
