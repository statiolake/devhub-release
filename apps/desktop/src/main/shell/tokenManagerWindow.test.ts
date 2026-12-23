/**
 * The Token Manager window: made once, brought forward, put away by the same
 * command when it is in front, and what its page may ask of main.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { TOKEN_MANAGER_CALLS } from "../../ipc/tokenManager.js";
import { fixtureReport } from "../cli/tell/tokens.testKit.js";

class FakeWindow {
	static made: FakeWindow[] = [];
	destroyed = false;
	focused = false;
	shown = 0;
	focuses = 0;
	closes = 0;
	readonly isMinimized = (): boolean => false;
	url = "";
	readonly options: Electron.BrowserWindowConstructorOptions;
	readonly webContents = {
		send: vi.fn(),
		isDestroyed: () => false,
		on: vi.fn(),
		once: vi.fn(),
		getURL: () => "",
	};
	private readonly handlers = new Map<string, () => void>();

	constructor(options: Electron.BrowserWindowConstructorOptions) {
		this.options = options;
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
	loadURL(url: string): Promise<void> {
		this.url = url;
		return Promise.resolve();
	}
	on(event: string, handler: () => void): void {
		this.handlers.set(event, handler);
	}
	once(event: string, handler: () => void): void {
		this.handlers.set(event, handler);
	}
}

/** An event from the page itself, as the IPC guard admits one (`pageIpc.ts`). */
const pageFrame = { url: "devhub-app://shell/token-manager.html" };
const pageEvent = {
	sender: { session: "default-session", mainFrame: pageFrame },
	senderFrame: pageFrame,
};

const handlers = new Map<
	string,
	(event: unknown, ...args: unknown[]) => unknown
>();
const showMessageBox = vi.fn();
const writeText = vi.fn((_text: string) => Promise.resolve());

vi.mock("../electron.js", async () => ({
	electron: {
		BrowserWindow: FakeWindow,
		screen: (await import("./displays.testKit.js")).screen,
		ipcMain: {
			handle: (
				channel: string,
				handler: (event: unknown, ...args: unknown[]) => unknown,
			) => {
				handlers.set(channel, handler);
			},
		},
		// DevHub's pages are in the default session (`pageIpc.ts`).
		session: { defaultSession: "default-session" },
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

const call = (channel: string, ...args: unknown[]) =>
	handlers.get(channel)!(pageEvent, ...args);

beforeEach(() => {
	FakeWindow.made.find((one) => !one.destroyed)?.close();
	FakeWindow.made = [];
	vi.clearAllMocks();
});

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
		expect(FakeWindow.made[0]!.focuses).toBe(1);
	});

	it("closes it when it is the window in front, and makes a fresh one after", () => {
		openTokenManagerWindow();
		FakeWindow.made[0]!.focused = true;
		expect(tokenManagerWindow.isFocused()).toBe(true);
		openTokenManagerWindow();
		expect(FakeWindow.made[0]!.closes).toBe(1);
		openTokenManagerWindow();
		expect(FakeWindow.made).toHaveLength(2);
	});

	it("wears a new theme on its ground", () => {
		openTokenManagerWindow();
		tokenManagerWindow.applyPalette({ chrome: "#123456" } as never);
		const [window] = FakeWindow.made;
		expect(window!.setBackgroundColor).toHaveBeenCalledWith("#123456");
	});

	it("closes itself when its page asks", () => {
		openTokenManagerWindow();
		void call(TOKEN_MANAGER_CALLS.close.channel);
		expect(FakeWindow.made[0]!.closes).toBe(1);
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
