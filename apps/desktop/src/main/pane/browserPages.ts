/**
 * A browser view, as a kind of page (`ports.ts`, `PageKindPort`): a
 * pane holding the Workspace's web tabs in a strip of its own, showing one
 * of them. Its page is the web tab it shows, by its id, drawn by the
 * browser's pane (`shell/pageHost/BrowserPage.tsx`) over the tab's webview
 * (`webviewLayer.ts`). A web tab is not owned by a view: it lives in its
 * Workspace's browser, a view switches to another (`pane switch`), and two
 * views of one tab on screen draw it at one, the other dimmed. Closing a
 * view leaves its web tabs open (the picker shows them again); closing a
 * web tab (the strip's ×, `Cmd+W` in its page, an Agent) leaves the view
 * showing another, and the view goes with the last. A web tab to show goes
 * into the view of the tab on screen; a new view is a blank web tab, its
 * keys in its address.
 */

import type { PageKindPort } from "./ports.js";

/** What the browser kind needs of the app (`BrowserHost`). */
export interface BrowserPagesHost {
	/** The Workspace's tabs: each id and what its pane is called. */
	tabPages(
		workspaceId: string,
	): readonly { readonly id: string; readonly label: string }[];
	/** A new tab at `url` (absent: blank): its id. */
	newTab(workspaceId: string, url?: string): Promise<number>;
	/** Where a tab is now; undefined: it has no address yet. */
	tabUrl(workspaceId: string, tab: string): string | undefined;
}

export function browserPages(host: BrowserPagesHost): PageKindPort {
	return {
		of: "browser",
		// A browser view: a pane with the Workspace's web tabs inside it.
		views: true,
		pages: (workspaceId) => Promise.resolve(host.tabPages(workspaceId)),
		make: async (workspaceId, request) =>
			String(await host.newTab(workspaceId, request.browser?.url)),
		// A new tab at the same address.
		same(workspaceId, page) {
			const url = host.tabUrl(workspaceId, page.id);
			return {
				kind: "new",
				of: "browser",
				...(url === undefined ? {} : { browser: { url } }),
			};
		},
		refusal: () => undefined,
		end: () => Promise.resolve(),
	};
}
