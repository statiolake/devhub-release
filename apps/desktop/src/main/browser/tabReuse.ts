/**
 * A link clicked in DevHub opens in its Workspace's browser, or brings
 * forward the tab there that already shows it (`docs/browser.md`, "Links in
 * DevHub open here"). The one rule, said once: which addresses are the same
 * page, and which tab is the one to bring forward.
 *
 * The same page: the same address once what does not change the page is
 * set aside — the scheme's and host's case and a default port (the URL
 * parser's own), a trailing slash on a path that is not the root, and the
 * fragment. The query is kept as it is: `?tab=files` is another page.
 *
 * The fragment: a link to `#section` of a page already open brings the tab
 * forward and goes there (an in-page navigation, never a reload); a link
 * with no fragment brings the tab forward where it is, leaving the place
 * the person scrolled or followed to.
 *
 * A local file DevHub opened in the browser (`file:`, "A local HTML file")
 * is a page by the same rule: opening it again brings its tab forward.
 */

import { stripSlashes } from "../../model/pathNames.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import { isWebAddress } from "../../model/outsideLinks.js";
import {
	type BrowserContainer,
	sameContainer,
} from "../../model/browserContainer.js";
import type { BrowserTab } from "./types.js";

/** A tab as the rule sees it: its container and the page it is for. */
export interface ReusableTab extends Pick<BrowserTab, "id" | "container"> {
	/** The page it shows or is loading; "" for none yet. */
	readonly url: string;
}

/** What a link does in its browser. */
export type LinkTabAction =
	| { readonly kind: "open" }
	| {
			readonly kind: "activate";
			readonly id: BrowserTabId;
			/** Where the tab goes as it comes forward: the link's fragment. */
			readonly navigate?: string;
	  };

/**
 * `url` with what does not change the page set aside, or `undefined` when
 * it is no web address or local file (nothing matches it).
 */
export function samePageKey(url: string): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	if (!isWebAddress(parsed) && parsed.protocol !== "file:") return undefined;
	parsed.hash = "";
	parsed.pathname = stripSlashes(parsed.pathname);
	return parsed.href;
}

/** Whether two addresses are the same page (`samePageKey`); what is no page is never one. */
export function samePage(one: string, other: string): boolean {
	const key = samePageKey(one);
	return key !== undefined && key === samePageKey(other);
}

function fragmentOf(url: string): string {
	try {
		return new URL(url).hash;
	} catch {
		return "";
	}
}

/**
 * What a link to `url`, opening in `container`, does among `tabs` (in the
 * strip's order, `activeId` in front): bring forward a tab of the same
 * container showing the same page — the one in front if it is one, else the
 * first in the strip — or open a new tab. A secret container's tab never
 * answers for the full session, nor the other way.
 */
export function linkTabAction(
	tabs: readonly ReusableTab[],
	activeId: BrowserTabId | undefined,
	url: string,
	container: BrowserContainer,
): LinkTabAction {
	const matches = tabs.filter(
		(tab) => sameContainer(tab.container, container) && samePage(tab.url, url),
	);
	const tab = matches.find((one) => one.id === activeId) ?? matches[0];
	if (tab === undefined) return { kind: "open" };
	const fragment = fragmentOf(url);
	return fragment !== "" && fragment !== fragmentOf(tab.url)
		? { kind: "activate", id: tab.id, navigate: url }
		: { kind: "activate", id: tab.id };
}
