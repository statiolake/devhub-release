/**
 * How a window of DevHub's appears by itself: with its page's first paint, so
 * that its first frame is the theme's and never a blank of another colour.
 *
 * What a page paints first differs. A window the person asked for (Settings)
 * paints itself, and has the keyboard as it comes. The main window paints its
 * ground alone (`shell/start.ts`), before there is anything to type into: it
 * comes `withoutKeys`, and takes them once its document does
 * (`ShellWindow.keyboardAsked`).
 *
 * Not when it has appeared already — a request showed it sooner, and a
 * person's close after that is not undone by the paint — and not once DevHub
 * is quitting: a window that comes up as DevHub goes is one nobody asked for.
 */

import { isQuitting } from "./lifecycle.js";

export function appearWithFirstPaint(
	window: Electron.BrowserWindow,
	withoutKeys?: () => void,
): void {
	let appeared = false;
	window.once("show", () => {
		appeared = true;
	});
	window.once("ready-to-show", () => {
		if (appeared || isQuitting()) return;
		if (withoutKeys === undefined) {
			window.show();
			return;
		}
		window.showInactive();
		withoutKeys();
	});
}
