/**
 * A divider's grab layer: the hand's part of a seam (project-items#190).
 *
 * A seam takes one pixel of the layout, its line (`SEAM_LINE` in
 * `windowLayout.ts`), so its neighbours are flush against it whatever they
 * draw. One pixel is not something to aim a pointer at, and the page that
 * draws the line cannot widen it: either side of it is another page's native
 * view, and nothing in one page reaches over another. So the reach is a view
 * of its own — this one — laid over the line and `SEAM_REACH` past it on
 * either side, clear, with the resize cursor, taking no room in the layout.
 *
 * It does nothing with what it is given but pass it on: every mouse event
 * that reaches it is sent to the page that draws the line, at that page's
 * own coordinates, and that page's divider element does what it always did —
 * hovers, captures the pointer, drags, takes a double click. Before a press
 * the event is sent on the line itself, so the divider's element is what is
 * under it however far into the reach the pointer is; once pressed, at the
 * pointer, because a drag follows the pointer.
 *
 * A press makes the layer cover the whole window until the release (`hold`):
 * the pointer leaves the reach as soon as a drag starts, and the views it
 * goes over — a web page, a terminal — would otherwise be the ones told
 * about the drag. The layout moving the seam under the drag does not move
 * the layer while it holds. Let go, it goes back over the line and the keys
 * go back where the layout says (a click focuses the view it lands on, and
 * this one has nothing to type into).
 */

import { electron } from "../electron.js";
import { CLEAR } from "./layerView.js";
import type { LayoutRect, SeamGrab } from "./windowLayout.js";

/** The page: nothing but the cursor, on a clear ground. */
function pageUrl(orientation: SeamGrab["orientation"]): string {
	const cursor = orientation === "vertical" ? "col-resize" : "row-resize";
	return `data:text/html;charset=utf-8,${encodeURIComponent(
		`<!doctype html><html style="height:100%;cursor:${cursor};background:transparent"><body style="margin:0;height:100%"></body></html>`,
	)}`;
}

/** What a grab layer needs of the window it is in. */
export interface SeamGrabHost {
	readonly window: Electron.BrowserWindow;
	/** The page drawing the line, and where its view's origin is in the window. */
	target(owner: SeamGrab["owner"]):
		| {
				readonly contents: Electron.WebContents;
				readonly x: number;
				readonly y: number;
		  }
		| undefined;
	/** Put the keys back where the layout says, and lay out again. */
	released(): void;
}

/**
 * Where an event the layer took at (`x`, `y`) in its own view goes in the
 * window: at the pointer while a press is held, on the line before one.
 */
export function forwardedPoint(
	grab: Pick<SeamGrab, "line" | "orientation">,
	bounds: LayoutRect,
	x: number,
	y: number,
	held: boolean,
): { readonly x: number; readonly y: number } {
	const windowX = bounds.x + x;
	const windowY = bounds.y + y;
	if (held) return { x: windowX, y: windowY };
	return grab.orientation === "vertical"
		? { x: grab.line.x, y: windowY }
		: { x: windowX, y: grab.line.y };
}

const FORWARDED = new Set(["mouseDown", "mouseUp", "mouseMove", "mouseLeave"]);

export class SeamGrabView {
	readonly view: Electron.WebContentsView;
	private grab: SeamGrab | undefined;
	private orientation: SeamGrab["orientation"] | undefined;
	private held = false;
	private host: SeamGrabHost | undefined;

	constructor() {
		this.view = new electron.WebContentsView({
			webPreferences: {
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				// The keyboard is placed by `ShellWindow.focusSurface` alone.
				focusOnNavigation: false,
			},
		});
		this.view.setBackgroundColor(CLEAR);
		this.view.setVisible(false);
		const contents = this.view.webContents;
		// It never goes anywhere: a file dropped on the seam is not a page.
		contents.on("will-navigate", (event) => {
			event.preventDefault();
		});
		contents.setWindowOpenHandler(() => ({ action: "deny" }));
		contents.on("before-mouse-event", (_event, mouse) => {
			this.forward(mouse);
		});
	}

	adopt(host: SeamGrabHost): void {
		this.host = host;
	}

	/**
	 * Run the page, upright until a seam says otherwise. With the window's
	 * later pages (`ShellWindow.openPage`): a view that has never loaded
	 * anything is a page nobody can attach to.
	 */
	openPage(): void {
		this.load(this.orientation ?? "vertical");
	}

	private load(orientation: SeamGrab["orientation"]): void {
		this.orientation = orientation;
		void this.view.webContents.loadURL(pageUrl(orientation));
	}

	/** Lay the layer over its seam, or hide it while its seam is not on screen. */
	place(grab: SeamGrab | undefined, rect: LayoutRect): void {
		const host = this.host;
		if (!host || host.window.isDestroyed()) return;
		if (grab === undefined) {
			if (this.held) this.release();
			this.grab = undefined;
			this.view.setVisible(false);
			return;
		}
		this.grab = grab;
		if (grab.orientation !== this.orientation) this.load(grab.orientation);
		// While a press is held the layer stays as it is, over the window: it
		// is not moved, and not re-added either — re-adding a view takes it
		// out of the window and back, which ends the press it is holding.
		if (this.held) return;
		this.view.setBounds(rect);
		host.window.contentView.addChildView(this.view);
		this.view.setVisible(true);
	}

	contents(): Electron.WebContents | undefined {
		return this.view.webContents.isDestroyed()
			? undefined
			: this.view.webContents;
	}

	private forward(mouse: Electron.MouseInputEvent): void {
		const grab = this.grab;
		const host = this.host;
		if (grab === undefined || host === undefined) return;
		if (!FORWARDED.has(mouse.type)) return;
		const target = host.target(grab.owner);
		if (target === undefined || target.contents.isDestroyed()) return;
		const at = forwardedPoint(
			grab,
			this.view.getBounds(),
			mouse.x,
			mouse.y,
			this.held,
		);
		if (mouse.type === "mouseDown" && mouse.button === "left") this.hold();
		// The press is said on every move it holds: Electron's event does not
		// carry it, and a move with no button down is a pointer that has let
		// go, which ends the divider's pointer capture and with it the drag.
		const pressed: Pick<Electron.MouseInputEvent, "modifiers"> =
			this.held && mouse.type !== "mouseUp"
				? { modifiers: [...(mouse.modifiers ?? []), "leftbuttondown"] }
				: {};
		target.contents.sendInputEvent({
			...mouse,
			...pressed,
			x: at.x - target.x,
			y: at.y - target.y,
		});
		if (mouse.type === "mouseUp" && this.held) this.release();
	}

	/** Cover the window until the press is let go. */
	private hold(): void {
		const host = this.host;
		if (host === undefined) return;
		this.held = true;
		const [width, height] = host.window.getContentSize();
		this.view.setBounds({ x: 0, y: 0, width: width ?? 0, height: height ?? 0 });
	}

	private release(): void {
		this.held = false;
		this.host?.released();
	}
}
