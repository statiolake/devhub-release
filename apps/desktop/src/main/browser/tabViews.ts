/**
 * The browsers' pages: one `WebContentsView` per tab of every Workspace's
 * browser, a native view of DevHub's window over its document
 * (`docs/browser.md`, "A tab is a view"). The rules are in one place, here.
 *
 * (a) **A page is made and ended by main.** Its view is made with DevHub's
 *     preferences (`guestPreferences`, `pagePolicy.ts`) in the partition its
 *     browser decided, and nothing else can make one; it ends only when its
 *     tab closes (`end`). The window's document starting over (a reload, a
 *     crash) leaves every page as it was.
 * (b) **The document says where each page is seen** (`lay`, from
 *     `BROWSER_CALLS.browserPlaces`): its slot's rectangle, and whether the page
 *     is live there or covered, because something of the document's floats
 *     (a picker, a popover, a menu: anything in its float layer), and a
 *     native view is over everything the document draws. One message for
 *     every page on screen, sent when any of it moved: main does no
 *     measuring and no polling.
 * (c) **A page not seen costs nothing**, unless an Agent works on it
 *     (`held`, `agentHold.ts`). Not seen (not on screen, or in a window
 *     hidden or minimised), it is hidden (`setVisible(false)`):
 *     throttled, it draws nothing. One held goes on drawing at its size,
 *     its timers and frames at their rate and its screenshot coming back
 *     (measured, Electron 44: on Linux a hidden view draws on with
 *     `backgroundThrottling` off once it has drawn, but CDP's
 *     `Page.captureScreenshot` never answers, so it is laid in the park, a
 *     window of DevHub's off every screen that never takes the focus; on
 *     macOS a hidden view draws on and is captured, so it stays hidden).
 * (d) **A page never takes the focus for itself.** `focusOnNavigation` is
 *     off; the keys are put in a page only by a placement on its pane
 *     (`focus`, through the window's one gate), and a page that is hidden
 *     while it has them hands them back to the document (`focusHost`).
 * (e) **What DevHub draws over a live page is a view of DevHub's own over
 *     it**: the page's overlay (`pageOverlay/`, `LaidPage.overlay`), a
 *     transparent DevHub page above every page, laid from the same place —
 *     one geometry for both — in boxes. A view takes every press in its
 *     rectangle, and Electron's views have no passthrough
 *     (`setIgnoreMouseEvents` is a window's, not a view's), so a box is
 *     only where the overlay may take the person's pointer: over a page an
 *     Agent operates, one box, the whole place (the guard); over any other,
 *     one box per comment pin's mark (`model/pinMark.ts`), and every press
 *     beside a mark reaches the page. Each box is a view of its own drawing
 *     the same overlay cut to its rectangle; they are kept as the marks
 *     move, never loaded again. Shown only while the page is live (a still
 *     has nothing native over it). It never keeps the keys: a press that
 *     focuses a box hands them back (`focusHost`), and the document's
 *     placement lands them where they belong.
 * (f) **A covered page is never drawn live** (`LaidPage.covered`): its view
 *     is hidden in the same pass that hears it is covered, whether or not a
 *     still of it exists yet, and the document draws its place as a plain
 *     surface until one does. Its still is asked for in that pass, before
 *     its view is hidden, so the capture holds the page drawing (Electron's
 *     `capturePage` without `stayHidden` keeps a page drawing until it
 *     answers), and sent (`stillTaken`) with the place it was taken for. One
 *     still per covering and place: taken again when the page moves, has
 *     loaded (the person went on to another page from its toolbar), or is
 *     covered again after it was live or off screen. A capture that fails,
 *     comes back empty or does not answer is said with its reason and asked
 *     again, a few times; after the last the page stays the plain surface
 *     until it is live again.
 * (g) **A view has its pane's corners** (`LaidPage.radius`): nothing the
 *     document draws can clip a native view, so each is rounded as its
 *     pane's card is, by its own border radius, and laid and rounded in one
 *     step (`put`). Electron rounds all four corners of a view or none.
 *
 * Pure of the tabs: the browsers (`workspaceBrowser.ts`) ask for a page and
 * end it, and the host (`browserHost.ts`) says where each is.
 */

