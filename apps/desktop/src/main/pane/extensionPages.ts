/**
 * An extension's page, as a kind of page (`ports.ts`, `PageKindPort`):
 * its page is the extension, by its repository — one page per
 * extension, drawn by the Editor's page renderer (`PageHostPages.tsx`). It is
 * not owned by its pane: it is in its Workspace with one live pane, the
 * rest dimmed, and can be opened again by `show_page:` (`TreeLayout.show`)
 * once its last pane is closed. What was drawn ends with that pane
 * (`page.onDidClose`); what must last is the part's, which runs on, so no
 * close is refused, and its end is nothing to do.
 */

import type { ExtensionPageNamed } from "../../model/commandLineEntries.js";
import type { PageKindPort } from "./ports.js";

/** What the page kind needs of the app. */
export interface ExtensionPagesHost {
	/** The pages of the enabled extensions. */
	pages(): readonly ExtensionPageNamed[];
}

export function extensionPages(host: ExtensionPagesHost): PageKindPort<"page"> {
	return {
		of: "page",
		pages: () =>
			Promise.resolve(
				host
					.pages()
					.map(({ repository, title }) => ({ id: repository, label: title })),
			),
		closed: (_workspaceId, page) => ({ of: "page", page: page.id }),
		refusal: () => undefined,
		end: () => Promise.resolve(),
	};
}
