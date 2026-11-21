/**
 * Which of the pages that draw popups a page is (`LayoutState.popups`).
 *
 * A page says a popup is open on it (`CHANNELS.popupOpen`) and main lifts
 * that page's view. Which view is decided by who sent it, never by what the
 * page claims, so a page cannot lift another page's view.
 */

import type { PopupPage } from "./windowLayout.js";

/** Something that sent a message: a page's web contents. */
export interface Sender {
	readonly id: number;
}

/**
 * The page `sender` is, among `pages` (each page's web contents, or none
 * while its view has none). Anything else saying it has a popup open is a
 * page this window never gave a way to say it — a broken preload — and is
 * thrown rather than lifted.
 */
export function popupPageOf<T extends Sender>(
	sender: T,
	pages: Readonly<Record<PopupPage, T | undefined>>,
): PopupPage {
	for (const page of POPUP_PAGES) {
		if (pages[page] === sender) return page;
	}
	throw new Error(
		`a popup was said to be open on a page that draws none (web contents ${String(sender.id)})`,
	);
}

/** Every page that draws popups, in the order the window stacks them. */
export const POPUP_PAGES: readonly PopupPage[] = ["agents", "conversations"];
