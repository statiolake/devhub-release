/**
 * What a browser tab's page is given (`pagePolicy.ts`), and how a page's
 * popup opens. The rules that need a real page — its view laid and
 * hidden, its keys, its debugger and screenshots — are held under Electron
 * (`test/browser/browser-under-electron.mjs`).
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const { guestPreferences, popupDisposition, popupWindowOptions } = await import(
	"./pagePolicy.js"
);

describe("a tab's page", () => {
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

describe("a page's popup", () => {
	it("opens a window of its own when it has features, and a tab otherwise", () => {
		expect(popupDisposition({ disposition: "new-window" })).toBe("window");
		expect(popupDisposition({ disposition: "foreground-tab" })).toBe(
			"foreground",
		);
		expect(popupDisposition({ disposition: "default" })).toBe("foreground");
		expect(popupDisposition({ disposition: "other" })).toBe("foreground");
		expect(popupDisposition({ disposition: "background-tab" })).toBe(
			"background",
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
