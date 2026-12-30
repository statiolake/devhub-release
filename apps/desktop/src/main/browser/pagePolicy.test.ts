/**
 * What needs a real page of these rules (its view laid and hidden, its keys,
 * its debugger and screenshots) is held under Electron
 * (`test/browser/browser-under-electron.mjs`).
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const { guestPreferences, popupDisposition, popupWindowOptions } = await import(
	"./pagePolicy.js"
);

const PRELOAD = "/out/preload/tabPage.js";

describe("a tab's page", () => {
	it("is sandboxed, isolated, without Node, with DevHub's tab preload alone", () => {
		expect(guestPreferences(PRELOAD)).toMatchObject({
			preload: PRELOAD,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInSubFrames: false,
			nodeIntegrationInWorker: false,
			webSecurity: true,
			webviewTag: false,
		});
	});

	it("never takes the keyboard by navigating", () => {
		expect(guestPreferences(PRELOAD).focusOnNavigation).toBe(false);
	});

	it("follows the platform's power saving until an Agent holds the page", () => {
		expect(guestPreferences(PRELOAD).backgroundThrottling).toBeUndefined();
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
			popupWindowOptions(
				parent,
				"width=480,height=640",
				false,
				guestPreferences(PRELOAD),
			),
		).toMatchObject({
			width: 480,
			height: 640,
			parent,
			show: true,
			webPreferences: guestPreferences(PRELOAD),
		});
		expect(
			popupWindowOptions(
				undefined,
				"width=20,height=99999",
				false,
				guestPreferences(PRELOAD),
			),
		).toMatchObject({
			width: 200,
			height: 1600,
		});
		expect(
			popupWindowOptions(undefined, "", false, guestPreferences(PRELOAD)),
		).toMatchObject({
			width: 600,
			height: 700,
		});
	});

	it("is not shown by itself when an Agent's act opened it: a window shown is a window focused", () => {
		expect(
			popupWindowOptions(undefined, "", true, guestPreferences(PRELOAD)),
		).toMatchObject({
			show: false,
		});
	});
});
