/**
 * Where a key or a press landed, as the keyboard's layer reads it
 * (`keyboard.ts`): a region of the window's document, or another page (the
 * Settings window, a browser tab's page, a Web Inspector) by its URL. The
 * document is one web contents drawing every region, so its URL says nothing
 * about where the person is in it.
 */

import { isDevhubPage } from "../../model/origins.js";
import type { FocusedRegionWire } from "../../ipc/window.js";
import type { KeyRegion } from "../../model/keybindings.js";
import { PAGE_KIND } from "../../model/page.js";

/**
 * A place of the key table, or `page`: an extension's page, which is none of
 * them.
 */
export type DocumentRegion = Exclude<KeyRegion, "browser" | "preview"> | "page";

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

/** Of the region with the document's focus, or under the pointer. */
export function documentRegionOf(region: FocusedRegionWire): DocumentRegion {
	if (region.kind !== "page") return REGION_OF[region.kind];
	if (region.terminal) return "terminal";
	return PAGE_KIND[region.pageKind].keyPlace ?? "page";
}

export type KeySurface =
	| {
			readonly kind: "document";
			readonly region: DocumentRegion;
			/**
			 * An Editor whose current window the find bar searches: its Markdown
			 * preview (`KeyboardPlace.findHere`).
			 */
			readonly preview?: true;
	  }
	| {
			readonly kind: "page";
			readonly url: string;
			/** A browser tab's page (`BrowserHost.isTabPage`), not another page. */
			readonly browserTab?: true;
			/**
			 * It is recording the keys pressed (the Settings window's キーを変更): all
			 * of them are its own, those of DevHub's chords first of all.
			 */
			readonly recordsKeys?: true;
	  };

export function isDevhubSurface(surface: KeySurface): boolean {
	return surface.kind === "document" || isDevhubPage(surface.url);
}

export function regionOf(surface: KeySurface): DocumentRegion | undefined {
	return surface.kind === "document" ? surface.region : undefined;
}

/**
 * The place of the binding table a key on the surface is looked up in, beside
 * `global`; none for an extension's page and any other page (the Settings
 * window, a Web Inspector).
 */
export function keyPlaceOf(surface: KeySurface): KeyRegion | undefined {
	if (surface.kind === "document")
		return surface.region === "page"
			? undefined
			: surface.region === "editor" && surface.preview === true
				? "preview"
				: surface.region;
	return surface.browserTab === true ? "browser" : undefined;
}
