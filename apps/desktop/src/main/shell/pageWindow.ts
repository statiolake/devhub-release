/**
 * A window of its own with one page of DevHub's in it: Settings, the Task
 * Manager, the Token Manager (`docs/window-and-pages.md`). Each is one of a
 * kind, with its own entry and preload, and says here what is its own: its
 * page, its names, its size, and what goes with its page. What it answers its
 * page is its own file's.
 *
 * The rest is the same for every one:
 *
 * - its command opens it, brings it forward when it is behind, and closes it
 *   when it is the window in front (`toggle`);
 * - it opens where it last was in this run (`windowPlace.ts`);
 * - it appears with its page's first paint, wears the theme and follows it;
 * - its page is loaded again when its renderer goes, which is said
 *   (`pageRecovery.ts`).
 */

import { electron } from "../electron.js";
import type { Pushed } from "../../ipc/calls.js";
import type { ShellPalette } from "../../model/palette.js";
import { appearWithFirstPaint } from "./firstPaint.js";
import { isQuitting } from "./lifecycle.js";
import { menuBarOptions } from "./menuBar.js";
import { supervisePage } from "./pageRecovery.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { WindowPlace } from "./windowPlace.js";

export interface PageWindowKind {
	/** Its page's entry (`<page>.html`), and what the log calls it. */
	readonly page: string;
	/** The window's title (`WINDOW_TITLES`). */
	readonly title: string;
	/** What the Task Manager calls its page's process. */
	readonly label: string;
	readonly width: number;
	readonly height: number;
	readonly minWidth: number;
	readonly minHeight: number;
	/** Its page starts loading, the first time or again. */
	readonly loading?: () => void;
	/** The person came to the window. */
	readonly focused?: () => void;
	/** The window is closed. */
	readonly closed?: () => void;
}

const kinds: PageWindow[] = [];

export class PageWindow {
	readonly #kind: PageWindowKind;
	#window: Electron.BrowserWindow | undefined;
	readonly #place: WindowPlace;

	/** One for each kind, as its file is loaded. */
	constructor(kind: PageWindowKind) {
		this.#kind = kind;
		this.#place = new WindowPlace(kind);
		kinds.push(this);
	}

	get label(): string {
		return this.#kind.label;
	}

	#open(): Electron.BrowserWindow | undefined {
		return this.#window?.isDestroyed() === false ? this.#window : undefined;
	}

	/** Its page, while it is open. */
	contents(): Electron.WebContents | undefined {
		return this.#open()?.webContents;
	}

	/** Whether it is the window with the keys. */
	isFocused(): boolean {
		return this.#open()?.isFocused() === true;
	}

	/**
	 * What its command does. In front it is closed, and not merely when it is
	 * open: with another window in front this is somebody asking for it, and
	 * closing the window they cannot see would look like nothing at all.
	 */
	toggle(preloadPath: string): void {
		if (this.isFocused()) this.close();
		else this.show(preloadPath);
	}

	/** Bring it forward, or make it, its page opened at `fragment`. */
	show(preloadPath: string, fragment?: string): void {
		const window = this.#open();
		if (window === undefined) {
			this.#make(preloadPath, fragment);
			return;
		}
		if (window.isMinimized()) window.restore();
		window.show();
		window.focus();
	}

	close(): void {
		this.#open()?.close();
	}

	/** Close it, and wait until its page has let it (what it saves first is its own). */
	async closed(): Promise<void> {
		const window = this.#open();
		if (window === undefined) return;
		const gone = new Promise<void>((resolve) => {
			window.once("closed", () => resolve());
		});
		window.close();
		await gone;
	}

	/** Gone at once, whatever its page would do first. */
	end(): void {
		this.#open()?.destroy();
	}

	/** Tell its page something, while it is open. */
	tell<T>(push: Pushed<T>, payload: NoInfer<T>): void {
		this.contents()?.send(push.channel, payload);
	}

	/** The theme changed: the window's ground follows. */
	applyPalette(palette: ShellPalette): void {
		this.#open()?.setBackgroundColor(palette.chrome);
	}

	#make(preloadPath: string, fragment: string | undefined): void {
		const { page, title, minWidth, minHeight } = this.#kind;
		const window = new electron.BrowserWindow({
			...this.#place.opening(),
			minWidth,
			minHeight,
			title,
			titleBarStyle: "hiddenInset",
			...menuBarOptions(),
			// The ground the page paints (`windowBackground.css`), so a reload or
			// a resize the page has not caught up with shows the theme's colour
			// rather than Electron's white.
			backgroundColor: shellThemeIfInstalled()?.palette().chrome,
			show: false,
			webPreferences: {
				preload: preloadPath,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
			},
		});
		this.#window = window;
		void window.loadURL(
			`${SHELL_ORIGIN}/${page}.html${fragment === undefined ? "" : `#${fragment}`}`,
		);
		supervisePage(window.webContents, page, isQuitting);
		appearWithFirstPaint(window);
		this.#place.follow(window);
		window.webContents.on("did-start-loading", () => {
			this.#kind.loading?.();
		});
		window.on("focus", () => {
			this.#kind.focused?.();
		});
		window.on("closed", () => {
			this.#window = undefined;
			this.#kind.closed?.();
		});
	}
}

/** Every such window, open or not. */
export function pageWindows(): readonly PageWindow[] {
	return kinds;
}