import { orLate } from "../orLate.js";
import { onWindowSeen, isWindowSeen } from "../onWindowSeen.js";
import { failureText } from "../../model/failure.js";
import { sameRect, type LayoutRect, wholeOf } from "../../model/geometry.js";
import { electron } from "../electron.js";
import { guestPreferences } from "./pagePolicy.js";
import { PAGE_CONFINES } from "../pageConfines.js";

/** Where one page is to be: at its slot, live there or covered. */
export interface LaidPage {
	readonly contents: Electron.WebContents;
	readonly rect: LayoutRect;
	/** How far its corners are rounded: its pane's card's radius (rule g). */
	readonly radius: number;
	/** Its view is shown there: it is live. Never while it is `covered`. */
	readonly visible: boolean;
	/**
	 * Something of the document's is over its place (rule f): its view is
	 * hidden, and a still of it is taken for the document.
	 */
	readonly covered?: boolean;
	/**
	 * Its overlay (rule e), none when nothing is drawn over the page (ended).
	 * `shown` over the live page; `kept` while something of the document
	 * covers it (hidden, ready to come back). Its boxes: the page's whole
	 * place (the guard), or these rectangles of the window (pins' marks).
	 */
	readonly overlay?: {
		readonly state: "shown" | "kept";
		readonly boxes: "whole" | readonly LayoutRect[];
	};
}

/** How a page's overlay is loaded: DevHub's own page, with its own preload. */
export interface OverlayPage {
	readonly url: string;
	readonly preload: string;
}

export interface TabViewsPorts {
	/** DevHub's window, whose content view holds the pages. */
	window(): Electron.BrowserWindow | undefined;
	/** Whether moving the keyboard within the window is allowed now (the window's one gate). */
	mayFocus(): boolean;
	/** Give the window's document the keys back: a page that had them went. */
	focusHost(): void;
	/** A page took the keys, or let them go. */
	focusChanged(contents: Electron.WebContents, focused: boolean): void;
	/** Where a page's overlay is loaded from (rule e). */
	overlayPage(): OverlayPage;
	/** DevHub's preload of a tab's page (`preload/tabPage.ts`), built. */
	tabPreload(): string;
	/**
	 * What is seen moved: a page went live or stopped being, or an overlay
	 * box came on screen or left it (`pageOnScreen`, `overlayOnScreen`).
	 */
	seenChanged(): void;
	/**
	 * A covered page's still, as a `data:` URL at the device's pixels, taken
	 * for `rect`, the place it was laid at (rule f).
	 */
	stillTaken(
		contents: Electron.WebContents,
		url: string,
		rect: LayoutRect,
	): void;
}

/** Whether a hidden page an Agent works on is laid in the park (rule c). */
const PARK_HELD = process.platform !== "darwin";

/**
 * How large a page is until its pane first says (`make`): one an Agent works on
 * without anybody having seen it still has a size to lay out and to be captured
 * at.
 */
const UNSEEN = { x: 0, y: 0, width: 1280, height: 800 } as const;

/** Off every screen: where the park window stands. */
const PARK_AT = -32_000;

/** How many times a covered page's still is asked for before it is left a plain surface (rule f). */
export const STILL_TRIES = 3;

/** How long a capture may take before it is said not to answer (rule f). */
export const STILL_TIMEOUT_MS = 2_000;

/** How long before the still is asked for again, after the `n`th try failed. */
export function stillRetryDelay(tries: number): number {
	return 100 * 4 ** (tries - 1);
}

/** A covered page's still, asked for at one place (rule f). */
interface StillAsk {
	readonly at: LayoutRect;
	tries: number;
	retry?: ReturnType<typeof setTimeout>;
}

/** A view, and where and how rounded it was last laid (`put`). */
interface Laid {
	readonly view: Electron.WebContentsView;
	/** Where it was last seen: a page's size when it is parked. */
	last?: LayoutRect;
	radius?: number;
}

interface Page extends Laid {
	/** Where it is now. */
	where: "shown" | "hidden" | "parked";
}

