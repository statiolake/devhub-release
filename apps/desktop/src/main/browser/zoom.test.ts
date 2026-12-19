import { describe, expect, it } from "vitest";
import { nextBrowserZoom, readKeptZoom, zoomSite } from "./zoom.js";

describe("a page's zoom in DevHub's browser", () => {
	it("steps along Chrome's ladder, clamped at its ends, and resets to 1", () => {
		expect(nextBrowserZoom(1, "in")).toBe(1.1);
		expect(nextBrowserZoom(1.1, "in")).toBe(1.25);
		expect(nextBrowserZoom(1, "out")).toBe(0.9);
		expect(nextBrowserZoom(5, "in")).toBe(5);
		expect(nextBrowserZoom(0.25, "out")).toBe(0.25);
		expect(nextBrowserZoom(1.75, "reset")).toBe(1);
		// A factor off the ladder goes to the next one on it.
		expect(nextBrowserZoom(1.2, "in")).toBe(1.25);
		expect(nextBrowserZoom(1.2, "out")).toBe(1.1);
	});

	it("keeps a zoom per host, without the port, for http(s) pages only", () => {
		expect(zoomSite("https://github.com/a/b")).toBe("github.com");
		expect(zoomSite("http://127.0.0.1:8080/x")).toBe("127.0.0.1");
		expect(zoomSite("about:blank")).toBeUndefined();
		expect(zoomSite("data:text/html,x")).toBeUndefined();
		expect(zoomSite("not a url")).toBeUndefined();
	});

	it("reads back only factors on the ladder, never 1, per Workspace and site", () => {
		expect(
			readKeptZoom({
				wA: { "github.com": 1.25, "a.test": 1, "b.test": 1.3, "c.test": "2" },
				wB: { "a.test": 1 },
				wC: "nonsense",
			}),
		).toEqual({ wA: { "github.com": 1.25 } });
		expect(readKeptZoom(undefined)).toEqual({});
	});
});
