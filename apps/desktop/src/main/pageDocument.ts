/** When the document of a page is over: what main holds for it goes then. */

import type { WebContents } from "electron";

/**
 * `gone` each time the page's document ends: the page is closed, its renderer
 * crashes, or another document takes its place (a reload is one; a move
 * within the document is not). More than once for a crash: its reload follows.
 */
export function onDocumentGone(
	page: Pick<WebContents, "on" | "once">,
	gone: () => void,
): void {
	page.on("did-navigate", gone);
	page.on("render-process-gone", gone);
	page.once("destroyed", gone);
}

/**
 * For what main holds page by page: called with a page each time something is
 * held for it, `goneOf(page)` is heard from the first time on
 * (`onDocumentGone`), once however often that is.
 */
export function documentsHeld(
	goneOf: (page: WebContents) => () => void,
): (page: WebContents) => void {
	const heard = new WeakSet<WebContents>();
	return (page) => {
		if (heard.has(page)) return;
		heard.add(page);
		onDocumentGone(page, goneOf(page));
	};
}