/** One box of a page's overlay (rule e). */
interface Box extends Laid {
	shown: boolean;
	/** Its page said it is drawn and hears what to draw. */
	listening: boolean;
	/** The window's stacking when it was last put on top (`stacked`). */
	raised: number;
	/** Let go of (`endBox`): its page's load may end as a failure then, which is none. */
	ended: boolean;
}

/** Lay a view at its place, its corners its card's (rule g). */
function put(one: Laid, rect: LayoutRect, radius: number): void {
	if (!sameRect(one.last, rect)) one.view.setBounds(rect);
	if (one.radius !== radius) one.view.setBorderRadius(radius);
	one.last = rect;
	one.radius = radius;
}

export class TabViews {
	private readonly pages = new Map<Electron.WebContents, Page>();
	/** The page that holds the keys, if one does. */
	private focusedPage: Electron.WebContents | undefined;
	private park: Electron.BrowserWindow | undefined;
	/** What was laid last: laid again as the window hides or comes back. */
	private laid:
		| {
				readonly places: readonly LaidPage[];
				readonly held: (contents: Electron.WebContents) => boolean;
				readonly zoom: number;
		  }
		| undefined;
	/** The window whose showing and hiding is heard. */
	private watched: Electron.BrowserWindow | undefined;
	/**
	 * Each page's overlay, by its page (rule e): its boxes, and whether
	 * they are the one box over its whole place.
	 */
	private readonly overlays = new Map<
		Electron.WebContents,
		{ whole: boolean; readonly boxes: Box[] }
	>();
	/** Counts the page views put in the window: each is put on top of it. */
	private stacked = 0;
	/** The covered pages' stills, asked for or sent, each at its place (rule f). */
	private readonly stills = new Map<Electron.WebContents, StillAsk>();

	constructor(private readonly ports: TabViewsPorts) {}

	/**
	 * Lay the pages again as DevHub's window hides, is minimised or comes
	 * back: a page in a window not seen does not draw, so a held one goes to
	 * the park (rule c).
	 */
	private watch(window: Electron.BrowserWindow): void {
		if (this.watched === window) return;
		this.watched = window;
		const again = (): void => {
			if (this.laid !== undefined)
				this.lay(this.laid.places, this.laid.held, this.laid.zoom);
		};
		onWindowSeen(window, again);
	}

	/** The preferences a tab's page, or its popup's window, is made with (`guestPreferences`). */
	preferences(): Electron.WebPreferences {
		return guestPreferences(this.ports.tabPreload());
	}

	/**
	 * A tab's page, made hidden in DevHub's window, in `partition`: shown
	 * once the document lays it (`lay`). Its zoom is its own, never its
	 * site's in the profile (`zoom.ts`).
	 */
	make(partition: string): Electron.WebContents {
		const view = new electron.WebContentsView({
			webPreferences: { ...this.preferences(), partition },
		});
		const contents = view.webContents;
		contents.setZoomMode("isolated");
		view.setVisible(false);
		// A page's own canvas: one that paints no background is on white, as
		// in any browser.
		view.setBackgroundColor("#ffffff");
		this.ports.window()?.contentView.addChildView(view);
		this.stacked += 1;
		const page: Page = { view, where: "hidden" };
		put(page, UNSEEN, 0);
		this.pages.set(contents, page);
		contents.on("focus", () => {
			this.focusedPage = contents;
			this.ports.focusChanged(contents, true);
		});
		contents.on("blur", () => {
			if (this.focusedPage === contents) this.focusedPage = undefined;
			this.ports.focusChanged(contents, false);
		});
		// The still of a covered page is of the page before: another (rule f).
		contents.on("did-stop-loading", () => {
			const ask = this.stills.get(contents);
			if (ask !== undefined) this.askStill(contents, ask.at);
		});
		contents.once("destroyed", () => {
			this.detach(contents);
		});
		return contents;
	}

	/** End a tab's page: its view leaves the window, and its page ends (rule a). */
	end(contents: Electron.WebContents): void {
		this.detach(contents);
		if (!contents.isDestroyed()) contents.close();
	}

