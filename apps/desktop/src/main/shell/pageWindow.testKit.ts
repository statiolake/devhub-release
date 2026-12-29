/** Electron as a window with a page of its own meets it (`pageWindow.ts`), and the page's calls. */

import { EventEmitter } from "node:events";
import { beforeEach, vi } from "vitest";
import { heardIpc } from "../pageIpc.testKit.js";
import { screen } from "./displays.testKit.js";

/** The session DevHub's pages are in (`pageIpc.ts`). */
const defaultSession = {};

/** A page of DevHub's at `url`: what its window and the IPC guard ask of it. */
export function aPage(url = "") {
	const mainFrame = { url };
	return Object.assign(new EventEmitter(), {
		session: defaultSession,
		mainFrame,
		send: vi.fn(),
		isDestroyed: () => false,
		getURL: () => mainFrame.url,
	});
}

export class FakeWindow extends EventEmitter {
	static made: FakeWindow[] = [];
	destroyed = false;
	focused = false;
	minimized = false;
	bounds = { x: 0, y: 0, width: 600, height: 400 };
	readonly webContents = aPage();
	readonly show = vi.fn();
	readonly focus = vi.fn();
	readonly restore = vi.fn();
	readonly setBackgroundColor = vi.fn();
	constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
		super();
		FakeWindow.made.push(this);
	}
	readonly isDestroyed = () => this.destroyed;
	readonly isFocused = () => this.focused;
	readonly isMinimized = () => this.minimized;
	readonly getNormalBounds = () => this.bounds;
	readonly isFullScreen = () => false;
	readonly isMaximized = () => false;
	get url(): string {
		return this.webContents.getURL();
	}
	loadURL(url: string): Promise<void> {
		this.webContents.mainFrame.url = url;
		return Promise.resolve();
	}
	close(): void {
		this.emit("close");
		this.destroyed = true;
		this.emit("closed");
	}
	/** Drawn, then put where it is by the person. */
	movedTo(bounds: Electron.Rectangle): void {
		this.emit("show");
		this.bounds = bounds;
		this.emit("move");
	}
}

export const windowIpc = heardIpc();

/** For a test's fake `electron`. */
export const electron = {
	BrowserWindow: FakeWindow,
	screen,
	session: { defaultSession },
	ipcMain: windowIpc.ipc,
};

/** Every case starts from no window, which is where the app starts, for the file that calls this. */
export function eachWithNoWindow(): void {
	beforeEach(() => {
		FakeWindow.made.find((one) => !one.destroyed)?.close();
		FakeWindow.made = [];
		vi.clearAllMocks();
	});
}
