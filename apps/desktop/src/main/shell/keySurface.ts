/**
 * Where a key or a press landed, as the keyboard's layer reads it
 * (`keyboard.ts`): a region of the window's document, or another page — the
 * Settings window, a browser tab's page, a Web Inspector — by its URL.
 *
 * The window's document is one web contents drawing every region, so its URL
 * says nothing about where the person is in it: the document says which
 * region holds its focus as it moves (`WINDOW_CALLS.contentFocused`,
 * `ShellWindow.focusedRegion`), and that region is the surface.
 */

import type { FocusedRegionWire } from "../../ipc/window.js";
import type { Region } from "../../model/keybindings.js";
import { KEY_PLACE } from "../../model/pageKinds.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";

/**
 * Where in the window's document the keyboard is: the place of the table it
 * is (`REGIONS`), or `page`, an extension's page, which is none of them
 * (`KEY_PLACE`).
 */
export type DocumentRegion = Exclude<Region, "browser" | "preview"> | "page";

/** Where the keys are in each region of the document that is no page. */
const REGION_OF: Readonly<
	Record<Exclude<FocusedRegionWire["kind"], "page">, DocumentRegion>
> = {
	shell: "shell",
	sidebar: "sidebar",
	agents: "agents",
	// Its own UI (the strip, a placeholder): the document's ground.
	tree: "shell",
	editor: "editor",
	picker: "modal",
};

/** Where a region the document names is: the one with its focus, or under the pointer. */
export function documentRegionOf(region: FocusedRegionWire): DocumentRegion {
	if (region.kind !== "page") return REGION_OF[region.kind];
	if (region.terminal) return "terminal";
	return KEY_PLACE[region.of] ?? "page";
}

export type KeySurface =
	| {
			readonly region: DocumentRegion;
			/**
			 * An Editor whose current window the find bar searches: its Markdown
			 * preview (`KeyboardPlace.findHere`).
			 */
			readonly preview?: true;
	  }
	| {
			readonly url: string;
			/** A browser tab's page (`BrowserHost.isTabPage`), not another page. */
			readonly browserTab?: true;
			/**
			 * It is recording the keys pressed (the Settings window's キーを変更):
			 * all of them are its own, those of DevHub's chords first of all.
			 */
			readonly recordsKeys?: true;
	  };

/** Whether the surface is DevHub's own HTML: the document, or a window of DevHub's own. */
export function isDevhubSurface(surface: KeySurface): boolean {
	return "region" in surface || surface.url.startsWith(SHELL_ORIGIN);
}

/** The document region a surface is, if it is one of the document's. */
export function regionOf(surface: KeySurface): DocumentRegion | undefined {
	return "region" in surface ? surface.region : undefined;
}

/**
 * The place of the binding table a key on the surface is looked up in,
 * beside `global`: its region of the document, `preview` for an Editor on
 * its Markdown preview, `browser` for a browser
 * tab's page, none for an extension's page and any other page (the Settings
 * window, a Web Inspector).
 */
export function keyPlaceOf(surface: KeySurface): Region | undefined {
	if ("region" in surface)
		return surface.region === "page"
			? undefined
			: surface.region === "editor" && surface.preview === true
				? "preview"
				: surface.region;
	return surface.browserTab === true ? "browser" : undefined;
}
