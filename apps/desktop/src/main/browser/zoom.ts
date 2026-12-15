/**
 * A page's zoom in DevHub's browser: DevHub's own, per Workspace and site,
 * never Chromium's (`docs/browser.md`, "Zoom").
 *
 * Chromium keeps a page's zoom per host in its profile's zoom map, and the
 * full session is one profile shared by every Workspace, so a zoom made
 * there in one Workspace's tab zoomed the same site in every other
 * Workspace's (measured on this Electron: `setZoomFactor` and the
 * `zoomFactor` web preference both write that map). So DevHub never writes
 * it: the map stays at 100 % for every host, and a tab is drawn at its
 * Workspace's factor for the site by the window's document: the CSS `zoom`
 * of the tab's `<webview>` (`shell/pageHost/webviewLayer.ts`), which Chromium
 * hands the guest as its device scale, so the page is laid out and drawn at
 * it from its first frame. It is said as the tab is made for a page, as
 * each navigation starts, and when the person zooms (`workspaceBrowser.ts`).
 * The renderer's own zoom (`webFrame.setZoomFactor`, from a preload) was
 * measured to leave a new guest's first document at 100 % until something
 * else changed its size, and it needed a preload in every page. A popup's
 * own window has no document of DevHub's around it and is drawn at 100 %.
 *
 * Pure: the host is the only user.
 */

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
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
			return undefined;
		return parsed.hostname.length === 0 ? undefined : parsed.hostname;
	} catch {
		return undefined;
	}
}

/**
 * Which key over a page zooms, as a browser's do: Cmd (Ctrl off the Mac)
 * with `=`/`+` or Shift and `-` in, `-` out, `0` back to 100 %. Matched by
 * the physical key, as the Agent panes' zoom keys are
 * (`main/shell/terminalZoom.ts`): Shift and `-` is `=` on a JIS keyboard,
 * so it zooms in on both.
 */
export function browserZoomKey(
	input: {
		readonly type: string;
		readonly code: string;
		readonly meta: boolean;
		readonly control: boolean;
		readonly alt: boolean;
		readonly shift: boolean;
	},
	mac: boolean,
): BrowserZoomStep | undefined {
	if (input.type !== "keyDown" || input.alt) return undefined;
	const command = mac
		? input.meta && !input.control
		: input.control && !input.meta;
	if (!command) return undefined;
	if (input.code === "Equal" || input.code === "NumpadAdd") return "in";
	if (input.code === "Minus") return input.shift ? "in" : "out";
	if (input.code === "NumpadSubtract") return "out";
	if (input.code === "Digit0" || input.code === "Numpad0") return "reset";
	return undefined;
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
