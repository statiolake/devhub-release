/**
 * A window of its own with one page of DevHub's in it: Settings, the Task
 * Manager, the Token Manager (`docs/window-and-pages.md`). Each is one of a
 * kind, and says here what is its own; what it answers its page is its own
 * file's. The rest is the same for every one, and is here.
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
import { PAGE_CONFINES } from "../pageConfines.js";
import { toFront } from "../onWindowSeen.js";
import type { Size } from "../../model/geometry.js";

export interface PageWindowKind extends Size {
	/** Its page's entry (`<page>.html`), and what the log calls it. */
	readonly page: string;
	readonly title: string;
	/** What the Task Manager calls its page's process. */
	readonly label: string;
	readonly minWidth: number;
	readonly minHeight: number;
	/** Its page starts to load, the first time or again. */
	readonly loading?: () => void;
	readonly focused?: () => void;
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

	isFocused(): boolean {
		return this.#open()?.isFocused() === true;
	}

	/**
	 * What its command does. It is closed when it is in front, and not merely when
	 * it is open: with another window in front this is somebody asking for it, and
	 * closing the window they cannot see would look like nothing at all.
	 */
	toggle(preloadPath: string): void {
		if (this.isFocused()) this.close();
		else this.show(preloadPath);
	}

	/**
	 * Its page is opened at `fragment` where the window is made, and stays where
	 * it is in one that is open.
	 */
	show(preloadPath: string, fragment?: string): void {
		const window = this.#open();
		if (window === undefined) {
			this.#make(preloadPath, fragment);
			return;
		}
		toFront(window);
	}

	close(): void {
		this.#open()?.close();
	}

	/**
	 * Close it, and wait until its page has let it (what it saves first is its
	 * own).
	 */
	async closed(): Promise<void> {
		const window = this.#open();
		if (window === undefined) return;
		const gone = new Promise<void>((resolve) => {
			window.once("closed", () => resolve());
		});
		window.close();
		await gone;
	}

	/** Closed at once: its page is not asked. */
	end(): void {
		this.#open()?.destroy();
	}

	tell<T>(push: Pushed<T>, payload: NoInfer<T>): void {
		this.contents()?.send(push.channel, payload);
	}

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
			// The ground the page paints (`windowBackground.css`), so a reload or a
			// resize the page has not caught up with shows the theme's colour rather
			// than Electron's white.
			backgroundColor: shellThemeIfInstalled()?.palette().chrome,
			show: false,
			webPreferences: {
				preload: preloadPath,
				...PAGE_CONFINES,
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

/** Every kind DevHub has, open or not. */
export function pageWindows(): readonly PageWindow[] {
	return kinds;
}
