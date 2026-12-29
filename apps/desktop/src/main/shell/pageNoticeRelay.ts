/**
 * The pages' notices, said as DevHub's notices (`docs/page-notices.md`).
 *
 * The window's document tells its page notices whole whenever they move
 * (`PAGE_NOTICE_CALLS`); each is a keyed fact of main's notice
 * board (`noticeBoard.ts`) for as long as the document declares it: the
 * toast at the window's top right, then the notification history with its
 * buttons, until the page stops declaring it.
 *
 * - **Which page.** Its summary starts with the page's name, and while the
 *   page is not in view its first button is 「そのページを表示」, which brings
 *   the page in front.
 * - **The same key** is the same notice: its words and buttons are updated
 *   in place. A document that tells the same words again says nothing new.
 * - **A key no longer declared** is resolved; a document that goes takes
 *   all of its notices with it.
 * - **Close.** A notice the page lets the person close is closed by putting
 *   its toast away (×, Escape) or clearing the history: the page's own close
 *   runs, and it stops declaring it.
 * - **Returning.** A notice its part withdrew and declares again as it was
 *   (`again`: its page made again, an Agent of a pool shown again) was seen
 *   already: it is open again in the history, not on screen again. A
 *   standing condition (an Agent billed to its API key) is a toast once, not
 *   on every return to its page. A trouble that ends and comes again (the
 *   same save refused twice) is new, and a toast again.
 *
 * The buttons' closures stay in the document: a press is sent back to it
 * (`onPageNoticePress`), and runs what the page gave last.
 */

import type { HostedPage } from "../ptyHost/client.js";
import type {
	PageAbout,
	PageNoticePressWire,
	PageNoticeSaidWire,
} from "../../ipc/pageNotices.js";
import type { BoardAction, FactNotice } from "./noticeBoard.js";
import type { Notices } from "./notices.js";
import type { PageNoticesPorts } from "./pageNotices.js";

/** The button that brings a notice's page in front. */
export const SHOW_PAGE_LABEL = "そのページを表示";

/** The document that tells its page notices (the window's; one per reload). */
export interface PageNoticeDocument
	extends Pick<HostedPage, "id" | "isDestroyed"> {
	/** A press, back to the document (`PAGE_NOTICE_CALLS.onPageNoticePress`). */
	press(press: PageNoticePressWire): void;
}

export interface PageNoticeRelayPorts {
	/** One document's notices, whole (`noticeBoard.ts`, rule 11). */
	readonly standing: Notices["standing"];
	/** The page's name, as the person knows it; throws for a page there is none of. */
	readonly name: (notice: PageNoticeSaidWire) => string;
	/** Whether the page is on screen in the window now. */
	readonly inView: PageNoticesPorts["inView"];
	/** Bring the page in front, with the keys. */
	readonly reveal: (about: PageAbout | undefined) => Promise<void> | void;
}

function sourceOf(document: { readonly id: number }): string {
	return `page-notice:${String(document.id)}`;
}

export class PageNoticeRelay {
	/** Each document's notices, as it last told them. */
	readonly #told = new Map<
		number,
		{
			readonly document: PageNoticeDocument;
			readonly notices: readonly PageNoticeSaidWire[];
		}
	>();
	readonly #ports: PageNoticeRelayPorts;

	constructor(ports: PageNoticeRelayPorts) {
		this.#ports = ports;
	}

	/** `document`'s whole set now (`PAGE_NOTICE_CALLS`). */
	told(
		document: PageNoticeDocument,
		notices: readonly PageNoticeSaidWire[],
	): void {
		const ids = new Set(notices.map(({ page, key }) => `${page}\u0000${key}`));
		if (ids.size !== notices.length)
			throw new Error("two page notices of one page share a key");
		if (notices.length === 0) this.#told.delete(document.id);
		else this.#told.set(document.id, { document, notices });
		this.#say(document, notices);
	}

	/** What is on screen may have moved: a page in view offers no way to it. */
	moved(): void {
		for (const { document, notices } of this.#told.values())
			this.#say(document, notices);
	}

	/** The document is gone (closed, reloaded): its notices go with it. */
	gone(document: { readonly id: number }): void {
		if (this.#told.delete(document.id))
			this.#ports.standing(sourceOf(document), []);
	}

	/**
	 * One that cannot be said (it is of no page) leaves the rest as they are;
	 * its failure is thrown once they are said.
	 */
	#say(
		document: PageNoticeDocument,
		notices: readonly PageNoticeSaidWire[],
	): void {
		const said: FactNotice[] = [];
		let failed: unknown;
		for (const notice of notices)
			try {
				said.push(this.#fact(document, notice));
			} catch (error: unknown) {
				failed ??= error;
			}
		this.#ports.standing(sourceOf(document), said);
		if (failed !== undefined) throw failed;
	}

	#fact(document: PageNoticeDocument, notice: PageNoticeSaidWire): FactNotice {
		const { page, key, detail, technical, level } = notice;
		return {
			key: `${sourceOf(document)}:${page}:${key}`,
			kind: "page-notice",
			level,
			detail,
			technical,
			summary: `${this.#ports.name(notice)}: ${notice.summary}`,
			actions: this.#actions(document, notice),
			...(notice.closable
				? {
						putAway: () => {
							this.#press(document, notice, "close");
						},
					}
				: {}),
			...(notice.again === true ? { quiet: true as const } : {}),
		};
	}

	#actions(
		document: PageNoticeDocument,
		notice: PageNoticeSaidWire,
	): BoardAction[] {
		return [
			...(this.#ports.inView(notice.page)
				? []
				: [
						{
							label: SHOW_PAGE_LABEL,
							run: () => this.#ports.reveal(notice.about),
						},
					]),
			...notice.actions.map((button, index) => ({
				...button,
				run: () => {
					this.#press(document, notice, index);
				},
			})),
		];
	}

	#press(
		document: PageNoticeDocument,
		notice: PageNoticeSaidWire,
		press: PageNoticePressWire["press"],
	): void {
		if (document.isDestroyed())
			throw new Error(`the page ${notice.page} is gone`);
		document.press({ page: notice.page, key: notice.key, press });
	}
}
