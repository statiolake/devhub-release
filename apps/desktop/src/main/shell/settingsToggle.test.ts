/**
 * `Cmd+Q Shift+,` opens Settings, and closes it when Settings is in front.
 *
 * Before this the window had no keyboard way out at all: nothing in the menu
 * bar carries an accelerator (see `menu.ts`), no `role: "close"` item exists so
 * macOS's own `Cmd+W` does nothing, and the chord only ever showed and focused.
 * One chord, one command — the key that puts the window on screen is the key
 * that puts it away.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";

class FakeWindow {
	static made: FakeWindow[] = [];
	destroyed = false;
	focused = false;
	shown = 0;
	focuses = 0;
	closes = 0;
	readonly isMinimized = (): boolean => false;
	readonly webContents = {
		send: vi.fn(),
		isDestroyed: () => false,
		on: vi.fn(),
		once: vi.fn(),
		getURL: () => "",
	};
	private readonly handlers = new Map<string, () => void>();

	constructor() {
		FakeWindow.made.push(this);
	}
	isDestroyed(): boolean {
		return this.destroyed;
	}
	isFocused(): boolean {
		return this.focused;
	}
	show(): void {
		this.shown += 1;
	}
	focus(): void {
		this.focuses += 1;
	}
	close(): void {
		this.closes += 1;
		this.destroyed = true;
		this.handlers.get("closed")?.();
	}
	setBackgroundColor = vi.fn();
	loadURL(): Promise<void> {
		return Promise.resolve();
	}
	on(event: string, handler: () => void): void {
		this.handlers.set(event, handler);
	}
	once(event: string, handler: () => void): void {
		this.handlers.set(event, handler);
	}
}

vi.mock("../electron.js", async () => ({
	electron: {
		BrowserWindow: FakeWindow,
		screen: (await import("./displays.testKit.js")).screen,
		ipcMain: { handle: () => undefined, on: () => undefined },
	},
}));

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

beforeEach(() => {
	// Every case starts from no window, which is where the app starts.
	const open = FakeWindow.made.find((one) => !one.destroyed);
	open?.close();
	FakeWindow.made = [];
});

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
		expect(window.shown).toBe(1);
		expect(window.focuses).toBe(1);
		expect(window.closes).toBe(0);
	});

	it("closes the window when the window is the one in front", () => {
		openSettingsWindow();
		const window = FakeWindow.made[0];
		window.focused = true;

		openSettingsWindow();
		expect(window.closes).toBe(1);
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
		settingsWindow.applyPalette({ chrome: "#123456" } as never);
		const [window] = FakeWindow.made;
		expect(window.setBackgroundColor).toHaveBeenCalledWith("#123456");
	});
});
