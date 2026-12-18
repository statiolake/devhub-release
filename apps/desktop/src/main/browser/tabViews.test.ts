import { describe, expect, it, vi } from "vitest";

/*
 * A page's overlay (`tabViews.ts`, rule e): DevHub's own view, laid from
 * the same place as the page it is over, on top of every page, shown only
 * over the live page, and never keeping the keys. Electron's views are
 * stood in for by what the rules read of them: their bounds, whether they
 * are shown, their order in the window, their web contents.
 */

interface FakeContents {
	readonly id: number;
	destroyed: boolean;
	zoom: number;
	url?: string;
	/** How many times it was loaded. */
	loads: number;
	readonly heard: Map<string, () => void>;
}

interface FakeView {
	readonly webContents: FakeContents;
	readonly preferences: unknown;
	bounds?: { x: number; y: number; width: number; height: number };
	visible: boolean;
	background?: string;
}

const { made, contents } = vi.hoisted(() => {
	let nextId = 1;
	const made: FakeView[] = [];
	function contents(): FakeContents & Record<string, unknown> {
		const heard = new Map<string, () => void>();
		const one = {
			id: nextId++,
			destroyed: false,
			zoom: 1,
			url: undefined as string | undefined,
			loads: 0,
			heard,
			isDestroyed: () => one.destroyed,
			on: (event: string, listener: () => void) => {
				heard.set(event, listener);
				return one;
			},
			once: (event: string, listener: () => void) => {
				heard.set(event, listener);
				return one;
			},
			setZoomMode: () => undefined,
			getZoomFactor: () => one.zoom,
			setZoomFactor: (zoom: number) => {
				one.zoom = zoom;
			},
			loadURL: (url: string) => {
				one.url = url;
				one.loads += 1;
				return Promise.resolve();
			},
			close: () => {
				one.destroyed = true;
			},
			focus: () => undefined,
		};
		return one;
	}
	return { made, contents };
});

vi.mock("../electron.js", () => ({
	electron: {
		WebContentsView: class {
			readonly webContents = contents();
			bounds?: FakeView["bounds"];
			visible = true;
			background?: string;
			constructor(readonly options: { webPreferences: unknown }) {
				made.push(this as unknown as FakeView);
			}
			get preferences(): unknown {
				return this.options.webPreferences;
			}
			setBounds(bounds: FakeView["bounds"]): void {
				this.bounds = bounds;
			}
			setVisible(visible: boolean): void {
				this.visible = visible;
			}
			setBackgroundColor(colour: string): void {
				this.background = colour;
			}
		},
	},
}));

import { TabViews, type PagePlace } from "./tabViews.js";

function fakeWindow() {
	const children: unknown[] = [];
	return {
		children,
		isDestroyed: () => false,
		isVisible: () => true,
		isMinimized: () => false,
		on: () => undefined,
		contentView: {
			addChildView: (view: unknown) => {
				const at = children.indexOf(view);
				if (at >= 0) children.splice(at, 1);
				children.push(view);
			},
			removeChildView: (view: unknown) => {
				const at = children.indexOf(view);
				if (at >= 0) children.splice(at, 1);
			},
		},
	};
}

function setUp() {
	made.length = 0;
	const window = fakeWindow();
	const focusHost = vi.fn();
	const seenChanged = vi.fn();
	const views = new TabViews({
		window: () => window as unknown as Electron.BrowserWindow,
		mayFocus: () => true,
		focusHost,
		focusChanged: () => undefined,
		overlayPage: () => ({
			url: "devhub-app://shell/page-overlay.html",
			preload: "/out/preload/pageOverlay.js",
		}),
		seenChanged,
	});
	return { window, views, focusHost, seenChanged };
}

const RECT = { x: 300, y: 80, width: 600, height: 500 };
const WHOLE = { state: "shown", boxes: "whole" } as const;
const KEPT = { state: "kept", boxes: "whole" } as const;

function place(
	page: Electron.WebContents,
	overlay: PagePlace["overlay"],
	visible = true,
): PagePlace {
	return {
		contents: page,
		rect: RECT,
		visible,
		...(overlay ? { overlay } : {}),
	};
}

