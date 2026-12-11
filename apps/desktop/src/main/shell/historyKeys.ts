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
 * what is not the document), the same shape of answer as `terminalZoom.ts`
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
 * They are claimed **only in the regions below** (`APP_HISTORY_REGIONS`) and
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
 * Like the zoom keys, the bracket is matched by the *character*, as a chord's
 * second stroke is (`model/chordKeys.ts`): `[` and `]` move between the US and
 * JIS layouts, and what the person means is the bracket printed on the key.
 */

import type { KeyStroke } from "./chords.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import {
	regionOf,
	type DocumentRegion,
	type KeySurface,
} from "./keySurface.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";

/**
 * The regions where the app's history is the only one there is: every region
 * of the window's document but the modals (a question that is up holds the
 * keyboard) and the Editor and the right area's chrome, whose keys are their
 * own.
 */
const APP_HISTORY_REGIONS: readonly DocumentRegion[] = [
	"shell",
	"sidebar",
	"agents",
	"conversations",
	"terminal",
];

/**
 * Whether input on this surface is somebody doing something *in the place on
 * screen*, which is what enters it into the app's history
 * (`AppModel.noteInteraction`): the Agents, the conversations, a terminal, and
 * any page that is not DevHub's own (a browser tab's). Not the Sidebar — a
 * click there is choosing where to go, not being somewhere — nor the title
 * bar (the Back and Forward live there), the modals, the right area's chrome,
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

/** Whether this surface is one of DevHub's own that walk app history. */
export function isAppHistorySurface(surface: KeySurface): boolean {
	const region = regionOf(surface);
	return region !== undefined && APP_HISTORY_REGIONS.includes(region);
}

/**
 * What this keystroke means to the app's history, or nothing.
 *
 * Nothing on every other surface — a workbench above all — and for every
 * other key. Modifiers are matched exactly: `Cmd+Shift+[` is a different
 * chord, and an unclaimed chord must travel on untouched.
 */
export function historyDirectionFor(
	surface: KeySurface,
	stroke: KeyStroke,
	platform: NodeJS.Platform = process.platform,
): NavigationDirection | undefined {
	if (!isAppHistorySurface(surface)) return undefined;
	if (platform !== "darwin") {
		const alt = altArrowDirection(stroke);
		if (alt !== undefined) {
			const region = regionOf(surface);
			return region !== undefined && ALT_ARROW_REGIONS.includes(region)
				? alt
				: undefined;
		}
	}
	if (!stroke.command || stroke.option || stroke.control || stroke.shift) {
		return undefined;
	}
	if (stroke.key === "[") return "back";
	if (stroke.key === "]") return "forward";
	return undefined;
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
 * Where main answers `Alt+Left`/`Alt+Right` off macOS: the regions with no
 * terminal in them. In a terminal they are the shell's word motion
 * (`ESC [1;3D`), which a TUI or readline is owed, so a terminal is left out
 * — the document says a terminal holding its focus is the `terminal` region,
 * whichever region draws it.
 */
const ALT_ARROW_REGIONS: readonly DocumentRegion[] = [
	"shell",
	"sidebar",
	"agents",
	"conversations",
];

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
