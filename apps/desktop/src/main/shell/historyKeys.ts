/**
 * Whose history Back and Forward mean without the prefix: the mouse's side
 * buttons and the trackpad. They have no key of their own
 * (`docs/window-and-pages.md`).
 */

import { isDevhubPage } from "../../model/origins.js";
import { isBlankTab } from "../../model/browserAddress.js";
import {
	regionOf,
	type DocumentRegion,
	type KeySurface,
} from "./keySurface.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";

/**
 * Whether input on this surface enters the place on screen into the app's
 * history (`docs/window-and-pages.md`, "Back and Forward").
 */
export function isDestinationSurface(surface: KeySurface): boolean {
	const region = regionOf(surface);
	if (region !== undefined) return DESTINATION_REGIONS.includes(region);
	const url = surface.kind === "page" ? surface.url : "";
	if (isDevhubPage(url)) return false;
	return (
		!isBlankTab(url) &&
		!url.startsWith("devtools:") &&
		!url.startsWith("chrome:")
	);
}

const DESTINATION_REGIONS: readonly DocumentRegion[] = [
	"agents",
	"terminal",
	"page",
];

/**
 * Whose history Back and Forward walk over a region of the window's document
 * (`docs/browser.md`, "Back and Forward: whose history"); neither for a modal,
 * which is answered and not left.
 */
export type HistoryOwner = "page" | "window";

export function historyOwner(region: DocumentRegion): HistoryOwner | undefined {
	if (region === "pageHost") return "page";
	return region === "modal" ? undefined : "window";
}

/**
 * What a macOS `swipe` on the window means: only a horizontal one is a
 * navigation, and left goes Back, as it does in Safari.
 */
export function swipeDirection(
	direction: string,
): NavigationDirection | undefined {
	if (direction === "left") return "back";
	if (direction === "right") return "forward";
	return undefined;
}
