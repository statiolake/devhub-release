/**
 * The find bar over a browser tab's page (`docs/browser.md`, "Find"):
 * Chromium's own find, asked again as the page is another or has loaded
 * more, and what it found, for the pane to say.
 */

import type { FindStatus } from "../../model/find.js";

/** What of a page's contents the find asks. */
export type FoundContents = Pick<
	Electron.WebContents,
	"findInPage" | "stopFindInPage" | "isDestroyed" | "on" | "off"
>;

interface Finding {
	readonly query: string;
	readonly caseSensitive: boolean;
	/**
	 * The search's first request: its answers and its steps' count (a step
	 * asked before the count is whole is answered with the first's id), an
	 * older search's do not.
	 */
	first: number;
	found: FindStatus;
	/** The page is heard no more. */
	readonly end: () => void;
}

const NOTHING: FindStatus = {
	total: 0,
	current: undefined,
	complete: false,
};

export class PageFinds<C extends FoundContents = Electron.WebContents> {
	readonly #finds = new WeakMap<C, Finding>();
	readonly #changed: (contents: C) => void;

	/** `changed`: what was found on the page `contents` is another. */
	constructor(changed: (contents: C) => void) {
		this.#changed = changed;
	}

	/** Find `query` on the page; empty: nothing is searched any more. */
	find(
		{ contents }: { readonly contents: C },
		query: string,
		caseSensitive: boolean,
	): void {
		const was = this.#finds.get(contents);
		was?.end();
		this.#finds.delete(contents);
		if (contents.isDestroyed()) return;
		if (query === "") {
			// The match it was on stays selected, as every browser leaves it.
			if (was !== undefined) contents.stopFindInPage("keepSelection");
			this.#changed(contents);
			return;
		}
		const answered = (_event: unknown, result: Electron.Result): void => {
			if (result.requestId < finding.first) return;
			finding.found = {
				total: result.matches,
				complete: result.finalUpdate,
				current:
					result.activeMatchOrdinal > 0
						? result.activeMatchOrdinal - 1
						: undefined,
			};
			this.#changed(contents);
		};
		const ask = (): void => {
			finding.first = contents.findInPage(query, {
				findNext: true,
				matchCase: caseSensitive,
			});
		};
		// A page gone to, or loaded further, is searched anew.
		const loaded = (): void => {
			if (!contents.isDestroyed()) ask();
		};
		const finding: Finding = {
			query,
			caseSensitive,
			first: 0,
			found: NOTHING,
			end: () => {
				contents.off("found-in-page", answered);
				contents.off("did-stop-loading", loaded);
			},
		};
		contents.on("found-in-page", answered);
		contents.on("did-stop-loading", loaded);
		this.#finds.set(contents, finding);
		ask();
		this.#changed(contents);
	}

	/** To the next match (1) or the previous (-1), around the ends. */
	step({ contents }: { readonly contents: C }, delta: 1 | -1): void {
		const finding = this.#finds.get(contents);
		if (finding === undefined || contents.isDestroyed()) return;
		contents.findInPage(finding.query, {
			findNext: false,
			forward: delta === 1,
			matchCase: finding.caseSensitive,
		});
	}

	/** What was found on the page, while its bar searches it. */
	foundOn({ contents }: { readonly contents: C }): FindStatus | undefined {
		return this.#finds.get(contents)?.found;
	}
}