	private detach(contents: Electron.WebContents): void {
		const page = this.pages.get(contents);
		if (page === undefined) return;
		this.pages.delete(contents);
		this.forgetStill(contents);
		const hadKeys = this.focusedPage === contents;
		this.parentOf(page)?.contentView.removeChildView(page.view);
		this.endOverlay(contents);
		if (hadKeys) this.letGoOfKeys();
	}

	/** The page that held the keys is not to be seen any more: they go to DevHub's own page. */
	private letGoOfKeys(): void {
		this.focusedPage = undefined;
		this.ports.focusHost();
	}

	/** The page that holds the keys now, if one does. */
	focused(): Electron.WebContents | undefined {
		return this.focusedPage !== undefined && this.pages.has(this.focusedPage)
			? this.focusedPage
			: undefined;
	}

	/** Whether `contents` is a page of DevHub's browsers. */
	has(contents: Electron.WebContents): boolean {
		return this.pages.has(contents);
	}

	/**
	 * Every page where it is to be now (rules b and c): those `places` names
	 * at their slots, shown or not; every other hidden, or parked while an
	 * Agent works on it (`held`).
	 */
	lay(
		places: readonly LaidPage[],
		held: (contents: Electron.WebContents) => boolean,
		zoom = 1,
	): void {
		const window = this.ports.window();
		if (window === undefined || window.isDestroyed()) return;
		this.watch(window);
		this.laid = { places, held, zoom };
		// Nothing is seen in a window that is not, and a covered page is
		// never live (rule f).
		const seen = isWindowSeen(window);
		const placed = new Map(
			places.map((one) => [
				one.contents,
				{ ...one, visible: seen && one.visible && one.covered !== true },
			]),
		);
		// Every page in the window at its place, shown or not: one covered
		// is captured at its size, and one that goes live where it was
		// covered is already there.
		for (const [contents, place] of placed) {
			const page = this.pages.get(contents);
			if (page === undefined || page.where === "parked") continue;
			put(page, place.rect, place.radius);
		}
		// Before any view is hidden: the capture holds its page drawing.
		this.askStills(placed, seen);
		let seenMoved = false;
		// What comes is shown before what goes is hidden: never a frame of
		// an empty pane between two tabs.
		for (const [contents, page] of this.pages) {
			const place = placed.get(contents);
			if (place === undefined || !place.visible) continue;
			if (page.where === "parked") this.unpark(page, window);
			put(page, place.rect, place.radius);
			if (page.where !== "shown") {
				page.view.setVisible(true);
				seenMoved = true;
			}
			page.where = "shown";
		}
		for (const [contents, page] of this.pages) {
			const place = placed.get(contents);
			if (place !== undefined && place.visible) continue;
			if (place !== undefined) page.last = place.rect;
			if (page.where === "shown") seenMoved = true;
			if (held(contents) && PARK_HELD) {
				if (page.where !== "parked") this.toPark(page);
				continue;
			}
			if (page.where === "parked") this.unpark(page, window);
			if (page.where === "hidden") continue;
			// Read first: hiding a view takes the keys from it, and its page says so.
			const hadKeys = this.focusedPage === contents;
			page.view.setVisible(false);
			page.where = "hidden";
			if (hadKeys) this.letGoOfKeys();
		}
		if (this.layOverlays(window, placed, zoom) || seenMoved)
			this.ports.seenChanged();
	}