describe("a page's overlay", () => {
	it("is DevHub's own page, sandboxed and clear, at its page's place, on top", () => {
		const { window, views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true, 1.25);
		const [overlay] = views.overlayOf(page);
		expect(overlay).toBeDefined();
		const view = made.find((one) => one.webContents === (overlay as unknown));
		expect(view?.preferences).toMatchObject({
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			preload: "/out/preload/pageOverlay.js",
		});
		expect(view?.background).toBe("#00000000");
		expect(view?.webContents.url).toBe("devhub-app://shell/page-overlay.html");
		expect(view?.bounds).toEqual(RECT);
		expect(view?.visible).toBe(true);
		expect(view?.webContents.zoom).toBe(1.25);
		expect(window.children.at(-1)).toBe(view);
	});

	it("comes back on top of a page put in the window after it", () => {
		const { window, views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		const other = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE), place(other, undefined)], () => true);
		const view = made.find(
			(one) => one.webContents === (views.overlayOf(page)[0] as unknown),
		);
		expect(window.children.at(-1)).toBe(view);
	});

	it("is hidden while its page is covered, and ended when nothing is drawn over it", () => {
		const { views, seenChanged } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		const [overlay] = views.overlayOf(page);
		views.overlayListening(overlay!);
		expect(views.overlayOnScreen(page)).toBe(true);
		seenChanged.mockClear();
		views.lay([place(page, KEPT)], () => true);
		expect(views.overlayOnScreen(page)).toBe(false);
		expect(views.overlayOf(page)).toEqual([overlay]);
		expect(seenChanged).toHaveBeenCalled();
		views.lay([place(page, undefined)], () => false);
		expect(views.overlayOf(page)).toEqual([]);
		const overlay2 = overlay!;
		expect(overlay2.isDestroyed()).toBe(true);
	});

	it("is on screen only once its page listens", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		expect(views.overlayOnScreen(page)).toBe(false);
		views.overlayListening(views.overlayOf(page)[0]!);
		expect(views.overlayOnScreen(page)).toBe(true);
	});

	it("says which page it is over, and no other web contents is one", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		expect(views.pageUnder(views.overlayOf(page)[0]!)).toBe(page);
		expect(views.pageUnder(page)).toBeUndefined();
	});

	it("never keeps the keys: a press that focused it hands them back", async () => {
		const { views, focusHost } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		const overlay = views.overlayOf(page)[0] as unknown as FakeContents;
		overlay.heard.get("focus")?.();
		// Once the press is done focusing it.
		expect(focusHost).not.toHaveBeenCalled();
		await new Promise((done) => setImmediate(done));
		expect(focusHost).toHaveBeenCalledTimes(1);
	});

	it("goes with its page", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		const [overlay] = views.overlayOf(page);
		views.end(page);
		expect(overlay?.isDestroyed()).toBe(true);
	});
});

describe("a page's overlay over a page no Agent operates", () => {
	const MARKS = [
		{ x: 340, y: 120, width: 24, height: 25 },
		{ x: 700, y: 400, width: 24, height: 25 },
	];
	const marks = (
		boxes: readonly (typeof RECT)[],
		state: "shown" | "kept" = "shown",
	) => ({ state, boxes }) as const;

	it("is a box at each pin's mark, never the whole place, and takes no press beside them", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, marks(MARKS))], () => false);
		const boxes = views.overlayOf(page);
		expect(boxes).toHaveLength(2);
		const laid = boxes.map(
			(box) => made.find((one) => one.webContents === (box as unknown))?.bounds,
		);
		expect(laid).toEqual(MARKS);
		// The cursor is drawn only over an operated page's whole place.
		for (const box of boxes) views.overlayListening(box);
		expect(views.overlayOnScreen(page)).toBe(false);
		for (const box of boxes) expect(views.pageUnder(box)).toBe(page);
	});

	it("keeps its boxes as the marks move: one more made, one fewer ended, none loaded again", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, marks(MARKS))], () => false);
		const [first, second] = views.overlayOf(page);
		const moved = [{ ...MARKS[0]!, y: 160 }];
		views.lay([place(page, marks(moved))], () => false);
		expect(views.overlayOf(page)).toEqual([first]);
		expect(second?.isDestroyed()).toBe(true);
		const view = made.find((one) => one.webContents === (first as unknown));
		expect(view?.bounds).toEqual(moved[0]);
		expect(view?.webContents.loads).toBe(1);
		views.lay([place(page, marks([]))], () => false);
		expect(views.overlayOf(page)).toEqual([]);
		expect(first?.isDestroyed()).toBe(true);
	});

	it("is hidden while its page is covered, as the guard is", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, marks(MARKS))], () => false);
		views.lay([place(page, marks(MARKS, "kept"))], () => false);
		for (const box of views.overlayOf(page))
			expect(
				made.find((one) => one.webContents === (box as unknown))?.visible,
			).toBe(false);
	});

	it("says what is seen moved as its page goes live or stops being", () => {
		const { views, seenChanged } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, undefined)], () => false);
		expect(views.pageOnScreen(page)).toBe(true);
		expect(seenChanged).toHaveBeenCalledTimes(1);
		views.lay([place(page, undefined)], () => false);
		expect(seenChanged).toHaveBeenCalledTimes(1);
		views.lay([place(page, undefined, false)], () => false);
		expect(views.pageOnScreen(page)).toBe(false);
		expect(seenChanged).toHaveBeenCalledTimes(2);
	});
});
