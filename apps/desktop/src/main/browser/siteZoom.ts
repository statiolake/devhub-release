/**
 * How large each site's pages are drawn (`docs/browser.md`, "Zoom"): the full
 * session's factors are kept (`browserFile.ts`), a secret container's are this
 * run's only and go with it.
 */

import type { WorkspaceId } from "../../model/ids.js";
import { keeps, type BrowserContainer } from "../../model/browserContainer.js";
import type { BrowserFile } from "./browserFile.js";
import type { BrowserTab } from "./types.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import { nextBrowserZoom, zoomSite } from "./zoom.js";
import type { ZoomStep } from "../../model/terminalZoom.js";

export class SiteZoom {
	/**
	 * By container, not by its number: a number that comes back is another
	 * container.
	 */
	private readonly unkept = new WeakMap<
		BrowserContainer,
		Map<string, number>
	>();

	constructor(private readonly file: Pick<BrowserFile, "zoom" | "keepZoom">) {}

	factor(
		workspaceId: WorkspaceId,
		container: BrowserContainer,
		url: string,
	): number {
		const site = zoomSite(url);
		if (site === undefined) return 1;
		return (
			(keeps(container)
				? this.file.zoom(workspaceId, site)
				: this.unkept.get(container)?.get(site)) ?? 1
		);
	}

	/** A page with no site (`about:blank`) stays at 100 %. */
	step(browser: WorkspaceBrowserImpl, tab: BrowserTab, step: ZoomStep): void {
		if (tab.contents.isDestroyed()) return;
		const { workspaceId } = browser;
		const url = tab.contents.getURL();
		const site = zoomSite(url);
		if (site === undefined) return;
		const { container } = tab;
		const factor = nextBrowserZoom(
			this.factor(workspaceId, container, url),
			step,
		);
		if (keeps(container)) this.file.keepZoom(workspaceId, site, factor);
		else {
			const sites = this.unkept.get(container) ?? new Map<string, number>();
			sites.set(site, factor);
			this.unkept.set(container, sites);
		}
		for (const one of browser.tabs()) {
			if (one.container !== container || one.contents.isDestroyed()) continue;
			if (zoomSite(one.contents.getURL()) === site)
				browser.setZoom(one, factor);
		}
	}
}