	/**
	 * Rule e: each page's overlay over it, in its boxes, on top of every
	 * page, while the page is live there; hidden while it is covered; ended
	 * once nothing is to be drawn over the page. Whether a box came on
	 * screen or left it.
	 */
	private layOverlays(
		window: Electron.BrowserWindow,
		placed: ReadonlyMap<Electron.WebContents, LaidPage>,
		zoom: number,
	): boolean {
		let changed = false;
		for (const contents of [...this.overlays.keys()]) {
			const place = placed.get(contents);
			if (place?.overlay === undefined || !this.pages.has(contents))
				changed = this.endOverlay(contents) || changed;
		}
		for (const [contents, place] of placed) {
			if (place.overlay === undefined) continue;
			const page = this.pages.get(contents);
			if (page === undefined) continue;
			const shown =
				place.overlay.state === "shown" &&
				place.visible &&
				page.where === "shown";
			const whole = place.overlay.boxes === "whole";
			const rects =
				place.overlay.boxes === "whole" ? [place.rect] : place.overlay.boxes;
			let overlay = this.overlays.get(contents);
			if (overlay === undefined) {
				if (!shown || rects.length === 0) continue;
				overlay = { whole, boxes: [] };
				this.overlays.set(contents, overlay);
			}
			overlay.whole = whole;
			// The boxes kept as they move: one more made, one fewer ended.
			while (overlay.boxes.length > rects.length) {
				const gone = overlay.boxes.pop();
				if (gone !== undefined) changed = this.endBox(gone) || changed;
			}
			while (overlay.boxes.length < rects.length)
				overlay.boxes.push(this.makeBox(window));
			rects.forEach((rect, index) => {
				const box = overlay.boxes[index];
				if (box === undefined) return;
				if (!shown) {
					if (box.shown) {
						box.view.setVisible(false);
						box.shown = false;
						changed = true;
					}
					return;
				}
				const own = box.view.webContents;
				if (!own.isDestroyed() && own.getZoomFactor() !== zoom)
					own.setZoomFactor(zoom);
				put(box, rect, whole ? place.radius : 0);
				if (box.raised !== this.stacked) {
					// Put on top again: a page view put in the window since is over it.
					window.contentView.addChildView(box.view);
					box.raised = this.stacked;
				}
				if (!box.shown) {
					box.view.setVisible(true);
					box.shown = true;
					changed = true;
				}
			});
			if (overlay.boxes.length === 0) this.overlays.delete(contents);
		}
		return changed;
	}

	private makeBox(window: Electron.BrowserWindow): Box {
		const from = this.ports.overlayPage();
		const view = new electron.WebContentsView({
			webPreferences: {
				preload: from.preload,
				...PAGE_CONFINES,
				// Loading is a navigation, which Electron gives the focus: the
				// box of a new comment's pin would take the keys from the
				// comment's field, and what is typed there until they are
				// handed back would be lost.
				focusOnNavigation: false,
			},
		});
		// Clear: only what it draws is seen over the page.
		view.setBackgroundColor("#00000000");
		view.setVisible(false);
		window.contentView.addChildView(view);
		const box: Box = {
			view,
			shown: false,
			listening: false,
			raised: this.stacked,
			ended: false,
		};
		const contents = view.webContents;
		// It never keeps the keys (rule e): a press on it focused it. Handed
		// back once the press is done focusing it: asked from within its
		// focus, the window's own focus handling ends on the box again
		// (measured on Linux: the keys typed next reached the box).
		contents.on("focus", () => {
			setImmediate(() => {
				if (!contents.isDestroyed()) this.ports.focusHost();
			});
		});
		contents.once("destroyed", () => {
			for (const [page, overlay] of this.overlays) {
				const at = overlay.boxes.indexOf(box);
				if (at < 0) continue;
				overlay.boxes.splice(at, 1);
				if (overlay.boxes.length === 0) this.overlays.delete(page);
			}
		});
		void contents.loadURL(from.url).catch((error: unknown) => {
			// Ended while it loaded, with its window or its page's place: no fault.
			if (box.ended || contents.isDestroyed()) return;
			// Said, not hidden: the page is live with nothing drawn over it.
			console.error(
				`[devhub] browser: a page's overlay did not load: ${failureText(error)}`,
			);
		});
		return box;
	}

	/** End one box; whether it was on screen. */
	private endBox(box: Box): boolean {
		box.ended = true;
		const window = this.ports.window();
		if (window !== undefined && !window.isDestroyed())
			window.contentView.removeChildView(box.view);
		if (!box.view.webContents.isDestroyed()) box.view.webContents.close();
		return box.shown;
	}

