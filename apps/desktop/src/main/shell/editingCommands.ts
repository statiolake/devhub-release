/**
 * The Mac's editing keys, answered for DevHub's own chrome.
 *
 * On a Mac, Cmd+A, Cmd+C, Cmd+V, Cmd+X and Cmd+Z are not something a web page
 * implements. They arrive as menu accelerators on the Edit menu, and the system
 * turns them into editing commands aimed at whatever holds the keyboard.
 * DevHub's menu registers none (`menu.ts` says why), and an ordinary text box
 * has nothing of its own that answers Cmd+A. So a surface that cannot answer
 * one of the Mac's chords has it answered for it by the layer in front of every
 * surface (`keyboard.ts`), as Cmd+Left in a terminal is
 * (`shell/terminal/control/controlKeys.ts`).
 *
 * Per surface, for the menu bar is one bar for the whole application, and focus
 * is per web contents: an accelerator installed while Settings is in front is
 * installed for the Editor too.
 */

import { chordKey } from "../../model/keyPress.js";
import type { KeyInput } from "../../model/vimKeys.js";
import { isDevhubSurface, regionOf, type KeySurface } from "./keySurface.js";

/** Both the `MenuItem` role and the `WebContents` method that performs it. */
export type EditingRole =
	| "undo"
	| "redo"
	| "cut"
	| "copy"
	| "paste"
	| "pasteAndMatchStyle"
	| "delete"
	| "selectAll";

export interface EditingCommand {
	readonly role: EditingRole;
	/**
	 * Held with Command; absent when the command is reachable only by clicking the
	 * menu item.
	 */
	readonly key?: string;
	readonly shift?: boolean;
}

/** The groups are what the Edit menu's separators divide. */
export const EDITING_COMMAND_GROUPS: readonly (readonly EditingCommand[])[] = [
	[
		{ role: "undo", key: "z" },
		{ role: "redo", key: "z", shift: true },
	],
	[
		{ role: "cut", key: "x" },
		{ role: "copy", key: "c" },
		{ role: "paste", key: "v" },
		{ role: "pasteAndMatchStyle" },
		{ role: "delete" },
		{ role: "selectAll", key: "a" },
	],
];

/**
 * Modifiers are matched exactly, as they are for chords: an unclaimed chord
 * must reach the surface rather than be swallowed.
 */
export function editingCommandFor(
	surface: KeySurface,
	pressed: KeyInput,
): EditingCommand | undefined {
	if (!isDevhubSurface(surface)) return undefined;
	if (!pressed.metaKey || pressed.altKey || pressed.ctrlKey) return undefined;
	// Case-folded, and with Shift compared separately: Cmd+Z and Cmd+Shift+Z are
	// two commands.
	const letter = chordKey(pressed).toLowerCase();
	const command = EDITING_COMMAND_GROUPS.flat().find(
		(one) =>
			one.key !== undefined &&
			one.key.toLowerCase() === letter &&
			(one.shift ?? false) === pressed.shiftKey,
	);
	// The Editor is a whole editor with its own keys (`docs/editor.md`
	// "Keys: what reaches Monaco"): Cmd+C, Cmd+X, Cmd+A and Cmd+Z are its
	// Vim's. Paste stays a command: the Editor takes the DOM `paste` event.
	if (command && regionOf(surface) === "editor" && command.role !== "paste") {
		return undefined;
	}
	return command;
}
