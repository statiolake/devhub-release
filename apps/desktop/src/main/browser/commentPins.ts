/**
 * The person's comments, drawn as pins over the page (`docs/browser.md`,
 * "Comments on a page"): a numbered mark at each commented element's corner
 * (and, over an operated page, a thin outline round it), where the element
 * is now.
 *
 * **Never in the page.** As the Agent's cursor is (`agentCursor.ts`), the
 * pins are drawn by the page's overlay, a view of DevHub's own over it
 * (`tabViews.ts`, rule e): over a page no Agent operates, only in a box at
 * each mark (`model/pinMark.ts`), so every press beside a mark reaches the
 * page; the page can neither see nor break them. They are worked out while
 * the page in front is live on screen (`place`). Where each element is comes
 * from DevHub's isolated world (`browserComments.ts`), in the page's CSS
 * pixels, scaled there by the zoom DevHub set.
 *
 * **Derived, never kept.** What is drawn is worked out afresh on every
 * change of what it is made of — the Workspace's comments as they are now,
 * the tab on screen and the page it shows, and the last measurement of
 * that tab at that page — and said (`output`) when it differs. Nothing
 * drawn has a life of its own: a comment deleted, the last one included,
 * takes its pin with it at once; another page or another tab shows none
 * until it is measured.
 */

import type { DrawnPin } from "../../ipc/contract.js";
import { onPage, type BrowserComment } from "./comments.js";
import { samePageKey } from "./tabReuse.js";
import type { BrowserTab } from "./types.js";

export class CommentPins {
	private tab: BrowserTab | undefined;
	private onScreen = false;
	private comments: readonly BrowserComment[] = [];
	/** Where each commented element was, by comment id, when `tab` showed `url`. */
	private measured:
		| {
				readonly tab: BrowserTab;
				readonly url: string;
				readonly rects: ReadonlyMap<string, DrawnPin["rect"]>;
		  }
		| undefined;
	private drawn: readonly DrawnPin[] = [];
	private said: string | undefined = "[]";

	/** `output`: what the document is to draw over the tab in front now. */
	constructor(
		private readonly output: (pins: readonly DrawnPin[]) => void = () =>
			undefined,
	) {}

	/** The tab in front, and whether its page is on screen (also called as its page changes). */
	place(tab: BrowserTab | undefined, onScreen: boolean): void {
		this.tab = tab;
		this.onScreen = onScreen;
		this.sync();
	}

	/** The Workspace's comments as they are now, numbered by their place. */
	list(comments: readonly BrowserComment[]): void {
		this.comments = comments;
		this.sync();
	}

	/** Where the commented elements of `tab`'s page at `url` are now, by comment id. */
	measure(
		tab: BrowserTab,
		url: string,
		rects: ReadonlyMap<string, DrawnPin["rect"]>,
	): void {
		this.measured = { tab, url, rects };
		this.sync();
	}

	/** The tab the pins are over, when it is on screen. */
	shownTab(): BrowserTab | undefined {
		return this.onScreen ? this.tab : undefined;
	}

	/** What is drawn now: for tests. */
	current(): readonly DrawnPin[] {
		return this.drawn;
	}

	/** The document started over with nothing drawn: said again. */
	redraw(): void {
		this.said = undefined;
		this.sync();
	}

	forget(tab: BrowserTab): void {
		if (this.measured?.tab === tab) this.measured = undefined;
		if (tab === this.tab) this.tab = undefined;
		this.sync();
	}

	dispose(): void {
		this.tab = undefined;
		this.measured = undefined;
		this.sync();
	}

	/** Work out what is drawn from what it is made of, and say it if it changed. */
	sync(): void {
		this.drawn = this.derive();
		const wire = JSON.stringify(this.drawn);
		if (wire === this.said) return;
		this.said = wire;
		this.output(this.drawn);
	}

	private derive(): readonly DrawnPin[] {
		const tab = this.tab;
		const measured = this.measured;
		if (tab === undefined || !this.onScreen || tab.contents.isDestroyed())
			return [];
		const url = tab.contents.getURL();
		if (
			measured === undefined ||
			measured.tab !== tab ||
			samePageKey(measured.url) !== samePageKey(url)
		)
			return [];
		return this.comments.flatMap((one, index) => {
			const rect = onPage(one, url) ? measured.rects.get(one.id) : undefined;
			return rect === undefined ? [] : [{ n: index + 1, rect }];
		});
	}
}
