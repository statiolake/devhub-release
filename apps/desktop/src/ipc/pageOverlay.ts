/**
 * What a browser page's overlay (`page-overlay.html`) and main say to each
 * other: what to draw, and what the person did on it.
 */

import { call, family, push, type Bridge } from "./calls.js";
import { kinds, type Taken, takes, whole } from "./takes.js";
import type { LayoutRect } from "../model/geometry.js";

/** The Agent's cursor over a page, as it is now (`main/browser/agentCursor.ts`). */
export interface CursorState {
	readonly shown: boolean;
	readonly cursor?: { readonly x: number; readonly y: number };
	readonly box?: LayoutRect & { readonly label: string };
	/** Counts up: each press is one ripple. */
	readonly presses: number;
	readonly typing: boolean;
	/** Counts up: each read is one frame round the page. */
	readonly looks: number;
}

/** One comment's pin as drawn: its number in the list, and where its element is. */
export interface DrawnPin {
	readonly n: number;
	readonly rect: LayoutRect;
}

/**
 * What one box of a browser page's overlay draws (`pageOverlay/`, laid by
 * `main/browser/tabViews.ts`, rule e). Over a page an Agent operates the
 * overlay is one box, the page's whole place (`over.kind` "guard"): the
 * guard, which takes the person's pointer and names who operates the page,
 * and, on the tab in front of its browser, the Agent's cursor gliding to
 * where it is for `glideMs`, and the person's comment pins
 * (`main/browser/agentCursor.ts`, `commentPins.ts`). Over a page no Agent
 * operates it is one box per pin's mark (`over.kind` "mark", at `at` in
 * the page's place, `model/pinMark.ts`): that mark, and nothing that takes
 * a press beside it.
 *
 * `glide` numbers the glide under way (0: none). The Agent's act there
 * waits for the overlay to say the cursor is drawn where it went
 * (`PageOverlayAct` "arrived"), not for a clock of main's own.
 */
export interface PageOverlayWire {
	readonly over:
		| {
				readonly kind: "guard";
				/** The Agent operating the page, by name. */
				readonly actor: string;
		  }
		| {
				readonly kind: "mark";
				/** Where the box is in the page's place, in the overlay's pixels. */
				readonly at: { readonly x: number; readonly y: number };
		  };
	readonly cursor?: {
		readonly state: CursorState;
		readonly glideMs: number;
		readonly glide: number;
	};
	readonly pins: readonly DrawnPin[];
}

/**
 * What a page's overlay says to main. Which page it is over is main's to
 * know (the overlay that sent it), never the overlay's to say.
 */
const overlayAct = kinds("kind", {
	/** It is drawn and hears what to draw: main says it now. */
	listening: {},
	/** The Agent's cursor is drawn at the end of glide `glide`. */
	arrived: { glide: whole },
	/** The person moved the pointer over the page. */
	"person-moved": {},
	/** The person pressed 引き継ぐ. */
	"take-over": {},
});
export type PageOverlayAct = Taken<typeof overlayAct>;

/**
 * Main reads which page an overlay is over from the overlay that asks, and
 * answers one that is over none with a failure.
 */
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
