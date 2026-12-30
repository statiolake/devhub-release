/**
 * The browser pages the window's document lays, and what it and main say of
 * them to each other: where each is, which has the keys, what is under the
 * pointer.
 */

import type { PageId, WorkspaceId } from "../model/ids.js";
import type { LayoutRect } from "../model/geometry.js";
import { family, nothing, push, send } from "./calls.js";
import {
	finite,
	listOf,
	oneOf,
	optional,
	record,
	recordOf,
	type Take,
	takes,
	text,
	workspace,
	page,
} from "./takes.js";

export interface BrowserTabRef {
	readonly workspaceId: WorkspaceId;
	readonly pageId: PageId;
}

/** One message for every page on screen, so a page not in it is not on screen. */
export interface BrowserPlacesWire {
	readonly pages: readonly BrowserPlaceWire[];
}

export interface BrowserPlaceWire extends BrowserTabRef {
	/** Its slot, in the document's CSS pixels, whole. */
	readonly rect: LayoutRect;
	/** In the document's CSS pixels (`main/browser/tabViews.ts`, rule g). */
	readonly radius: number;
	/**
	 * `covered`: something of the document's is over it, and its view is hidden
	 * (`main/browser/tabViews.ts`, rule f).
	 */
	readonly show: "live" | "covered";
}

export interface BrowserStillWire extends BrowserTabRef {
	/** The place it was taken for (`BrowserPlaceWire.rect`): drawn only there. */
	readonly rect: LayoutRect;
	/** A `data:` URL, at the device's pixels. */
	readonly url: string;
}

/** The link under the pointer in a browser page; `""` when none. */
export interface BrowserTargetUrlWire extends BrowserTabRef {
	readonly url: string;
}

const tabFields = { workspaceId: workspace, pageId: page };
export const browserTab: Take<BrowserTabRef> = record(tabFields);

const places: Take<BrowserPlacesWire> = record({
	pages: listOf(
		recordOf<BrowserPlaceWire>({
			...tabFields,
			rect: recordOf<LayoutRect>({
				x: finite,
				y: finite,
				width: finite,
				height: finite,
			}),
			radius: finite,
			show: oneOf("live", "covered"),
		}),
	),
});

export const BROWSER_CALLS = family(
	"browser",
	{
		browserPlaces: send<(places: BrowserPlacesWire) => void>({
			heard: takes(["places", places]),
		}),
		onBrowserStill: push<BrowserStillWire>(),
		focusBrowserPage: send<(page: BrowserTabRef) => void>({
			heard: takes(["page", browserTab]),
		}),
		/**
		 * The document put its focus on one of its own elements while a browser page
		 * held the keys, or a frame it draws did (`docs/browser.md`, "Where it lives:
		 * a browser view in a pane").
		 */
		documentTookKeys: send<() => void>({ heard: nothing }),
		/** The browser page that holds the keys now, or none. */
		onBrowserPageFocus: push<BrowserTabRef | undefined>(),
		onBrowserTargetUrl: push<BrowserTargetUrlWire>(),
		/**
		 * The pointer rests on a link to the web (`statusBar/linkRest.ts`). `inTab`:
		 * the link is in that browser tab's page.
		 */
		linkRested: send<(url: string, inTab?: BrowserTabRef) => void>({
			heard: takes(["url", text], ["inTab", optional(browserTab)]),
		}),
	},
	"window",
);
