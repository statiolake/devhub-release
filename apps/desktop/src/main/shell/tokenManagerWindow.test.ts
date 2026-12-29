/**
 * The Token Manager window: made once, brought forward, put away by the same
 * command when it is in front, and what its page may ask of main.
 */

import { describe, expect, it, vi } from "vitest";
import { TOKEN_MANAGER_CALLS } from "../../ipc/tokenManager.js";
import { fixtureReport } from "../cli/tell/tokens.testKit.js";
import {
	aPage,
	eachWithNoWindow,
	FakeWindow,
	windowIpc,
} from "./pageWindow.testKit.js";
import { aPalette } from "../../model/themes/catalog.testKit.js";

const showMessageBox = vi.fn();
const writeText = vi.fn((_text: string) => Promise.resolve());

vi.mock("../electron.js", async () => ({
	electron: {
		...(await import("./pageWindow.testKit.js")).electron,
		dialog: { showMessageBox },
		clipboard: { writeText },
	},
}));

const {
	installTokenManagerWindow,
	openTokenManagerWindow,
	tokenManagerWindow,
} = await import("./tokenManagerWindow.js");

const host = {
	preloadPath: "/preload/tokenManager.js",
	tokens: vi.fn(() => Promise.resolve(fixtureReport())),
};
installTokenManagerWindow(host);

const page = aPage("devhub-app://shell/token-manager.html");
const call = (channel: string, ...args: unknown[]) =>
	windowIpc.ask(page, { channel }, ...args);

eachWithNoWindow();

describe("opening the Token Manager", () => {
	it("makes its own window, with its own page and preload", () => {
		openTokenManagerWindow();
		expect(FakeWindow.made).toHaveLength(1);
		const [window] = FakeWindow.made;
		expect(window!.url).toBe("devhub-app://shell/token-manager.html");
		expect(window!.options.title).toBe("DevHub Token Manager");
		expect(window!.options.webPreferences?.preload).toBe(
			"/preload/tokenManager.js",
		);
	});

	it("brings an open one forward rather than making a second", () => {
		openTokenManagerWindow();
		openTokenManagerWindow();
		expect(FakeWindow.made).toHaveLength(1);
		expect(FakeWindow.made[0]!.focus).toHaveBeenCalledTimes(1);
	});

	it("closes it when it is the window in front, and makes a fresh one after", () => {
		openTokenManagerWindow();
		FakeWindow.made[0]!.focused = true;
		expect(tokenManagerWindow.isFocused()).toBe(true);
		openTokenManagerWindow();
		expect(FakeWindow.made[0]!.destroyed).toBe(true);
		openTokenManagerWindow();
		expect(FakeWindow.made).toHaveLength(2);
	});

	it("wears a new theme on its ground", () => {
		openTokenManagerWindow();
		tokenManagerWindow.applyPalette(aPalette({ chrome: "#123456" }));
		const [window] = FakeWindow.made;
		expect(window!.setBackgroundColor).toHaveBeenCalledWith("#123456");
	});

	it("closes itself when its page asks", () => {
		openTokenManagerWindow();
		void call(TOKEN_MANAGER_CALLS.close.channel);
		expect(FakeWindow.made[0]!.destroyed).toBe(true);
	});
});

describe("what the Token Manager's page may ask", () => {
	it("answers a token report for a query it checked, and copies it as the CLI's table", async () => {
		await expect(
			call(TOKEN_MANAGER_CALLS.tokens.channel, {
				range: "forever",
				by: "agent",
			}),
		).rejects.toThrow("is not one of");
		await expect(
			call(TOKEN_MANAGER_CALLS.tokens.channel, {
				range: "custom",
				by: "task",
				from: 5,
				to: "soon",
			}),
		).rejects.toThrow("query.to is not a number");
		await call(TOKEN_MANAGER_CALLS.tokens.channel, {
			range: "custom",
			by: "task",
			from: 5,
		});
		expect(host.tokens).toHaveBeenLastCalledWith({
			range: "custom",
			by: "task",
			from: 5,
		});
		await call(
			TOKEN_MANAGER_CALLS.copyTokens.channel,
			{ range: "window5h", by: "agent" },
			"weighted",
		);
		const [text] = writeText.mock.calls[0] as [string];
		expect(text).toMatch(/est\. cost/u);
		expect(text).toContain("Builder");
	});
});
