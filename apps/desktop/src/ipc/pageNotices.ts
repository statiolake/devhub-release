/**
 * The notices the window's pages draw where they stand, said as DevHub's
 * notices too (`docs/page-notices.md`).
 */

import type { WorkspaceId } from "../model/ids.js";
import { type PlacedPage, PAGE_KINDS } from "../model/pageKinds.js";
import type { PageId } from "../model/pageId.js";
import { family, push, send } from "./calls.js";
import type { Notice, NoticeButton } from "../model/notice.js";
import {
	either,
	flag,
	kinds,
	listOf,
	named,
	noticeButton,
	oneOf,
	noticeWith,
	optional,
	type Take,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";

/** The page a notice is about: one of a Workspace's panes', or an extension's card on its status bar. */
export type PageAbout =
	| ({
			readonly kind: "page";
			/** The pane its region is of, for a page drawn by its pane (a browser's). */
			readonly pane?: PageId;
	  } & PlacedPage)
	| {
			readonly kind: "status";
			readonly workspaceId: WorkspaceId;
			readonly repository: string;
	  };

const pageAbout = kinds("kind", {
	page: {
		workspaceId: workspace,
		of: oneOf(...PAGE_KINDS),
		page: either("a page's id", text, whole),
		pane: optional(text),
	},
	status: { workspaceId: workspace, repository: text },
}) as Take<PageAbout>;

/**
 * A page's notice as its document tells it (`tellPageNotices`):
 * its words and its buttons; what they do stays in the document.
 */
export interface PageNoticeSaidWire extends Notice<NoticeButton> {
	/** The page's key (`StatusPage`): one for one page, and never read apart. */
	readonly page: string;
	/** Which page that is; absent: no page of a pane's, nor a card's. */
	readonly about?: PageAbout;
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
	about: optional(pageAbout),
	key: named,
	actions: listOf(noticeButton),
	closable: flag,
	again: optional(oneOf(true)),
});

/** What was pressed on a page notice: button `press` of its own, or its close. */
export interface PageNoticePressWire
	extends Pick<PageNoticeSaidWire, "page" | "key"> {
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