	/** End `page`'s overlay; whether a box of it was on screen. */
	private endOverlay(page: Electron.WebContents): boolean {
		const overlay = this.overlays.get(page);
		if (overlay === undefined) return false;
		this.overlays.delete(page);
		let shown = false;
		for (const box of overlay.boxes) shown = this.endBox(box) || shown;
		return shown;
	}

	/** The boxes of the overlay over `page`'s place, in order (rule e). */
	overlayOf(page: Electron.WebContents): Electron.WebContents[] {
		return (this.overlays.get(page)?.boxes ?? [])
			.map((box) => box.view.webContents)
			.filter((one) => !one.isDestroyed());
	}

	/** The page an overlay's box is over: none for any other web contents. */
	pageUnder(overlay: Electron.WebContents): Electron.WebContents | undefined {
		for (const [page, one] of this.overlays)
			if (one.boxes.some((box) => box.view.webContents === overlay))
				return page;
		return undefined;
	}

	/** An overlay's box said it is drawn and hears what to draw. */
	overlayListening(overlay: Electron.WebContents): void {
		for (const one of this.overlays.values())
			for (const box of one.boxes)
				if (box.view.webContents === overlay && !box.listening) {
					box.listening = true;
					if (box.shown) this.ports.seenChanged();
				}
	}

	/**
	 * Whether the Agent's cursor drawn over `page` is seen and drawing now:
	 * its overlay the one box over the whole place, shown over the live page
	 * and listening. A hidden view runs no transition, so nothing waits for
	 * one it draws otherwise.
	 */
	overlayOnScreen(page: Electron.WebContents): boolean {
		const overlay = this.overlays.get(page);
		const box = overlay?.boxes[0];
		return (
			overlay?.whole === true && box !== undefined && box.shown && box.listening
		);
	}

	/** Whether `page` is live on screen: its view shown at its place. */
	pageOnScreen(page: Electron.WebContents): boolean {
		return this.pages.get(page)?.where === "shown";
	}

	/**
	 * Rule f: a still asked for each covered page that has none for its
	 * place; the ask of a page live again, gone from the screen or moved,
	 * forgotten (a capture still on its way is then dropped). None while
	 * the window is not seen: asked once it is again.
	 */
	private askStills(
		placed: ReadonlyMap<Electron.WebContents, LaidPage>,
		seen: boolean,
	): void {
		for (const [contents, ask] of [...this.stills]) {
			const place = placed.get(contents);
			if (!seen || place?.covered !== true || !sameRect(ask.at, place.rect))
				this.forgetStill(contents);
		}
		if (!seen) return;
		for (const [contents, place] of placed) {
			if (place.covered !== true || this.stills.has(contents)) continue;
			if (!this.pages.has(contents) || contents.isDestroyed()) continue;
			this.askStill(contents, place.rect);
		}
	}

	/** A new still of a covered page at `at`; one asked for before is dropped. */
	private askStill(contents: Electron.WebContents, at: LayoutRect): void {
		this.forgetStill(contents);
		const ask: StillAsk = { at, tries: 0 };
		this.stills.set(contents, ask);
		this.takeStill(contents, ask);
	}

	/** One try at `ask`'s still: sent if it is still asked for when it comes. */
	private takeStill(contents: Electron.WebContents, ask: StillAsk): void {
		delete ask.retry;
		ask.tries += 1;
		let capture: Promise<Electron.NativeImage>;
		try {
			// Without `stayHidden`: the page keeps drawing until the capture
			// answers, though its view is hidden right after this call.
			capture = contents.capturePage();
		} catch (error) {
			this.stillFailed(
				contents,
				ask,
				`capturePage threw: ${failureText(error)}`,
			);
			return;
		}
		void orLate(capture, STILL_TIMEOUT_MS, "late").then(
			(image) => {
				if (this.stills.get(contents) !== ask) return;
				if (image === "late")
					this.stillFailed(
						contents,
						ask,
						`capturePage did not answer in ${String(STILL_TIMEOUT_MS)} ms`,
					);
				else if (image.isEmpty())
					this.stillFailed(
						contents,
						ask,
						"capturePage gave an empty image (the page had nothing drawn to copy)",
					);
				else this.ports.stillTaken(contents, image.toDataURL(), ask.at);
			},
			(error: unknown) => {
				if (this.stills.get(contents) !== ask) return;
				this.stillFailed(
					contents,
					ask,
					`capturePage failed: ${failureText(error)}`,
				);
			},
		);
	}

