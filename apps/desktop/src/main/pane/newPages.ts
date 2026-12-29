/**
 * The page of a new pane: one shown again, or a new one made, and the pane
 * laid out before it or after (`PageKindPort.paneIsPage`).
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { LayoutArea } from "../../model/layoutPlaces.js";
import { paneHolding, paneShown } from "../../model/layoutShape.js";
import {
	OWNED,
	type PageKind,
	pageKindWords,
	pageOfKind,
	type PageRef,
} from "../../model/pageKinds.js";
import { laidAt, type PanePlace, pop } from "../../model/layoutTree.js";
import { mintPageId, type PageId } from "../../model/pageId.js";
import { Refusal } from "../../model/refusal.js";
import type { PageKinds } from "./pageKinds.js";
import { panesOf, type PagesRead } from "./panesRead.js";
import type { FreshWhat, LaidOut, PaneWhat } from "./ports.js";
import type { TreeLayoutHost } from "./treeLayout.js";
import type { PtySize } from "../pty/ptyServer.js";

export class NewPages {
	readonly #host: Pick<TreeLayoutHost, "layout" | "opened" | "setLayout">;
	readonly #kinds: PageKinds;
	/** The Workspace's area, in cells. */
	readonly #area: (workspaceId: WorkspaceId) => LayoutArea;
	/** What a pane about to be laid out is called (`PageAgreement.called`). */
	readonly #called: (
		workspaceId: WorkspaceId,
		pane: PageId,
		label: string,
	) => void;
	/**
	 * The pages being made for a pane laid out already (`placed`), by kind
	 * and page, each settled when its making is over, whichever way.
	 */
	readonly #making = new Map<string, Promise<void>>();
	/** Pages made here that nothing has drawn yet (`drawable`), by kind and page. */
	readonly #madeHere = new Set<string>();

	constructor(ports: {
		readonly host: Pick<TreeLayoutHost, "layout" | "opened" | "setLayout">;
		readonly kinds: PageKinds;
		readonly area: (workspaceId: WorkspaceId) => LayoutArea;
		readonly called: (
			workspaceId: WorkspaceId,
			pane: PageId,
			label: string,
		) => void;
	}) {
		this.#host = ports.host;
		this.#kinds = ports.kinds;
		this.#area = ports.area;
		this.#called = ports.called;
	}

	/** Whether the page is being made for a pane laid out already. */
	beingMade(of: PageKind, page: string): boolean {
		return this.#making.has(pageOfKind(of, page));
	}

	/**
	 * Settled once the page is made, or was not. True, once, for a page made
	 * here that nothing has drawn yet.
	 */
	async drawable(of: PageKind, page: string): Promise<boolean> {
		await this.#making.get(pageOfKind(of, page));
		return this.#madeHere.delete(pageOfKind(of, page));
	}

	/** The page ends: nothing draws it. */
	ended(of: PageKind, page: string): void {
		this.#madeHere.delete(pageOfKind(of, page));
	}

	/**
	 * The page a new pane is, and the pane laid out at `place`: one of the
	 * Workspace's pages shown again, or a new page its kind makes at
	 * `size`. A kind whose page is its pane (`paneIsPage`) is laid out
	 * first and made after: what the person sees does not wait for the
	 * backend's round trips, and the pane leaves again if the making
	 * fails. Any other is laid out once its page is known, or with it, by
	 * the model (`modelLays`). `laid`: told the pane as it is there. With `fresh`,
	 * what is made is said again from its pane of origin (`from`) as read
	 * just before: that pane's kind's pages, one reading. Either way its name
	 * is told before the pane is laid out, where it is known by then.
	 */
	async placed(
		workspaceId: WorkspaceId,
		what: PaneWhat,
		size: PtySize,
		place: PanePlace,
		laid?: LaidOut,
		fresh?: { readonly from: PageId | undefined; readonly what: FreshWhat },
	): Promise<PageRef> {
		const id = mintPageId();
		const port = this.#kinds.of(what.of);
		const lay = (page: PageRef, label: string | undefined) => {
			// A name the model holds is not told here.
			if (label !== undefined && port.nameOf === undefined)
				this.#called(workspaceId, id, label);
			this.#host.setLayout(
				workspaceId,
				laidAt(this.#host.layout(workspaceId), page, place),
			);
			laid?.(page.id);
		};
		if (what.of !== "agent" && !this.#host.opened(workspaceId))
			throw new Refusal(
				`このワークスペースはまだ開いていないため、${pageKindWords(what.of)}を開けません。開いてから、もう一度開いてください。`,
			);
		if (what.kind === "existing") {
			if (OWNED[what.of])
				throw new Refusal(
					`${pageKindWords(what.of)}はそのペーンのもので、2 か所には表示しません。そのペーンを 'pane focus' か 'pane move' してください。`,
					`${pageKindWords(what.of)}はすでに別のペーンに表示されていて、2 か所には表示しません。そのペーンに移るか、そのペーンを動かしてください。`,
				);
			const { label } = await this.#kinds.mustHave(
				workspaceId,
				what.of,
				what.page,
			);
			const shown = { id, of: what.of, page: what.page };
			lay(shown, label);
			return shown;
		}
		const make = port.make;
		if (make === undefined)
			throw new Refusal(
				`${pageKindWords(what.of)}は求めに応じては作りません。ワークスペースにあるものから選んでください ('pane split --choose')。`,
				`${pageKindWords(what.of)}は求めに応じては作りません。ワークスペースにあるものから選んでください。`,
			);
		const made = async (): Promise<string> => {
			let now: PaneWhat = what;
			if (fresh !== undefined) {
				// The pane of origin's kind and no other: the one read the new
				// page's folder waits for.
				const layout = this.#host.layout(workspaceId);
				const origin = paneShown(layout, fresh.from);
				const reading: PagesRead = new Map(
					origin === undefined
						? []
						: [[origin.of, await this.#kinds.pages(workspaceId, origin.of)]],
				);
				now = fresh.what(
					layout === undefined
						? []
						: panesOf(layout, this.#area(workspaceId), reading),
				);
				if (now.kind !== "new" || now.of !== what.of)
					throw new Refusal(
						`新しいペーンは新しい${pageKindWords(what.of)}のために置きましたが、もうそうではありません。`,
					);
			}
			return make(workspaceId, {
				pane: id,
				size,
				place,
				...(now.terminal === undefined ? {} : { terminal: now.terminal }),
				...(now.agent === undefined ? {} : { agent: now.agent }),
				...(now.editor === undefined ? {} : { editor: now.editor }),
			});
		};
		if (port.paneIsPage !== true) {
			const page = await made();
			if (port.modelLays === true) {
				const layout = this.#host.layout(workspaceId);
				const pane = layout && paneHolding(layout, what.of, page);
				if (pane === undefined)
					throw new Refusal(
						`${pageKindWords(what.of)}は始まりましたが、そのペーンはもう閉じています。`,
					);
				laid?.(pane);
				return { id: pane, of: what.of, page };
			}
			const ref = page === id ? { id, of: what.of } : { id, of: what.of, page };
			const label =
				port.nameOf === undefined
					? (await this.#kinds.pages(workspaceId, what.of)).get(page)?.label
					: undefined;
			lay(ref, label);
			return ref;
		}
		const ref: PageRef = { id, of: what.of };
		// Before the pane is laid out: what draws it asks `made` at once.
		let settle = (): void => undefined;
		this.#making.set(
			pageOfKind(what.of, id),
			new Promise<void>((resolve) => {
				settle = resolve;
			}),
		);
		let there = false;
		try {
			lay(ref, port.called?.(workspaceId, what));
			await made();
			there = true;
		} catch (failure: unknown) {
			// Laid out for a page that was never made: it leaves again (a
			// tab that takes no closing keeps it until the next reading).
			try {
				const layout = this.#host.layout(workspaceId);
				const without = layout && pop(layout, id);
				if (without !== layout) this.#host.setLayout(workspaceId, without);
			} catch {
				// The failure of the making is the one to say.
			}
			throw failure;
		} finally {
			this.#making.delete(pageOfKind(what.of, id));
			if (there) this.#madeHere.add(pageOfKind(what.of, id));
			settle();
		}
		return ref;
	}
}
