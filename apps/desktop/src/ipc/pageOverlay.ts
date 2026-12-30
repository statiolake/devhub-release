/**
 * What a browser page's overlay (`page-overlay.html`) and main say to each
 * other: what to draw, and what the person did on it.
 */

import type { DrawnPin } from "../model/pinMark.js";
import { call, family, push, type Bridge } from "./calls.js";
import { kinds, type Taken, takes, whole } from "./takes.js";
import type { LayoutRect, Point } from "../model/geometry.js";

export interface CursorState {
	readonly shown: boolean;
	readonly cursor?: Point;
	readonly box?: LayoutRect & { readonly label: string };
	/** Counts up: each press is one ripple. */
	readonly presses: number;
	readonly typing: boolean;
	/** Counts up: each read is one frame round the page. */
	readonly looks: number;
}

/**
 * What one box of a browser page's overlay draws (`pageOverlay/`, laid by
 * `main/browser/tabViews.ts`, rule e): `over.kind` "guard" is the one box
 * over a page an Agent operates, "mark" one pin's over a page none does, at
 * `at` in the page's place. What each draws is `PageOverlayApp.tsx`'s to say.
 *
 * `glide` numbers the glide under way (0: none). The Agent's act there
 * waits for the overlay to say the cursor is drawn where it went
 * (`PageOverlayAct` "arrived"), not for a clock of main's own.
 */
export interface PageOverlayWire {
	readonly over:
		| {
				readonly kind: "guard";
				/** By name. */
				readonly actor: string;
		  }
		| {
				readonly kind: "mark";
				/** Where the box is in the page's place, in the overlay's pixels. */
				readonly at: Point;
		  };
	readonly cursor?: {
		readonly state: CursorState;
		readonly glideMs: number;
		readonly glide: number;
	};
	readonly pins: readonly DrawnPin[];
}

/**
 * Which page it is over is main's to know (the overlay that sent it), never
 * the overlay's to say.
 */
const overlayAct = kinds("kind", {
	/** It is drawn and hears what to draw: main says it now. */
	listening: {},
	/** The Agent's cursor is drawn at the end of glide `glide`. */
	arrived: { glide: whole },
	"person-moved": {},
	"take-over": {},
});
export type PageOverlayAct = Taken<typeof overlayAct>;

/** An overlay that is over no page is refused. */
export const PAGE_OVERLAY_CALLS = family(
	"pageOverlay",
	{
		onOverlay: push<PageOverlayWire>(),
		act: call<(act: PageOverlayAct) => void>({
			heard: takes(["act", overlayAct]),
		}),
	},
	"page",
);

/** `window.devhubPageOverlay`, as the preload builds it. */
export type PageOverlayApi = Bridge<typeof PAGE_OVERLAY_CALLS>;
