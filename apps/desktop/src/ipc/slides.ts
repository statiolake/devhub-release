/**
 * Saving a Marp deck of a GUI Agent's answer (`main/shell/slideExport.ts`):
 * main asks where, with a save dialog on the desktop, and writes it.
 */

import { call, family } from "./calls.js";
import {
	bytes,
	finite,
	listOf,
	record,
	such,
	type Taken,
	takes,
	text,
} from "./takes.js";

/** The longest side of a page, in CSS pixels, that a deck may have. */
const MAX_PAGE_SIDE = 10_000;
const side = such(
	finite,
	(given) => given >= 1 && given <= MAX_PAGE_SIDE,
	`a slide's size (1 to ${String(MAX_PAGE_SIDE)} pixels)`,
);

/** What a deck is saved as where it, or a file system, leaves it no name. */
export const UNNAMED_DECK = "slides";

const slidesPdf = record({
	/** A whole HTML document: the slides, one a page, and their CSS. */
	html: text,
	/** A slide's size in CSS pixels, which is the page's. */
	width: side,
	height: side,
	/** The file name the dialog suggests, without `.pdf`. */
	name: text,
});
/** A deck to print to PDF (`saveSlidesPdf`). */
export type SlidesPdf = Taken<typeof slidesPdf>;

const slideImages = record({
	images: listOf(bytes),
	/** The file name the dialog suggests, without `.png`. */
	name: text,
});
/** Slides rasterised by the page (`saveSlideImages`). */
export type SlideImages = Taken<typeof slideImages>;

export const SLIDE_CALLS = family("slides", {
	/**
	 * As a PDF: main prints `html` — the deck's own markup, one slide a page —
	 * from a hidden window that runs no script and loads nothing. Resolves to
	 * the path written, or `undefined` when the dialog was cancelled.
	 */
	saveSlidesPdf: call<(request: SlidesPdf) => string | undefined>({
		heard: takes(["slides", slidesPdf]),
		phone: "acts",
	}),
	/**
	 * As PNGs the page has rasterised: one file for one slide, `<name>-01.png`,
	 * `<name>-02.png`… beside the name chosen for several. Resolves to the
	 * paths written, or `[]` when the dialog was cancelled.
	 */
	saveSlideImages: call<(request: SlideImages) => readonly string[]>({
		heard: takes(["slides", slideImages]),
		phone: "acts",
	}),
});
