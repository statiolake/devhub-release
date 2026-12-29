/**
 * The kinds of page a pane may show, each through its port (`PageKindPort`):
 * what can be made or shown again, the pages there are, and what may not
 * end unasked.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import {
	OWNED,
	type PageKind,
	type PageLook,
	pageKindWords,
	type PageRef,
	type PageName,
	pageText,
	kindPage,
} from "../../model/pageKinds.js";
import { type PaneNode, pagesHeld } from "../../model/layoutShape.js";
import { Refusal } from "../../model/refusal.js";
import type {
	EndLoss,
	NewPageKinds,
	PageEntry,
	PageKindPort,
	Pane,
	PaneContext,
	PaneWhat,
	Variant,
	ShowablePage,
} from "./ports.js";

/** A page that ends with the pane that owns it. */
export interface EndingPage {
	readonly of: PageKind;
	readonly page: PageEntry;
}

/**
 * The pages that end when `pane` closes: those it owns, the one it shows
 * and, unless only that ends (`whole` false), the ones it covers.
 */
export function ownedBy(pane: PaneNode, whole = true): readonly PageRef[] {
	return (whole ? pagesHeld(pane) : [pane]).filter(
		(one: PageRef) => OWNED[one.of],
	);
}

export class PageKinds implements NewPageKinds {
	readonly #ports: ReadonlyMap<PageKind, PageKindPort>;

	constructor(ports: readonly PageKindPort[]) {
		this.#ports = new Map(ports.map((port) => [port.of, port]));
	}

	/** Every kind, in their order. */
	all(): readonly PageKindPort[] {
		return [...this.#ports.values()];
	}

	/** Every kind's variants, in the kinds' order: the picker's new rows. */
	async variants(workspaceId: WorkspaceId): Promise<readonly Variant[]> {
		const each = await Promise.all(
			this.all()
				.filter((port) => port.make !== undefined)
				.map(
					async (port): Promise<readonly Variant[]> =>
						(await port.variants?.(workspaceId)) ?? [
							{ of: port.of, what: { kind: "new", of: port.of } },
						],
				),
		);
		return each.flat();
	}

	/** Every kind's things from before, in the kinds' order. */
	async resumable(workspaceId: WorkspaceId): Promise<readonly Variant[]> {
		const each = await Promise.all(
			this.all().map(
				(port) => port.resumable?.(workspaceId) ?? Promise.resolve([]),
			),
		);
		return each.flat();
	}

	makeable(): readonly PageKind[] {
		return this.all()
			.filter((port) => port.make !== undefined)
			.map((port) => port.of);
	}

	async showable(workspaceId: WorkspaceId): Promise<readonly ShowablePage[]> {
		const out: ShowablePage[] = [];
		for (const port of this.all()) {
			if (OWNED[port.of]) continue;
			for (const one of await port.pages(workspaceId))
				out.push({
					...kindPage(port.of, one.id),
					label: one.label,
					...(one.detail === undefined ? {} : { detail: one.detail }),
				});
		}
		return out;
	}

	askEnd(workspaceId: WorkspaceId, pane: Pane): boolean {
		const port = this.of(pane.of);
		if (
			port.askEnd === undefined ||
			port.refusal(workspaceId, pageOfPane(pane), [pane.page]) === undefined
		)
			return false;
		port.askEnd(pane.page);
		return true;
	}

	closed(workspaceId: WorkspaceId, pane: Pane): ClosedPageRecord | undefined {
		return this.of(pane.of).closed?.(workspaceId, pageOfPane(pane));
	}

	context(workspaceId: WorkspaceId, pane: Pane): PaneContext {
		return this.of(pane.of).context?.(workspaceId, pageOfPane(pane)) ?? {};
	}

	same(workspaceId: WorkspaceId, pane: Pane, tab: boolean): PaneWhat {
		const port = this.of(pane.of);
		if (port.same !== undefined)
			return port.same(workspaceId, pageOfPane(pane), tab);
		if (OWNED[pane.of])
			throw new Refusal(
				`${pageKindWords(pane.of)}には '--same' は使えません。`,
				`${pageKindWords(pane.of)}と同じものをもう 1 つ開くことはできません。`,
			);
		return { kind: "existing", ...kindPage(pane.of, pane.page) };
	}

	of(of: PageKind): PageKindPort {
		const port = this.#ports.get(of);
		if (port === undefined)
			throw new Refusal(
				`${pageKindWords(of)}は、この DevHub がペーンに出せる種類ではありません。`,
			);
		return port;
	}

	/** `PageKindPort.nameOf` of a kind; undefined too for one this DevHub does not have. */
	nameOf(of: PageKind): PageKindPort["nameOf"] {
		return this.#ports.get(of)?.nameOf;
	}

	/** `PageKindPort.modelLays` of a kind; false too for one this DevHub does not have. */
	modelLays(of: PageKind): boolean {
		return this.#ports.get(of)?.modelLays === true;
	}

	lookOf(workspaceId: WorkspaceId, of: PageKind, page: PageName): PageLook {
		return this.#ports.get(of)?.lookOf?.(workspaceId, page) ?? of;
	}

	/** A kind's pages in the Workspace now, by id. */
	async pages(
		workspaceId: WorkspaceId,
		of: PageKind,
	): Promise<ReadonlyMap<PageName, PageEntry>> {
		const pages = await this.of(of).pages(workspaceId);
		return new Map(pages.map((one) => [one.id, one]));
	}

	/** Refuses a page that the Workspace does not have (any more). */
	async mustHave(
		workspaceId: WorkspaceId,
		of: PageKind,
		page: PageName,
	): Promise<PageEntry> {
		const found = (await this.pages(workspaceId, of)).get(page);
		if (found === undefined)
			throw new Refusal(
				`このワークスペースに${pageKindWords(of)} ${pageText(page)} はありません。`,
				`その${pageKindWords(of)}はこのワークスペースにもうありません。`,
			);
		return found;
	}

	/**
	 * Of the pages that would end together, those their kind will not end
	 * unasked, and why (`PageKindPort.refusal`).
	 */
	refusals<T extends EndingPage>(
		workspaceId: WorkspaceId,
		ending: readonly T[],
	): readonly (T & { readonly reason: EndLoss })[] {
		return ending.flatMap((one) => {
			const reason = this.of(one.of).refusal(
				workspaceId,
				one.page,
				ending
					.filter((other) => other.of === one.of)
					.map((other) => other.page.id),
			);
			return reason === undefined ? [] : [{ ...one, reason }];
		});
	}
}

/** A pane's page as its kind's port reads it. */
function pageOfPane(pane: Pane): PageEntry {
	return {
		id: pane.page,
		label: pane.label,
		...(pane.program === undefined ? {} : { program: pane.program }),
	};
}
