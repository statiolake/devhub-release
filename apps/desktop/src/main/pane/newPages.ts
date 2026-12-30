/**
 * A new page, and its pane laid out before it is made or after (`Making`).
 */

import type { GridSize } from "../../model/geometry.js";
import type { PageId, PaneId, WorkspaceId } from "../../model/ids.js";
import { paneHolding } from "../../model/layoutShape.js";
import type { PanePlace } from "../../model/layoutTree.js";
import { type Page, PAGE_KIND } from "../../model/page.js";
import { Refusal } from "../../model/refusal.js";
import { openPage, pageIn, pagesEnded } from "../../model/workspacePages.js";
import type { PageKinds } from "./pageKinds.js";
import { panesOf } from "./panesRead.js";
import type { FreshWhat, LaidOut, NewPageStart, PaneWhat } from "./ports.js";
import type { PageAgreement } from "./pageAgreement.js";
import type { TreeLayout, TreeLayoutHost } from "./treeLayout.js";

type NewPagesHost = Pick<TreeLayoutHost, "pages" | "opened" | "setPages">;

/** What is made said again from its pane of origin (`from`), one reading of that pane's kind's pages. */
interface Afresh {
	readonly from: PaneId | undefined;
	readonly what: FreshWhat;
}

export class NewPages {
	readonly #host: NewPagesHost;
	readonly #kinds: PageKinds;
	/** In cells. */
	readonly #area: TreeLayout["area"];
	readonly #called: PageAgreement["called"];
	/**
	 * Those for a pane laid out already (`placed`), each settled when its making
	 * is over, whichever way.
	 */
	readonly #making = new Map<PageId, Promise<void>>();
	/** That nothing has drawn yet (`drawable`). */
	readonly #madeHere = new Set<PageId>();

	constructor(ports: {
		readonly host: NewPagesHost;
		readonly kinds: PageKinds;
		readonly area: TreeLayout["area"];
		readonly called: PageAgreement["called"];
	}) {
		this.#host = ports.host;
		this.#kinds = ports.kinds;
		this.#area = ports.area;
		this.#called = ports.called;
	}

	/** For a pane laid out already. */
	beingMade(pageId: PageId): boolean {
		return this.#making.has(pageId);
	}

	/**
	 * Settled once the page is made, or was not. True, once, for a page made here
	 * that nothing has drawn yet.
	 */
	async drawable(pageId: PageId): Promise<boolean> {
		await this.#making.get(pageId);
		return this.#madeHere.delete(pageId);
	}

	/** Nothing draws it. */
	ended(pageId: PageId): void {
		this.#madeHere.delete(pageId);
	}

	/**
	 * A new page, laid out at `place` as its kind has it (`Making`). Its pane's
	 * id. `laid`: told the page as it is there. Its name is told before it is laid out, where it is known by then.
	 */
	async placed(
		workspaceId: WorkspaceId,
		what: PaneWhat,
		size: GridSize,
		place: PanePlace,
		laid?: LaidOut,
		fresh?: Afresh,
	): Promise<PaneId> {
		const { kind } = what.kind === "new" ? what.start : what.page.content;
		const { word } = PAGE_KIND[kind];
		const lay = (page: Page, label: string | undefined): PaneId => {
			const { now, paneId } = openPage(
				this.#host.pages(workspaceId),
				page,
				place,
			);
			if (label !== undefined) this.#called(workspaceId, page, label);
			this.#host.setPages(workspaceId, now);
			laid?.(page);
			return paneId;
		};
		const holding = (pageId: PageId) =>
			paneHolding(this.#host.pages(workspaceId).layout, pageId);
		if (kind !== "agent" && !this.#host.opened(workspaceId))
			throw new Refusal(
				`このワークスペースはまだ開いていないため、${word}を開けません。開いてから、もう一度開いてください。`,
			);
		if (what.kind === "existing") {
			const { page, label } = await this.#kinds.mustHave(
				workspaceId,
				what.page,
			);
			return lay(page, label);
		}
		const { making } = this.#kinds.of(kind);
		if (making === undefined) {
			const choose = `${word}は求めに応じては作りません。ワークスペースにあるものから選んでください`;
			throw new Refusal(`${choose} ('pane split --choose')。`, `${choose}。`);
		}
		const start = () =>
			fresh === undefined
				? Promise.resolve(what.start)
				: this.#again(workspaceId, what.start, fresh);
		switch (making.kind) {
			case "by-model": {
				const pageId = await making.make(workspaceId, await start(), place);
				const pane = holding(pageId);
				if (pane === undefined)
					throw new Refusal(
						`${word}は始まりましたが、そのペーンはもう閉じています。`,
					);
				laid?.(this.#host.pages(workspaceId).pages[pageId]!);
				return pane.id;
			}
			case "made-first": {
				const page = await making.make(workspaceId, {
					start: await start(),
					size,
				});
				const entry = (await this.#kinds.pages(workspaceId, kind, [page])).find(
					(one) => one.page.id === page.id,
				);
				return lay(page, entry?.label);
			}
			case "laid-first": {
				const page = making.page();
				// Before it is laid out: what draws it asks `made` at once.
				const { promise, resolve: settle } = Promise.withResolvers<void>();
				this.#making.set(page.id, promise);
				let there = false;
				try {
					const paneId = lay(page, making.called(workspaceId, what.start));
					await making.make(workspaceId, page, { start: await start(), size });
					// Its pane closed, or its Workspace did, while it was being made:
					// what was made has no place, and nothing else would end it.
					if (holding(page.id) === undefined) {
						await this.#kinds.end(workspaceId, page, true);
						throw new Refusal(
							`${word}を開いている間にペーンが閉じたため、開いたものを終わらせました。`,
						);
					}
					there = true;
					return paneId;
				} catch (failure: unknown) {
					// Laid out for a page that was never made: it leaves again.
					if (holding(page.id) !== undefined)
						this.#host.setPages(
							workspaceId,
							pagesEnded(this.#host.pages(workspaceId), new Set([page.id])),
						);
					throw failure;
				} finally {
					this.#making.delete(page.id);
					if (there) this.#madeHere.add(page.id);
					settle();
				}
			}
		}
	}

	/** Said again from the pane of origin's kind and no other: the one read the new page's folder waits for. */
	async #again(
		workspaceId: WorkspaceId,
		start: NewPageStart,
		fresh: Afresh,
	): Promise<NewPageStart> {
		const pages = this.#host.pages(workspaceId);
		const origin =
			fresh.from === undefined ? undefined : pageIn(pages, fresh.from);
		const read =
			origin === undefined
				? []
				: await this.#kinds.pages(workspaceId, origin.content.kind);
		const now = fresh.what(
			panesOf(pages, this.#area(workspaceId), ({ id }) =>
				read.find((one) => one.page.id === id),
			),
		);
		if (now.kind !== "new" || now.start.kind !== start.kind)
			throw new Refusal(
				`新しいペーンは新しい${PAGE_KIND[start.kind].word}のために置きましたが、もうそうではありません。`,
			);
		return now.start;
	}
}
