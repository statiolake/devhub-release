/**
 * The browser pages the window's document lays, and what it and main say of
 * them to each other: where each is, which has the keys, what is under the
 * pointer.
 */

import type { BrowserTabId } from "../model/browserTabId.js";
import type { WorkspaceId } from "../model/ids.js";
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
	browserTabId,
} from "./takes.js";

/** One browser tab, by its Workspace and its id there. */
export interface BrowserTabRef {
	readonly workspaceId: WorkspaceId;
	readonly tab: BrowserTabId;
}

/**
 * Where the document lays each browser page it shows (`browserPlaces`): one
 * message for every page on screen, said again whenever any of it moved
 * (`shell/pageHost/browserPlaces.ts`). A page not in it is not on screen.
 * A page's view is a native view of main's (`main/browser/tabViews.ts`),
 * over everything the document draws; so while something of the
 * document's floats (a picker, a popover, a menu, a site's question: its
 * float layer shows anything, `shell/window/floats.ts`), every page is
 * covered (`show`): its view hidden at once, and the document draws a
 * still of it in its place, or a plain surface until the still comes.
 */
export interface BrowserPlacesWire {
	readonly pages: readonly BrowserPlaceWire[];
}

export interface BrowserPlaceWire extends BrowserTabRef {
	/** Its slot, in the document's CSS pixels, whole. */
	readonly rect: LayoutRect;
	/**
	 * How far its corners are rounded, in the document's CSS pixels: as its
	 * pane's card is, whose corners the page's are. The document cannot
	 * clip a native view, so main rounds it (`main/browser/tabViews.ts`).
	 */
	readonly radius: number;
	/**
	 * `live`: nothing of the document's is over it, and its view is there.
	 * `covered`: something is; its view is hidden, whether or not its
	 * still has come (`main/browser/tabViews.ts`, rule f).
	 */
	readonly show: "live" | "covered";
}

/** A covered browser page's still (`BrowserPlaceWire.show`). */
export interface BrowserStillWire extends BrowserTabRef {
	/** The place it was taken for (`BrowserPlaceWire.rect`): drawn only there. */
	readonly rect: LayoutRect;
	/** The picture, as a `data:` URL, at the device's pixels. */
	readonly url: string;
}

/** The link under the pointer in a browser page: where it leads, `""` when none. */
export interface BrowserTargetUrlWire extends BrowserTabRef {
	readonly url: string;
}

const tabFields = { workspaceId: workspace, tab: browserTabId };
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
		/** Where every browser page on screen is laid. */
		browserPlaces: send<(places: BrowserPlacesWire) => void>({
			heard: takes(["places", places]),
		}),
		/** A page's still, for its place while something is drawn over it. */
		onBrowserStill: push<BrowserStillWire>(),
		/** Put the keys in a browser page (a placement on its pane). */
		focusBrowserPage: send<(page: BrowserTabRef) => void>({
			heard: takes(["page", browserTab]),
		}),
		/**
		 * The document put its focus on one of its own elements while a browser
		 * page held the keys, and main gives the document the keys back; or
		 * while a frame it draws held them, and it has them.
		 */
		documentTookKeys: send<() => void>({ heard: nothing }),
		/** The browser page that holds the keys now, or none. */
		onBrowserPageFocus: push<BrowserTabRef | undefined>(),
		/** The link under the pointer in a browser page. */
		onBrowserTargetUrl: push<BrowserTargetUrlWire>(),
		/**
		 * The pointer rests on a link to the web (`statusBar/linkRest.ts`): main
		 * opens a connection to its origin in the profile a click opens it in —
		 * `inTab`'s, for a link in that browser tab's page — and loads nothing.
		 */
		linkRested: send<(url: string, inTab?: BrowserTabRef) => void>({
			heard: takes(["url", text], ["inTab", optional(browserTab)]),
		}),
	},
	"window",
);
