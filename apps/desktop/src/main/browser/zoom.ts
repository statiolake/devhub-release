/**
 * A page's zoom in DevHub's browser: DevHub's own, per Workspace and site,
 * never Chromium's (`docs/browser.md`, "Zoom").
 */

import { isRecord } from "../../model/record.js";
import { webAddress } from "../../model/outsideLinks.js";
import type { ZoomStep } from "../../model/terminalZoom.js";

/** Chrome's. 1 is the site's own size. */
export const BROWSER_ZOOM_STEPS: readonly number[] = [
	0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4,
	5,
];

/** In or out along the ladder, no further than its ends, or to 1. */
export function nextBrowserZoom(current: number, step: ZoomStep): number {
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
 * A web page's host, without its port, as Chrome keys it. Any other page
 * (`about:blank`, `data:`) has none, and is drawn at 100 %.
 */
export function zoomSite(url: string): string | undefined {
	return webAddress(url)?.hostname;
}

/** By Workspace and site: factors on the ladder, never 1. */
export type KeptZoom = Record<string, Record<string, number>>;

/** What is no site's factor on the ladder is dropped. */
export function readKeptZoom(value: unknown): KeptZoom {
	const kept: KeptZoom = {};
	if (!isRecord(value)) return kept;
	for (const [workspaceId, sites] of Object.entries(value)) {
		if (!isRecord(sites)) continue;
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
