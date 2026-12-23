/**
 * A page's zoom in DevHub's browser: DevHub's own, per Workspace and site,
 * never Chromium's (`docs/browser.md`, "Zoom").
 *
 * Chromium keeps a page's zoom per host in its profile's zoom map, and the
 * full session is one profile shared by every Workspace, so a zoom made
 * there in one Workspace's tab zoomed the same site in every other
 * Workspace's (measured on this Electron: `setZoomFactor` and the
 * `zoomFactor` web preference both write that map). So DevHub never writes
 * it: every tab's page is in Chromium's isolated zoom mode
 * (`setZoomMode("isolated")`, `tabViews.ts`), where `setZoomFactor` is that
 * page's alone (measured: a factor set in one tab left the same site in
 * another at 100 %), and a tab is drawn at its Workspace's factor for the
 * site. It is set as the tab is made, as each navigation starts (a factor
 * set before the first navigation was measured lost), and when the person
 * zooms (`workspaceBrowser.ts`, `applyZoom`). A tab's first page is on
 * screen only once it has committed, so its first frame is at that factor
 * (`PagesLaid.relay`). A popup's
 * own window has no document of DevHub's around it and is drawn at 100 %.
 *
 * Pure: the host is the only user.
 */

import { isWebAddress } from "../../model/outsideLinks.js";

/** Chrome's ladder: a step in or out is the next one; 1 is the site's own size. */
export const BROWSER_ZOOM_STEPS: readonly number[] = [
	0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4,
	5,
];

export type BrowserZoomStep = "in" | "out" | "reset";

/** The factor one step from `current`: in or out along the ladder (clamped at its ends), or 1. */
export function nextBrowserZoom(
	current: number,
	step: BrowserZoomStep,
): number {
	if (step === "reset") return 1;
	if (step === "in") {
		return (
			BROWSER_ZOOM_STEPS.find((one) => one > current + 1e-6) ??
			BROWSER_ZOOM_STEPS.at(-1)!
		);
	}
	return (
		[...BROWSER_ZOOM_STEPS].reverse().find((one) => one < current - 1e-6) ??
		BROWSER_ZOOM_STEPS[0]!
	);
}

/**
 * The site a zoom is kept for: the host of an `http(s)` page, without its
 * port (as Chrome keys it). Any other page — `about:blank`, `data:` — has
 * none, and is drawn at 100 %.
 */
export function zoomSite(url: string): string | undefined {
	try {
		const parsed = new URL(url);
		if (!isWebAddress(parsed)) return undefined;
		return parsed.hostname.length === 0 ? undefined : parsed.hostname;
	} catch {
		return undefined;
	}
}

/** Each Workspace's zoomed sites, as kept in `browser.json`: factors on the ladder, never 1. */
export type KeptZoom = Record<string, Record<string, number>>;

/** A `KeptZoom` read back from the file: anything not a site's factor on the ladder is dropped. */
export function readKeptZoom(value: unknown): KeptZoom {
	const kept: KeptZoom = {};
	if (typeof value !== "object" || value === null) return kept;
	for (const [workspaceId, sites] of Object.entries(value)) {
		if (typeof sites !== "object" || sites === null) continue;
		const one: Record<string, number> = {};
		for (const [site, factor] of Object.entries(sites as object)) {
			if (
				typeof factor === "number" &&
				factor !== 1 &&
				BROWSER_ZOOM_STEPS.includes(factor)
			)
				one[site] = factor;
		}
		if (Object.keys(one).length > 0) kept[workspaceId] = one;
	}
	return kept;
}
