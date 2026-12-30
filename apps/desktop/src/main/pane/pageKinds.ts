/**
 * The kinds of page a pane may show, each through its port (`PageKindPort`).
 */

import type { PaneId, WorkspaceId } from "../../model/ids.js";
import { type PaneNode, pagesHeld } from "../../model/layoutShape.js";
import { type Page, PAGE_KIND, type PageKind } from "../../model/page.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import { Refusal } from "../../model/refusal.js";
import {
	pageOf,
	pagesOfKind,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import type { PagesRead } from "./panesRead.js";
import type {
	EndLoss,
	NewPageKinds,
	PageEntry,
	AnyPageKindPort,
	PageKindPort,
	Pane,
	PaneContext,
	PaneWhat,
	Variant,
} from "./ports.js";

const wordOf = ({ content }: Page): string => PAGE_KIND[content.kind].word;

/** `paneId`: whose close ends it. */
export interface EndingPage {
	readonly paneId: PaneId;
	readonly entry: PageEntry;
}

/**
 * The pages that end with the pane: of the one it shows and, unless only that
 * ends (`whole` false), the ones it covers.
 */
export function endingPages(
	pages: WorkspacePages,
	pane: PaneNode,
	whole = true,
): readonly Page[] {
	return (whole ? pagesHeld(pane) : [pane.pageId])
		.map((id) => pageOf(pages, id))
		.filter(({ content }) => PAGE_KIND[content.kind].livesIn === "pane");
}

/** As `reading` has them now: one its kind has no more has ended already. */
export function endingWith(
	pages: WorkspacePages,
	pane: PaneNode,
	reading: PagesRead,
	whole = true,
): readonly EndingPage[] {
	return endingPages(pages, pane, whole).flatMap(({ id }) => {
		const entry = reading.get(id);
		return entry === undefined ? [] : [{ paneId: pane.id, entry }];
	});
}

export class PageKinds implements NewPageKinds {
	/** Each is given pages of its own kind alone, which a map's type cannot say. */
	readonly #ports: ReadonlyMap<PageKind, PageKindPort>;
	readonly #pagesIn: (workspaceId: WorkspaceId) => WorkspacePages;

	constructor(
		ports: readonly AnyPageKindPort[],
		pagesIn: (workspaceId: WorkspaceId) => WorkspacePages,
	) {
		this.#ports = new Map(
			ports.map((port) => [port.kind, port as PageKindPort]),
		);
		this.#pagesIn = pagesIn;
	}

	/** In their order. */
	all(): readonly PageKindPort[] {
		return [...this.#ports.values()];
	}

	async variants(workspaceId: WorkspaceId): Promise<readonly Variant[]> {
		const each = await Promise.all(
			this.all().map((port) => port.variants?.(workspaceId) ?? []),
		);
		return each.flat();
	}

	async resumable(workspaceId: WorkspaceId): Promise<readonly Variant[]> {
		const each = await Promise.all(
			this.all().map((port) => port.resumable?.(workspaceId) ?? []),
		);
		return each.flat();
	}

	async showable(workspaceId: WorkspaceId): Promise<readonly PageEntry[]> {
		const each = await Promise.all(
			this.all()
				.filter(({ kind }) => PAGE_KIND[kind].livesIn === "workspace")
				.map(({ kind }) => this.pages(workspaceId, kind)),
		);
		return each.flat();
	}

	askEnd(workspaceId: WorkspaceId, pane: Pane): boolean {
		const port = this.of(pane.page.content.kind);
		if (
			port.askEnd === undefined ||
			port.refusal?.(workspaceId, entryOf(pane), [pane.page]) === undefined
		)
			return false;
		port.askEnd(pane.page);
		return true;
	}

	closed(workspaceId: WorkspaceId, pane: Pane): ClosedPageRecord | undefined {
		return this.#ports
			.get(pane.page.content.kind)
			?.closed?.(workspaceId, entryOf(pane));
	}

	context(workspaceId: WorkspaceId, pane: Pane): PaneContext {
		return (
			this.#ports
				.get(pane.page.content.kind)
				?.context?.(workspaceId, entryOf(pane)) ?? {}
		);
	}

	same(workspaceId: WorkspaceId, pane: Pane, tab: boolean): PaneWhat {
		const { page } = pane;
		const port = this.#ports.get(page.content.kind);
		if (port?.same !== undefined)
			return port.same(workspaceId, entryOf(pane), tab);
		if (PAGE_KIND[page.content.kind].livesIn === "pane")
			throw new Refusal(
				`${wordOf(page)}には '--same' は使えません。`,
				`${wordOf(page)}と同じものをもう 1 つ開くことはできません。`,
			);
		return { kind: "existing", page };
	}

	of(kind: PageKind): PageKindPort {
		const port = this.#ports.get(kind);
		if (port === undefined)
			throw new Refusal(
				`${PAGE_KIND[kind].word}は、この DevHub がペーンに出せる種類ではありません。`,
			);
		return port;
	}

	/** Whether the app model holds the names of the pages of this kind. */
	namesItself(kind: PageKind): boolean {
		return this.#ports.get(kind)?.nameOf !== undefined;
	}

	nameOf(page: Page): string | undefined {
		return this.#ports.get(page.content.kind)?.nameOf?.(page);
	}

	/** `also`: beside those the Workspace has. */
	pages(
		workspaceId: WorkspaceId,
		kind: PageKind,
		also: readonly Page[] = [],
	): Promise<readonly PageEntry[]> {
		return this.of(kind).pages(workspaceId, [
			...pagesOfKind(this.#pagesIn(workspaceId), kind),
			...also,
		]);
	}

	/** Refuses one that is not there (any more). */
	async mustHave(workspaceId: WorkspaceId, page: Page): Promise<PageEntry> {
		const found = (
			await this.pages(workspaceId, page.content.kind, [page])
		).find((one) => one.page.id === page.id);
		if (found === undefined)
			throw new Refusal(
				`その${wordOf(page)}はこのワークスペースにもうありません。`,
			);
		return found;
	}

	/**
	 * Of the pages that would end together, those their kind will not end
	 * unasked, and why.
	 */
	refusals(
		workspaceId: WorkspaceId,
		ending: readonly EndingPage[],
	): readonly (EndingPage & { readonly reason: EndLoss })[] {
		return ending.flatMap((one) => {
			const { kind } = one.entry.page.content;
			const reason = this.#ports.get(kind)?.refusal?.(
				workspaceId,
				one.entry,
				ending
					.map((other) => other.entry.page)
					.filter((other) => other.content.kind === kind),
			);
			return reason === undefined ? [] : [{ ...one, reason }];
		});
	}

	async end(
		workspaceId: WorkspaceId,
		page: Page,
		forced: boolean,
	): Promise<void> {
		await this.#ports.get(page.content.kind)?.end?.(workspaceId, page, forced);
	}
}

const entryOf = ({ page, label, number, program }: Pane): PageEntry => ({
	page,
	label,
	...(number === undefined ? {} : { number }),
	...(program === undefined ? {} : { program }),
});
