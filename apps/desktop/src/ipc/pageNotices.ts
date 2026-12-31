/**
 * The notices the window's pages draw where they stand, said as DevHub's
 * notices too (`docs/page-notices.md`).
 */

import type { PageId, PaneId, WorkspaceId } from "../model/ids.js";
import { family, push, send } from "./calls.js";
import type { Notice, NoticeButton } from "../model/notice.js";
import {
	flag,
	kindsOf,
	oneOf,
	type Take,
	page,
	pane,
	listOf,
	named,
	noticeButton,
	noticeWith,
	optional,
	takes,
	text,
	workspace,
} from "./takes.js";

/** The page a notice is about: one of a Workspace's panes', or an extension's card on its status bar. */
export type PageAbout =
	| {
			readonly kind: "page";
			readonly workspaceId: WorkspaceId;
			readonly pageId: PageId;
			/** The pane its region is of, for a page drawn by its pane (a browser's). */
			readonly paneId?: PaneId;
	  }
	| {
			readonly kind: "status";
			readonly workspaceId: WorkspaceId;
			readonly repository: string;
	  };

const pageAbout = kindsOf<PageAbout, "kind">("kind", {
	page: {
		workspaceId: workspace,
		pageId: page,
		paneId: optional(pane),
	},
	status: { workspaceId: workspace, repository: text },
});

/** What its buttons do stays in the document. */
export interface PageNoticeSaidWire extends Notice<NoticeButton> {
	/** The page's key (`StatusPage`). */
	readonly page: string;
	/** Which page that is; absent: no page of a pane's, nor a card's. */
	readonly about?: PageAbout;
	/** Unique within the page. */
	readonly key: string;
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

export interface PageNoticePressWire
	extends Pick<PageNoticeSaidWire, "page" | "key"> {
	readonly press:
		| { readonly kind: "close" }
		/** One of its `actions`. */
		| { readonly kind: "action"; readonly index: number };
}

export const PAGE_NOTICE_CALLS = family(
	"pageNotices",
	{
		/**
		 * The document's whole set, whenever it moves
		 * (`shell/pageNotices/registry.ts`).
		 */
		tellPageNotices: send<(notices: readonly PageNoticeSaidWire[]) => void>({
			heard: takes(["notices", listOf(pageNotice)]),
		}),
		onPageNoticePress: push<PageNoticePressWire>(),
	},
	"window",
);
