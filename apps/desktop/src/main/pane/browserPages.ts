/**
 * A web tab, as a kind of page (`docs/browser.md`): it lives in its Workspace's
 * browser, which keeps it by its page's id. Closing a pane leaves the web tabs
 * open, and the last one takes what its pages asked of the person with it
 * (`BrowserHost.paneClosed`).
 */

import { newPage } from "../../model/workspacePages.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { PageKindPort } from "./ports.js";

export type BrowserPagesHost = Pick<
	BrowserHost,
	"tabPages" | "newTab" | "tabUrl" | "closedPage"
>;

export function browserPages(host: BrowserPagesHost): PageKindPort<"browser"> {
	return {
		kind: "browser",
		pages: (workspaceId) => Promise.resolve(host.tabPages(workspaceId)),
		making: {
			kind: "made-first",
			make: async (workspaceId, { start }) => {
				const page = newPage({ kind: "browser" });
				await host.newTab(workspaceId, page.id, start.url);
				return page;
			},
		},
		variants: () => Promise.resolve([{ start: { kind: "browser" } }]),
		// A new tab at the same address.
		same(workspaceId, { page }) {
			const url = host.tabUrl(workspaceId, page.id);
			return {
				kind: "new",
				start: { kind: "browser", ...(url === undefined ? {} : { url }) },
			};
		},
		closed: (workspaceId, { page }) => host.closedPage(workspaceId, page.id),
	};
}
