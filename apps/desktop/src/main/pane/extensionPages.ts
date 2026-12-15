/**
 * An extension's page, as a kind of page (`ports.ts`, `PageKindPort`):
 * its page is the extension, by its repository — one page per
 * extension, drawn by the Editor's page renderer (`PageHostPages.tsx`). It is
 * not owned by its pane: it lives in its Workspace with one live pane,
 * the rest dimmed, and closing its last pane leaves it alive, opened
 * again by `show_page:` (`TreeLayout.show`). Nothing about it can be lost
 * by a close, so no close is refused, and its end is nothing to do.
 */

import type { PageKindPort } from "./ports.js";

/** What the page kind needs of the app. */
export interface ExtensionPagesHost {
	/** The pages of the enabled extensions: each repository and its page's title. */
	pages(): readonly { readonly id: string; readonly label: string }[];
}

export function extensionPages(host: ExtensionPagesHost): PageKindPort {
	return {
		of: "page",
		pages: () => Promise.resolve(host.pages()),
		refusal: () => undefined,
		end: () => Promise.resolve(),
	};
}
