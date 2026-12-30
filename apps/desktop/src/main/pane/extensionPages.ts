/**
 * An extension's page, as a kind of page: one per extension, drawn by the
 * Editor's page renderer (`PageHostPages.tsx`). What was drawn ends with its
 * last pane (`page.onDidClose`); what must last is the part's, which runs on.
 */

import type { ExtensionPageNamed } from "../../model/commandLineEntries.js";
import { newPage } from "../../model/workspacePages.js";
import type { PageKindPort } from "./ports.js";

export interface ExtensionPagesHost {
	/** Of the enabled ones. */
	pages(): readonly ExtensionPageNamed[];
}

export function extensionPages(
	host: ExtensionPagesHost,
): PageKindPort<"extension"> {
	return {
		kind: "extension",
		pages: (_workspaceId, known) =>
			Promise.resolve(
				host.pages().map(({ repository, title }) => ({
					page:
						known.find((one) => one.content.extension === repository) ??
						newPage({ kind: "extension", extension: repository }),
					label: title,
				})),
			),
		closed: (_workspaceId, { page }) => page.content,
	};
}
