/**
 * The person's comments, drawn as pins over the page by its overlay
 * (`docs/browser.md`, "Comments on a page").
 *
 * What is drawn is derived, never kept: worked out afresh on every change of
 * what it is made of — the comments, the tab on screen and the page it shows,
 * and the last measurement of that tab at that page. So a comment deleted, the
 * last one included, takes its pin with it at once; another page or another tab
 * shows none until it is measured.
 */

import type { DrawnPin } from "../../model/pinMark.js";
import { onPage, type BrowserComment } from "./comments.js";
import { samePage } from "./tabReuse.js";
import type { BrowserTab } from "./types.js";

export class CommentPins {
	private tab: BrowserTab | undefined;
	private onScreen = false;
	private comments: readonly BrowserComment[] = [];
	/** By comment id, when `tab` showed `url`. */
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

	/** Also called as its page changes. */
	place(tab: BrowserTab | undefined, onScreen: boolean): void {
		this.tab = tab;
		this.onScreen = onScreen;
		this.sync();
	}

	/** Numbered by their place. */
	list(comments: readonly BrowserComment[]): void {
		this.comments = comments;
		this.sync();
	}

	measure(
		tab: BrowserTab,
		url: string,
		rects: ReadonlyMap<string, DrawnPin["rect"]>,
	): void {
		this.measured = { tab, url, rects };
		this.sync();
	}

	/** For tests. */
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
			!samePage(measured.url, url)
		)
			return [];
		return this.comments.flatMap((one, index) => {
			const rect = onPage(one, url) ? measured.rects.get(one.id) : undefined;
			return rect === undefined ? [] : [{ n: index + 1, rect }];
		});
	}
}
