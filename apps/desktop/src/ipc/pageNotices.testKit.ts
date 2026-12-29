/** A whole one of what `ipc/pageNotices.ts` declares, for the tests that make them. */

import type { PageNoticeSaidWire } from "./pageNotices.js";

/** A whole `PageNoticeSaidWire`: a test names what its case is about. */
export const aPageNoticeSaidWire = (
	over: Partial<PageNoticeSaidWire> = {},
): PageNoticeSaidWire => ({
	page: "page:w:agent:a",
	key: "trouble",
	actions: [],
	closable: false,
	summary: "何かあります",
	...over,
});
