/**
 * The rules for a browser tab's `<webview>` (`webviews.ts`): what its guest
 * is given whatever its element asked for, what is refused, and how a
 * page's popup opens. The rules that need a real guest — never moved,
 * never `display: none`, its keys, its debugger and screenshots — are held
 * under Electron (`test/browser/browser-under-electron.mjs`).
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const {
	attachRefusal,
	guardWebviews,
	guestPreferences,
	popupDisposition,
	popupWindowOptions,
} = await import("./webviews.js");

const ours = (partition: string) => partition === "persist:devhub-browser-1";

describe("a tab's guest", () => {
	it("is sandboxed, isolated, without Node, with no preload", () => {
		expect(guestPreferences().preload).toBeUndefined();
		expect(guestPreferences()).toMatchObject({
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInSubFrames: false,
			nodeIntegrationInWorker: false,
			webSecurity: true,
			webviewTag: false,
		});
	});

	/**
	 * Electron focuses a web contents on every navigation unless told not
	 * to, which bypasses the document's focus rules: an Agent driving a tab
	 * would take the keys from the terminal the person types in.
	 */
	it("never takes the keyboard by navigating", () => {
		expect(guestPreferences().focusOnNavigation).toBe(false);
	});

	// Throttled as the platform does it until an Agent holds the page:
	// `agentHold.ts` lifts it then, and only then.
	it("follows the platform's power saving until an Agent holds the page", () => {
		expect(guestPreferences().backgroundThrottling).toBeUndefined();
	});
});

describe("attaching a webview", () => {
	it("is allowed in a browser's partition with nothing else asked", () => {
		expect(
			attachRefusal({}, { partition: "persist:devhub-browser-1" }, ours),
		).toBeUndefined();
		expect(
			attachRefusal(
				{ preload: "" },
				{ partition: "persist:devhub-browser-1", src: "about:blank" },
				ours,
			),
		).toBeUndefined();
	});

	it.each([
		[{}, { partition: "persist:other" }, "partition"],
		[{}, { partition: "" }, "partition"],
		[
			{},
			{ partition: "persist:devhub-browser-1", src: "https://x.test/" },
			"loaded by DevHub",
		],
		[
			{ nodeIntegration: true },
			{ partition: "persist:devhub-browser-1" },
			"Node",
		],
		[
			{ nodeIntegrationInSubFrames: true },
			{ partition: "persist:devhub-browser-1" },
			"Node",
		],
		[
			{ preload: "/tmp/evil.js" },
			{ partition: "persist:devhub-browser-1" },
			"preload",
		],
	] as const)("is refused for %o %o (%s)", (asked, params, why) => {
		expect(
			attachRefusal(asked as Electron.WebPreferences, { ...params }, ours),
		).toContain(why);
	});

	it("gives the guest DevHub's preferences, whatever the element asked", () => {
		const host = new EventEmitter();
		guardWebviews(host as unknown as Electron.WebContents, ours);
		const preferences: Record<string, unknown> = {
			plugins: true,
			experimentalFeatures: true,
		};
		const params: Record<string, string> = {
			partition: "persist:devhub-browser-1",
			src: "about:blank",
		};
		const event = { preventDefault: vi.fn() };
		host.emit("will-attach-webview", event, preferences, params);
		expect(event.preventDefault).not.toHaveBeenCalled();
		expect(preferences).toEqual({
			...guestPreferences(),
			partition: "persist:devhub-browser-1",
		});
		// The one `src` a tab's element may carry, kept: a webview makes its
		// guest, and says it is there (its first `dom-ready`), only once it
		// has loaded one.
		expect(params["src"]).toBe("about:blank");
	});

	it("refuses one that asks for more, and says so", () => {
		const host = new EventEmitter();
		guardWebviews(host as unknown as Electron.WebContents, ours);
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const event = { preventDefault: vi.fn() };
		host.emit(
			"will-attach-webview",
			event,
			{ nodeIntegration: true },
			{ partition: "persist:devhub-browser-1" },
		);
		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("a webview was refused"),
		);
		error.mockRestore();
	});
});

describe("a page's popup", () => {
	it("opens a window of its own when it has features, and a tab otherwise", () => {
		expect(popupDisposition({ disposition: "new-window" })).toBe("window");
		expect(popupDisposition({ disposition: "foreground-tab" })).toBe("tab");
		expect(popupDisposition({ disposition: "default" })).toBe("tab");
		expect(popupDisposition({ disposition: "other" })).toBe("tab");
		expect(popupDisposition({ disposition: "background-tab" })).toBe(
			"background-tab",
		);
	});

	it("is the size its features ask, within bounds, over DevHub's window", () => {
		const parent = {} as Electron.BaseWindow;
		expect(
			popupWindowOptions(parent, "width=480,height=640", false),
		).toMatchObject({
			width: 480,
			height: 640,
			parent,
			show: true,
			webPreferences: guestPreferences(),
		});
		expect(
			popupWindowOptions(undefined, "width=20,height=99999", false),
		).toMatchObject({
			width: 200,
			height: 1600,
		});
		expect(popupWindowOptions(undefined, "", false)).toMatchObject({
			width: 600,
			height: 700,
		});
	});

	it("is not shown by itself when an Agent's act opened it: a window shown is a window focused (#335)", () => {
		expect(popupWindowOptions(undefined, "", true)).toMatchObject({
			show: false,
		});
	});
});
