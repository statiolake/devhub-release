/**
 * Where a key or a press landed, as the keyboard's layer reads it
 * (`keyboard.ts`): a region of the window's document, or another page — the
 * Settings window, a browser tab's page, a Web Inspector — by its URL.
 *
 * The window's document is one web contents drawing every region, so its URL
 * says nothing about where the person is in it: the document says which
 * region holds its focus as it moves (`CHANNELS.contentFocused`,
 * `ShellWindow.focusedRegion`), and that region is the surface.
 */

import type { Region } from "../../model/keybindings.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";

/** A region of the window's document that can hold the keyboard. */
export type DocumentRegion =
	/** The title bar, or nothing in particular: the document's own ground. */
	| "shell"
	| "sidebar"
	| "agents"
	| "conversations"
	/** A terminal of DevHub's own: a Workspace's, the board's, a pane's. */
	| "terminal"
	/** A page host's own chrome: its strip, its browser's toolbar. */
	| "pageHost"
	/** A Workspace's Editor (`docs/editor.md`). */
	| "editor"
	/** A modal standing over everything. */
	| "modal";

export type KeySurface =
	| { readonly region: DocumentRegion }
	| {
			readonly url: string;
			/** A browser tab's page (`BrowserHost.isTabPage`), not another page. */
			readonly browserTab?: true;
	  };

/** Whether the surface is DevHub's own HTML: the document, or a window of DevHub's own. */
export function isDevhubPage(surface: KeySurface): boolean {
	return "region" in surface || surface.url.startsWith(SHELL_ORIGIN);
}

/** The document region a surface is, if it is one of the document's. */
export function regionOf(surface: KeySurface): DocumentRegion | undefined {
	return "region" in surface ? surface.region : undefined;
}

/**
 * The place of the binding table a key on the surface is looked up in,
 * beside `global`: its region of the document, `browser` for a browser
 * tab's page, none for any other page (the Settings window, a Web
 * Inspector).
 */
export function keyPlaceOf(surface: KeySurface): Region | undefined {
	if ("region" in surface) return surface.region;
	return surface.browserTab === true ? "browser" : undefined;
}
