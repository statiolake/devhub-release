/**
 * A picture opened large over a page: while one is, Back and Forward close it
 * rather than walk the history under it. Main keeps which pages have one.
 */

import { call, family, push } from "./calls.js";
import { flag, takes } from "./takes.js";

export const LIGHTBOX_CALLS = family(
	"lightbox",
	{
		/** One is open on this page, or none is (`reportLightboxes`). */
		lightboxOpen: call<(open: boolean) => void>({
			heard: takes(["open", flag]),
		}),
		/** Close the top one: a Back or a Forward came. */
		onCloseLightbox: push<undefined>(),
	},
	"page",
);
