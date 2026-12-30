import type { PageNoticeSaidWire } from "./pageNotices.js";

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
