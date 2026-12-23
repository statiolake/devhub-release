/*
 * What the window's document says of the browser pages it lays, and what an
 * extension's page says of its web frames, are checked where they are
 * declared: what is not that is refused before a view is moved or a token
 * serves anything.
 */

import { describe, expect, it } from "vitest";
import { BROWSER_CALLS } from "./browser.js";
import { WEB_FRAME_CALLS } from "./webFrames.js";

const W1 = "550e8400-e29b-41d4-a716-4466554400b0";

const rect = { x: 0, y: 40, width: 800, height: 600 };
const place = { workspaceId: W1, tab: 2, rect, radius: 10, show: "live" };

describe("where the browser pages are laid", () => {
	const { heard } = BROWSER_CALLS.browserPlaces;

	it("is heard as it was said, and nothing beside it", () => {
		expect(heard([{ pages: [{ ...place, more: 1 }], more: 1 }])).toEqual([
			{ pages: [place] },
		]);
		expect(heard([{ pages: [] }])).toEqual([{ pages: [] }]);
	});

	it("is refused when a page has no tab, no place, no corners or no way it is shown", () => {
		for (const wrong of [
			undefined,
			{},
			{ pages: [undefined] },
			{ pages: [{ ...place, workspaceId: undefined }] },
			{ pages: [{ ...place, tab: 1.5 }] },
			{ pages: [{ ...place, rect: undefined }] },
			{ pages: [{ ...place, rect: { ...rect, width: Number.NaN } }] },
			{ pages: [{ ...place, radius: undefined }] },
			{ pages: [{ ...place, show: "hidden" }] },
		])
			expect(() => heard([wrong])).toThrow("nothing was done");
	});
});

describe("a browser page the document names", () => {
	it("is a tab of a Workspace's", () => {
		const { heard } = BROWSER_CALLS.focusBrowserPage;
		expect(heard([place])).toEqual([{ workspaceId: W1, tab: 2 }]);
		expect(() => heard([{ workspaceId: W1 }])).toThrow("nothing was done");
	});

	it("may be the one a link rested on is in", () => {
		const { heard } = BROWSER_CALLS.linkRested;
		const url = "https://example.com/";
		expect(heard([url])).toEqual([url, undefined]);
		expect(heard([url, place])).toEqual([url, { workspaceId: W1, tab: 2 }]);
		expect(() => heard([url, W1])).toThrow("nothing was done");
		expect(() => heard([7])).toThrow("nothing was done");
	});
});

describe("a web frame", () => {
	const named = "0f8fad5b-d9cb-469f-a165-70867728950e";

	it("is named by its token, which a refusal does not repeat", () => {
		for (const [{ heard }, ...rest] of [
			[WEB_FRAME_CALLS.register, []],
			[WEB_FRAME_CALLS.unregister],
		] as const) {
			expect(heard([named, ...rest])).toEqual([named, ...rest]);
			for (const wrong of [undefined, 7, "short", `${named}/../x`])
				expect(() => heard([wrong, ...rest])).toThrow(
					/^token is not (?:text|a web frame's token); nothing was done/u,
				);
		}
	});

	it("starts in a theme of properties, none of which could end the stylesheet they are written in", () => {
		const { heard } = WEB_FRAME_CALLS.register;
		const theme = [["--fg", "rgb(1, 2, 3)"]];
		expect(heard([named, theme])).toEqual([named, theme]);
		for (const wrong of [
			undefined,
			[["--fg"]],
			[["--fg: red; --bg", "red"]],
			[["--fg", "red } body { display: none"]],
			[["--fg", "</style>"]],
			[["--fg", 7]],
		])
			expect(() => heard([named, wrong])).toThrow(
				/^theme(\[\d+\])? is not a (list|CSS property); nothing was done/u,
			);
	});

	it("is answered with a file's bytes, or why there are none", () => {
		const { heard } = WEB_FRAME_CALLS.answer;
		const bytes = new Uint8Array([1, 2]);
		expect(heard([{ id: 1, bytes, more: 1 }])).toEqual([{ id: 1, bytes }]);
		expect(heard([{ id: 1, error: "gone" }])).toEqual([
			{ id: 1, error: "gone" },
		]);
		for (const wrong of [undefined, { bytes }, { id: 1 }, { id: 1, bytes: "" }])
			expect(() => heard([wrong])).toThrow("nothing was done");
	});
});
