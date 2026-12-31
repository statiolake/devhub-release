/**
 * The pages' notices, said as DevHub's (`docs/page-notices.md`, "Where it is
 * said"): each a keyed fact of main's notice board for as long as the document
 * declares it.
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

export const SHOW_PAGE_LABEL = "そのページを表示";

/** The window's; one per reload. */
export interface PageNoticeDocument
	extends Pick<HostedPage, "id" | "isDestroyed"> {
	press(press: PageNoticePressWire): void;
}

export interface PageNoticeRelayPorts {
	readonly standing: Notices["standing"];
	/** As the person knows it; throws for a page there is none of. */
	readonly name: (notice: PageNoticeSaidWire) => string;
	readonly inView: PageNoticesPorts["inView"];
	/** In front, with the keys. */
	readonly reveal: (about: PageAbout | undefined) => Promise<void> | void;
}

function sourceOf(document: { readonly id: number }): string {
	return `page-notice:${String(document.id)}`;
}

export class PageNoticeRelay {
	/** As each last told them. */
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

	/** `document`'s whole set now. */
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

	/** Closed or reloaded: its notices go with it. */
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
							this.#press(document, notice, { kind: "close" });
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
					this.#press(document, notice, { kind: "action", index });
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
