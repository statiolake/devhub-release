/**
 * `Cmd+Q Shift+,` opens Settings, and closes it when Settings is in front.
 *
 * Before this the window had no keyboard way out at all: nothing in the menu
 * bar carries an accelerator (see `menu.ts`), no `role: "close"` item exists so
 * macOS's own `Cmd+W` does nothing, and the chord only ever showed and focused.
 * One chord, one command — the key that puts the window on screen is the key
 * that puts it away.
 */

import { describe, expect, it, vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import { eachWithNoWindow, FakeWindow } from "./pageWindow.testKit.js";
import { aPalette } from "../../model/themes/catalog.testKit.js";

vi.mock("../electron.js", async () => import("./pageWindow.testKit.js"));

const { installSettingsWindow, openSettingsWindow, settingsWindow } =
	await import("./settingsWindow.js");

installSettingsWindow(
	fakeOf<Parameters<typeof installSettingsWindow>[0]>("SettingsHost", {
		preloadPath: "/preload.js",
		themes: undefined,
		trust: undefined,
		secrets: undefined,
		extensions: undefined,
		claudeApiKeyState: undefined,
		readApiKeyAgain: undefined,
	}),
);

eachWithNoWindow();

describe("the Settings chord", () => {
	it("makes the window the first time", () => {
		openSettingsWindow();
		expect(FakeWindow.made).toHaveLength(1);
		expect(FakeWindow.made[0].destroyed).toBe(false);
	});

	it("brings a window that is open but behind to the front", () => {
		openSettingsWindow();
		const window = FakeWindow.made[0];
		window.focused = false;

		openSettingsWindow();
		expect(FakeWindow.made).toHaveLength(1);
		expect(window.show).toHaveBeenCalledTimes(1);
		expect(window.focus).toHaveBeenCalledTimes(1);
		expect(window.destroyed).toBe(false);
	});

	it("closes the window when the window is the one in front", () => {
		openSettingsWindow();
		const window = FakeWindow.made[0];
		window.focused = true;

		openSettingsWindow();
		expect(window.destroyed).toBe(true);
		expect(settingsWindow.isFocused()).toBe(false);
	});

	it("opens a fresh one after that, rather than nothing", () => {
		openSettingsWindow();
		FakeWindow.made[0].focused = true;
		openSettingsWindow();

		openSettingsWindow();
		expect(FakeWindow.made).toHaveLength(2);
		expect(FakeWindow.made[1].destroyed).toBe(false);
	});
});

describe("the Settings window and the theme", () => {
	it("wears a new theme on its ground", () => {
		openSettingsWindow();
		settingsWindow.applyPalette(aPalette({ chrome: "#123456" }));
		const [window] = FakeWindow.made;
		expect(window.setBackgroundColor).toHaveBeenCalledWith("#123456");
	});
});
