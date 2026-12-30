import { describe, expect, it, vi } from "vitest";
import { settingsHostOf } from "./settingsWindow.testKit.js";
import { eachWithNoWindow, FakeWindow } from "./pageWindow.testKit.js";

vi.mock("../electron.js", async () => import("./pageWindow.testKit.js"));

const { installSettingsWindow, openSettingsWindow } = await import(
	"./settingsWindow.js"
);

installSettingsWindow(settingsHostOf({}));

eachWithNoWindow();

describe("the Settings chord", () => {
	it("opens the window, and puts it away when it is in front", () => {
		openSettingsWindow();
		const [window] = FakeWindow.made;
		expect(window!.destroyed).toBe(false);
		window!.focused = true;
		openSettingsWindow();
		expect(window!.destroyed).toBe(true);
	});
});
