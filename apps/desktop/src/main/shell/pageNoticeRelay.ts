/**
 * The pages' notices, said as DevHub's notices (`docs/page-notices.md`).
 *
 * The window's document tells its page notices whole whenever they move
 * (`ShellBridge.tellPageNotices`); each is a keyed fact of main's notice
 * board (`noticeBoard.ts`) for as long as the document declares it: the
 * toast at the window's top right, then the notification history with its
 * buttons, until the page stops declaring it.
 *
 * - **Which page.** Its summary starts with the page's name, and its first
 *   button is 「そのページを表示」, which brings the page in front.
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

import type {
	NoticeLevel,
	PageNoticePressWire,
	PageNoticeSaidWire,
} from "../../ipc/contract.js";
import type { Notice, NoticeAction } from "./noticeBoard.js";

/** The button that brings a notice's page in front. */
export const SHOW_PAGE_LABEL = "そのページを表示";

/** The document that tells its page notices (the window's; one per reload). */
export interface PageNoticeDocument {
	readonly id: number;
	isDestroyed(): boolean;
	/** A press, back to the document (`CHANNELS.pageNoticePress`). */
	press(press: PageNoticePressWire): void;
}

export interface PageNoticeRelayPorts<D extends PageNoticeDocument> {
	readonly report: (notice: Notice & { readonly key: string }) => number;
	readonly resolve: (key: string) => void;
	/** The page's name, as the person knows it; throws for a page there is none of. */
	readonly name: (document: D, page: string) => string;
	/** Bring the page in front, with the keys. */
	readonly reveal: (document: D, page: string) => Promise<void> | void;
}

interface Said {
	/** The board's key. */
	readonly key: string;
	/** What it says, to know a telling that changes nothing. */
	readonly words: string;
}

/** The words of a notice and its buttons' labels: what is drawn. */
function wordsOf(notice: PageNoticeSaidWire): string {
	return JSON.stringify([
		notice.level,
		notice.summary,
		notice.detail ?? "",
		notice.actions,
		notice.closable,
	]);
}

/** One page notice as it came over the wire, checked. */
export function pageNoticeSaid(value: unknown): PageNoticeSaidWire {
	const v = value as Partial<Record<keyof PageNoticeSaidWire, unknown>> | null;
	const levels: readonly unknown[] = ["error", "info"];
	if (
		typeof v !== "object" ||
		v === null ||
		typeof v.page !== "string" ||
		v.page === "" ||
		typeof v.key !== "string" ||
		v.key === "" ||
		!levels.includes(v.level) ||
		typeof v.summary !== "string" ||
		(v.detail !== undefined && typeof v.detail !== "string") ||
		!Array.isArray(v.actions) ||
		v.actions.some((one) => typeof one !== "string") ||
		typeof v.closable !== "boolean" ||
		(v.again !== undefined && v.again !== true)
	)
		throw new Error("a page notice is not one");
	return {
		page: v.page,
		key: v.key,
		level: v.level as NoticeLevel,
		summary: v.summary,
		...(v.detail === undefined ? {} : { detail: v.detail }),
		actions: v.actions as readonly string[],
		closable: v.closable,
		...(v.again === true ? { again: true as const } : {}),
	};
}

export class PageNoticeRelay<D extends PageNoticeDocument> {
	/** Each document's notices standing, by page and key. */
	readonly #standing = new Map<number, Map<string, Said>>();
	readonly #ports: PageNoticeRelayPorts<D>;

	constructor(ports: PageNoticeRelayPorts<D>) {
		this.#ports = ports;
	}

	/** `document`'s whole set now (`ShellBridge.tellPageNotices`). */
	told(document: D, value: unknown): void {
		if (!Array.isArray(value))
			throw new Error("a document's page notices are not a list");
		const notices = value.map(pageNoticeSaid);
		const standing = this.#standing.get(document.id) ?? new Map<string, Said>();
		const ids = new Set<string>();
		for (const notice of notices) {
			const id = `${notice.page}\u0000${notice.key}`;
			if (ids.has(id))
				throw new Error(`page notices of ${notice.page} share a key`);
			ids.add(id);
		}
		// What is no longer declared first: a notice that cannot be said
		// below leaves the rest as they are.
		for (const [id, said] of standing)
			if (!ids.has(id)) {
				this.#ports.resolve(said.key);
				standing.delete(id);
			}
		if (standing.size === 0) this.#standing.delete(document.id);
		else this.#standing.set(document.id, standing);
		let failed: unknown;
		for (const notice of notices) {
			const id = `${notice.page}\u0000${notice.key}`;
			const key = `page-notice:${String(document.id)}:${notice.page}:${notice.key}`;
			const words = wordsOf(notice);
			const had = standing.get(id);
			// The same words while it stands, or while the person keeps it put
			// away (the history cleared): nothing new.
			if (had?.words === words) continue;
			const quiet = had === undefined && notice.again === true;
			try {
				this.#ports.report({
					key,
					level: notice.level,
					summary: `${this.#ports.name(document, notice.page)}: ${notice.summary}`,
					...(notice.detail === undefined ? {} : { detail: notice.detail }),
					actions: this.#actions(document, notice),
					...(notice.closable
						? {
								putAway: () => {
									this.#press(document, notice, "close");
								},
							}
						: {}),
					...(quiet ? { quiet: true as const } : {}),
				});
			} catch (error: unknown) {
				// Not standing: said again at the next telling. The first
				// failure is thrown once the rest are said.
				failed ??= error;
				continue;
			}
			standing.set(id, { key, words });
			this.#standing.set(document.id, standing);
		}
		if (failed !== undefined) throw failed;
	}

	/** The document is gone (closed, reloaded): its notices go with it. */
	gone(document: { readonly id: number }): void {
		for (const said of this.#standing.get(document.id)?.values() ?? [])
			this.#ports.resolve(said.key);
		this.#standing.delete(document.id);
	}

	#actions(document: D, notice: PageNoticeSaidWire): NoticeAction[] {
		return [
			{
				label: SHOW_PAGE_LABEL,
				run: () => this.#ports.reveal(document, notice.page),
			},
			...notice.actions.map((label, index) => ({
				label,
				run: () => {
					this.#press(document, notice, index);
				},
			})),
		];
	}

	#press(
		document: PageNoticeDocument,
		notice: PageNoticeSaidWire,
		press: number | "close",
	): void {
		if (document.isDestroyed())
			throw new Error(`the page ${notice.page} is gone`);
		document.press({ page: notice.page, key: notice.key, press });
	}
}
