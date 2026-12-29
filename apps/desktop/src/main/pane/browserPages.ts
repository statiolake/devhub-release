/**
 * A browser view, as a kind of page (`ports.ts`, `PageKindPort`): a
 * pane holding the Workspace's web tabs in a strip of its own, showing one
 * of them. Its page is the web tab it shows, by its id, drawn by the
 * browser's pane (`shell/pageHost/BrowserPage.tsx`) round the tab's view
 * (`browser/tabViews.ts`). A web tab is not owned by a view: it lives in its
 * Workspace's browser, a view switches to another (`pane switch`), and two
 * views of one tab on screen draw it at one, the other dimmed. Closing a
 * view leaves its web tabs open (the picker shows them again), and the
 * last one takes what its pages asked of the person with it
 * (`BrowserHost.paneClosed`); closing a
 * web tab (the strip's ×, `Cmd+W` in its page, an Agent) leaves the view
 * showing another, and the view goes with the last. A web tab to show goes
 * into the view of the tab on screen; a new view is a blank web tab, its
 * keys in its address.
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { ClosedWebPage } from "../../model/recentlyClosed.js";
import type { PageKindPort, PageEntry } from "./ports.js";

/** A browser tab, as a pane offers it. */
export type BrowserTabPage = Pick<PageEntry, "id" | "label" | "detail">;

/** What the browser kind needs of the app (`BrowserHost`). */
export interface BrowserPagesHost {
	/** The Workspace's tabs: each id, what its pane is called, and its address where that is not it. */
	tabPages(workspaceId: WorkspaceId): readonly BrowserTabPage[];
	/** A new tab at `url` (absent: blank): its id. */
	newTab(workspaceId: WorkspaceId, url?: string): Promise<BrowserTabId>;
	/** Where a tab is now; undefined: it has no address yet. */
	tabUrl(workspaceId: WorkspaceId, tab: string): string | undefined;
	/** What opening a tab again needs; undefined for one that may not be written down, a secret one's. */
	closedPage(workspaceId: WorkspaceId, tab: string): ClosedWebPage | undefined;
}

export function browserPages(host: BrowserPagesHost): PageKindPort {
	return {
		of: "browser",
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
		closed: (workspaceId, page) => host.closedPage(workspaceId, page.id),
		refusal: () => undefined,
		end: () => Promise.resolve(),
	};
}
