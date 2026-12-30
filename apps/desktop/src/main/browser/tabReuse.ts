/**
 * Which addresses are the same page, and which tab a link clicked in DevHub
 * brings forward (`docs/browser.md`, "A link brings forward the tab showing
 * it").
 */

import { stripSlashes } from "../../model/pathNames.js";
import type { PageId } from "../../model/ids.js";
import { isWebAddress } from "../../model/outsideLinks.js";
import {
	type BrowserContainer,
	sameContainer,
} from "../../model/browserContainer.js";
import type { BrowserTab } from "./types.js";

export interface ReusableTab extends Pick<BrowserTab, "id" | "container"> {
	/** The page it is for: "" for none yet. */
	readonly url: string;
}

export type LinkTabAction =
	| { readonly kind: "open" }
	| {
			readonly kind: "activate";
			readonly id: PageId;
			/** The link itself, for its fragment. */
			readonly navigate?: string;
	  };

/**
 * What two addresses of the same page share; undefined for what is no web
 * address or local file, which nothing matches.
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

/** What is no page is never the same as one. */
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
 * `tabs` in the strip's order. A secret container's tab never answers for the
 * full session, nor the other way.
 */
export function linkTabAction(
	tabs: readonly ReusableTab[],
	activeId: PageId | undefined,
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
