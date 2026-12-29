/** Each window's own page is told whether that window is the key one. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { WINDOW_KEY_CALLS } from "../../ipc/page.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { PageAnswers } from "../pageIpc.js";

const CHANNEL = WINDOW_KEY_CALLS.onWindowKey.channel;

class FakeWindow {
	focused = false;
	destroyed = false;
	readonly webContents = {
		send: vi.fn(),
		on: vi.fn(),
		once: vi.fn(),
		isDestroyed: () => this.destroyed,
	};
	isFocused = () => this.focused;
	isDestroyed = () => this.destroyed;
}

const windows: FakeWindow[] = [];
const heard = new Map<string, (event: unknown, window: FakeWindow) => void>();

vi.mock("../electron.js", () => ({
	electron: {
		BrowserWindow: {
			fromWebContents: (page: unknown) =>
				windows.find((one) => one.webContents === page) ?? null,
		},
		app: {
			on: (name: string, listener: (event: unknown, w: FakeWindow) => void) =>
				heard.set(name, listener),
		},
	},
}));

const { tellWindowKey } = await import("./windowKey.js");

const asked = new Map<string, (event: unknown) => void>();
let main: FakeWindow;
let settings: FakeWindow;

beforeEach(() => {
	heard.clear();
	asked.clear();
	main = new FakeWindow();
	settings = new FakeWindow();
	windows.splice(0, windows.length, main, settings);
	tellWindowKey(
		fakeOf<PageAnswers>("PageAnswers", {
			handle: vi.fn(),
			on: (channel: string, listener: (event: unknown) => void) =>
				asked.set(channel, listener),
		}),
	);
});

describe("whether a window is the key one", () => {
	it("is answered of the asking page's own window as it begins to listen", () => {
		settings.focused = true;
		for (const { webContents } of windows)
			asked.get(CHANNEL)!({ sender: webContents });
		expect(main.webContents.send.mock.calls).toEqual([[CHANNEL, false]]);
		expect(settings.webContents.send.mock.calls).toEqual([[CHANNEL, true]]);
	});

	it("is told to the page of the window that gained or lost the keys, and no other", async () => {
		main.focused = true;
		for (const { webContents } of windows) {
			asked.get(CHANNEL)!({ sender: webContents });
			webContents.send.mockClear();
		}
		heard.get("browser-window-blur")!({}, main);
		await Promise.resolve();
		expect(settings.webContents.send).not.toHaveBeenCalled();
		heard.get("browser-window-focus")!({}, settings);
		await Promise.resolve();
		expect(main.webContents.send.mock.calls).toEqual([[CHANNEL, false]]);
		expect(settings.webContents.send.mock.calls).toEqual([[CHANNEL, true]]);
	});

	it("is told to no window that is gone", async () => {
		settings.focused = true;
		asked.get(CHANNEL)!({ sender: settings.webContents });
		settings.webContents.send.mockClear();
		settings.destroyed = true;
		heard.get("browser-window-blur")!({}, settings);
		await Promise.resolve();
		expect(settings.webContents.send).not.toHaveBeenCalled();
	});
});