	/** Said, never swallowed: why a covered page has no still, and what comes next. */
	private stillFailed(
		contents: Electron.WebContents,
		ask: StillAsk,
		reason: string,
	): void {
		const last = ask.tries >= STILL_TRIES;
		const next = last
			? "it stays a plain surface under what covers it until it is live again"
			: `asked again in ${String(stillRetryDelay(ask.tries))} ms`;
		console.error(
			`[devhub] browser: no still of covered page ${String(contents.id)} (try ${String(ask.tries)} of ${String(STILL_TRIES)}): ${reason}; ${next}.`,
		);
		if (last) return;
		ask.retry = setTimeout(() => {
			if (this.stills.get(contents) !== ask || contents.isDestroyed()) return;
			this.takeStill(contents, ask);
		}, stillRetryDelay(ask.tries));
	}

	private forgetStill(contents: Electron.WebContents): void {
		const ask = this.stills.get(contents);
		if (ask === undefined) return;
		if (ask.retry !== undefined) clearTimeout(ask.retry);
		this.stills.delete(contents);
	}

	/** Put the keys in a page, if the window may move them now (rule d). */
	focus(contents: Electron.WebContents): void {
		const page = this.pages.get(contents);
		if (page === undefined || page.where !== "shown") return;
		if (!this.ports.mayFocus()) return;
		// Asked unconditionally: with views in one window, a web contents'
		// own `isFocused` is not which of them has the window's keys.
		contents.focus();
	}

	/** Every page ends: DevHub's window is going. */
	dispose(): void {
		for (const contents of [...this.stills.keys()]) this.forgetStill(contents);
		for (const contents of [...this.overlays.keys()]) this.endOverlay(contents);
		for (const contents of [...this.pages.keys()]) this.end(contents);
		this.parkThere()?.destroy();
		this.park = undefined;
	}

	private parentOf(page: Page): Electron.BrowserWindow | undefined {
		const window = page.where === "parked" ? this.park : this.ports.window();
		return window === undefined || window.isDestroyed() ? undefined : window;
	}

	private parkThere(): Electron.BrowserWindow | undefined {
		return this.park?.isDestroyed() === false ? this.park : undefined;
	}

	/** The park: off every screen, never focused, shown so what is in it draws. */
	private parkWindow(): Electron.BrowserWindow {
		const there = this.parkThere();
		if (there !== undefined) return there;
		const park = new electron.BrowserWindow({
			show: false,
			frame: false,
			focusable: false,
			skipTaskbar: true,
			x: PARK_AT,
			y: PARK_AT,
			width: UNSEEN.width,
			height: UNSEEN.height,
			webPreferences: { ...PAGE_CONFINES },
		});
		park.showInactive();
		this.park = park;
		return park;
	}

	private toPark(page: Page): void {
		const window = this.ports.window();
		const hadKeys = this.focusedPage === page.view.webContents;
		if (window !== undefined && !window.isDestroyed())
			window.contentView.removeChildView(page.view);
		if (hadKeys) this.letGoOfKeys();
		const park = this.parkWindow();
		const size = page.last ?? UNSEEN;
		const [width = 0, height = 0] = park.getContentSize();
		if (width < size.width || height < size.height)
			park.setContentSize(
				Math.max(width, size.width),
				Math.max(height, size.height),
			);
		park.contentView.addChildView(page.view);
		page.view.setBounds(wholeOf(size));
		page.view.setVisible(true);
		page.where = "parked";
	}

	private unpark(page: Page, window: Electron.BrowserWindow): void {
		this.parkThere()?.contentView.removeChildView(page.view);
		page.view.setVisible(false);
		// The park laid it at its own corner.
		if (page.last !== undefined) page.view.setBounds(page.last);
		window.contentView.addChildView(page.view);
		this.stacked += 1;
		page.where = "hidden";
	}
}
