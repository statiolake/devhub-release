/**
 * Where a window opens: where it was, or as large as it is made the first
 * time (`docs/window-and-pages.md`). The one rule for every window of
 * DevHub's: the main window's place outlives a run (`mainWindowPlace.ts`), a
 * page window's lasts for it (`pageWindow.ts`).
 *
 * A place is one value: the window's own rectangle, whether it filled its
 * display (maximised, or in full screen), and the area of the display it was
 * on. While that display is there the window opens exactly where the person
 * left it, partly off its edge too. With it gone, or changed, it opens whole
 * on the nearest one.
 */

import { electron } from "../electron.js";

export interface PlacedWindow {
	/** Its rectangle while it fills nothing, which it goes back to. */
	readonly bounds: Electron.Rectangle;
	/** What windows may cover of the display it was on. */
	readonly area: Electron.Rectangle;
	readonly fills: "nothing" | "area" | "screen";
}

/** What says that a window moved, or began or ceased to fill its display. */
const MOVES = [
	"move",
	"resize",
	"maximize",
	"unmaximize",
	"enter-full-screen",
	"leave-full-screen",
] as const;

/**
 * How long after the last of them a window is where it went. In between its
 * rectangle may be the display's before the window says that it fills it: the
 * window manager's two words for one act.
 */
const WINDOW_LANDS_MS = 500;

export class WindowPlace {
	readonly #first: Electron.Size;
	readonly #moved: (placed: PlacedWindow) => void;
	#placed: PlacedWindow | undefined;
	/** Its rectangle when it last filled nothing. */
	#own: Electron.Rectangle | undefined;

	/**
	 * `first`: its size when it has been nowhere. `placed`: where it was in an
	 * earlier run. `moved`: told each new place.
	 */
	constructor(
		first: Electron.Size,
		placed?: PlacedWindow,
		moved: (placed: PlacedWindow) => void = () => undefined,
	) {
		this.#first = first;
		this.#placed = placed;
		this.#moved = moved;
	}

	/** The rectangle to make the window with: its size alone, and it opens where a new window does. */
	opening(): Electron.Size | Electron.Rectangle {
		if (this.#placed === undefined)
			return within(this.#first, electron.screen.getPrimaryDisplay().workArea);
		const { bounds, area } = this.#placed;
		const now = areaOf(bounds);
		if (same(now, area)) return bounds;
		const { width, height } = within(bounds, now);
		return {
			x: clamp(bounds.x, now.x, now.x + now.width - width),
			y: clamp(bounds.y, now.y, now.y + now.height - height),
			width,
			height,
		};
	}

	/**
	 * `window`, made at `opening()`, fills its display again as it appears, and
	 * is followed from then on. Not before: filling a display shows a window
	 * (`maximize`), and when it is shown is its page's to say (`firstPaint.ts`).
	 */
	follow(window: Electron.BrowserWindow): void {
		let settling: ReturnType<typeof setTimeout> | undefined;
		const look = () => {
			clearTimeout(settling);
			this.#look(window);
		};
		window.once("show", () => {
			this.#own = window.getNormalBounds();
			const fills = this.#placed?.fills;
			if (fills === "area") window.maximize();
			else if (fills === "screen") window.setFullScreen(true);
			for (const event of MOVES)
				window.on(event as "move", () => {
					clearTimeout(settling);
					settling = setTimeout(look, WINDOW_LANDS_MS);
				});
			window.on("close", look);
		});
	}

	#look(window: Electron.BrowserWindow): void {
		// In the Dock it is nowhere: where it comes back to is where it was.
		if (window.isDestroyed() || window.isMinimized()) return;
		const fills = window.isFullScreen()
			? "screen"
			: window.isMaximized()
				? "area"
				: "nothing";
		// Asked of a window that fills its display, Electron may answer with the
		// display's.
		if (fills === "nothing" || this.#own === undefined)
			this.#own = window.getNormalBounds();
		const bounds = this.#own;
		const placed: PlacedWindow = { bounds, area: areaOf(bounds), fills };
		const was = this.#placed;
		if (
			was !== undefined &&
			was.fills === placed.fills &&
			same(was.bounds, placed.bounds) &&
			same(was.area, placed.area)
		)
			return;
		this.#placed = placed;
		this.#moved(placed);
	}
}

/** The area of the display `bounds` is on: the one its middle is on or nearest to. */
function areaOf({ x, y, width, height }: Electron.Rectangle) {
	return electron.screen.getDisplayNearestPoint({
		x: Math.round(x + width / 2),
		y: Math.round(y + height / 2),
	}).workArea;
}

function within(size: Electron.Size, area: Electron.Size): Electron.Size {
	return {
		width: Math.min(size.width, area.width),
		height: Math.min(size.height, area.height),
	};
}

function clamp(value: number, from: number, to: number): number {
	return Math.min(Math.max(value, from), to);
}

function same(one: Electron.Rectangle, other: Electron.Rectangle): boolean {
	return (
		one.x === other.x &&
		one.y === other.y &&
		one.width === other.width &&
		one.height === other.height
	);
}
