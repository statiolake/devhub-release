/**
 * The notices the window's pages draw where they stand, said as DevHub's
 * notices too (`docs/page-notices.md`).
 */

import { family, push, send } from "./calls.js";
import type { Notice, NoticeButton } from "../model/notice.js";
import {
	flag,
	listOf,
	named,
	noticeButton,
	oneOf,
	noticeWith,
	optional,
	type Take,
	takes,
} from "./takes.js";

/**
 * A page's notice as its document tells it (`tellPageNotices`):
 * its words and its buttons; what they do stays in the document.
 */
export interface PageNoticeSaidWire extends Notice<NoticeButton> {
	/** The page's key (`StatusPage`): `page:<workspace>:<kind>:<page>`, `settings`, ... */
	readonly page: string;
	/** The trouble, unique within the page. */
	readonly key: string;
	/** The page's own buttons, in reading order. */
	readonly actions: readonly NoticeButton[];
	/** The person may put it away (`PageNotice.close`). */
	readonly closable: boolean;
	/**
	 * Declared again as it was when its part was withdrawn (unmounted, or
	 * not shown): the same notice returning, seen already.
	 */
	readonly again?: true;
}

const pageNotice: Take<PageNoticeSaidWire> = noticeWith({
	page: named,
	key: named,
	actions: listOf(noticeButton),
	closable: flag,
	again: optional(oneOf(true)),
});

/** What was pressed on a page notice: button `press` of its own, or its close. */
export interface PageNoticePressWire {
	readonly page: string;
	readonly key: string;
	readonly press: number | "close";
}

export const PAGE_NOTICE_CALLS = family(
	"pageNotices",
	{
		/**
		 * The document's page notices, its whole set, whenever it moves
		 * (`shell/pageNotices/registry.ts`): said as DevHub's notices, each
		 * naming its page. A press comes back on `onPageNoticePress`.
		 */
		tellPageNotices: send<(notices: readonly PageNoticeSaidWire[]) => void>({
			heard: takes(["notices", listOf(pageNotice)]),
		}),
		/** A page notice's button, or its close, was pressed: the document runs it. */
		onPageNoticePress: push<PageNoticePressWire>(),
	},
	"window",
);
