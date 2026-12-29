/**
 * The find bar over a browser tab's page: asked of Chromium's find, whose
 * late answers do not count, and asked again when the page is another.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { PageFinds, type FoundContents } from "./pageFind.js";
import { fakeOf } from "../../model/fake.testKit.js";

class Page extends EventEmitter {
	asked: unknown[] = [];
	readonly stopFindInPage = vi.fn();
	isDestroyed = () => false;
	findInPage(query: string, options?: Electron.FindInPageOptions): number {
		return this.asked.push([query, options]);
	}
	answer(requestId: number, of: Partial<Electron.Result>): void {
		this.emit("found-in-page", {}, { requestId, finalUpdate: true, ...of });
	}
}

function searched(query = "word") {
	const page = new Page();
	const tab = { contents: fakeOf<FoundContents>("FoundContents", page) };
	const changed = vi.fn();
	const finds = new PageFinds<FoundContents>(changed);
	finds.find(tab, query, true);
	changed.mockClear();
	return { page, tab, changed, finds };
}

describe("the find bar over a browser's page", () => {
	it("says how many there are and which is current, as Chromium answers", () => {
		const { page, tab, changed, finds } = searched();
		expect(page.asked).toEqual([["word", { findNext: true, matchCase: true }]]);
		expect(finds.foundOn(tab)).toEqual({ total: 0, complete: false });
		page.answer(1, { matches: 7, activeMatchOrdinal: 3 });
		expect(finds.foundOn(tab)).toEqual({
			total: 7,
			current: 2,
			complete: true,
		});
		expect(changed).toHaveBeenCalledTimes(1);
		finds.step(tab, -1);
		expect(page.asked.at(-1)).toEqual([
			"word",
			{ findNext: false, forward: false, matchCase: true },
		]);
		// Stepped before the count was whole: the rest of it is the first's.
		page.answer(1, { matches: 9, activeMatchOrdinal: 2 });
		expect(finds.foundOn(tab)).toMatchObject({ total: 9, current: 1 });
	});

	it("takes no answer of the query before", () => {
		const { page, tab, finds } = searched("wor");
		finds.find(tab, "word", true);
		page.answer(1, { matches: 9, activeMatchOrdinal: 1 });
		expect(finds.foundOn(tab)).toEqual({ total: 0, complete: false });
	});

	it("searches the page gone to, until the bar is closed", () => {
		const { page, tab, finds } = searched();
		page.emit("did-stop-loading");
		expect(page.asked).toHaveLength(2);
		finds.find(tab, "", false);
		expect(page.stopFindInPage).toHaveBeenCalledWith("keepSelection");
		expect(finds.foundOn(tab)).toBeUndefined();
		page.emit("did-stop-loading");
		expect(page.asked).toHaveLength(2);
	});
});
