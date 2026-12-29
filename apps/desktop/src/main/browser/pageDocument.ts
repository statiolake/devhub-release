/**
 * The document an act on a page is for, held while the act waits: a read of a
 * secret, or the person's answer, takes as long as it takes, and a page may go
 * anywhere meanwhile. A node's number then names some element of the next
 * page.
 */

import { webAddress } from "../../model/outsideLinks.js";
import type { BrowserTab } from "./types.js";

export interface PageDocument {
	/** The page's origin; undefined: no web page (a local file). */
	readonly origin: string | undefined;
	/** `DocumentGuard.document`. */
	readonly document: number;
}

/** The document a tab shows now. Its documents are counted already (`DocumentGuard.watched`). */
export const documentNow = (tab: BrowserTab): PageDocument => ({
	origin: webAddress(tab.contents.getURL())?.origin,
	document: tab.mux.guard.document(),
});

/** Why a tab does not show `of` any more, before 「ため」; undefined: it does. */
export function documentWent(
	tab: BrowserTab,
	of: PageDocument,
): string | undefined {
	if (tab.contents.isDestroyed()) return "タブが閉じた";
	const now = documentNow(tab);
	return now.origin === of.origin && now.document === of.document
		? undefined
		: `ページが変わった (${of.origin ?? "ローカルのページ"} から ${now.origin ?? "別のページ"} へ)`;
}
