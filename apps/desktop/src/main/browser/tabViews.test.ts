import { hushed } from "../../model/console.testKit.js";
import { lacksLinux, needs } from "../../model/needs.testKit.js";
import { loopTurn } from "../../model/waiting.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Electron's views are stood in for by what the rules of `tabViews.ts` read of
 * them: their bounds, whether they are shown, their order in the window, their
 * web contents.
 */

interface FakeContents {
	readonly id: number;
	destroyed: boolean;
	zoom: number;
	url?: string;
	loads: number;
	/** The load fails now, if `loading.held` when it was asked. */
	failLoad: (error: Error) => void;
	readonly heard: Map<string, () => void>;
	/** Asked and not answered yet, in order. */
	readonly captures: ((answer: Picture | Error) => void)[];
}

/** An image of `url`, empty when `url` is "". */
interface Picture {
	readonly url: string;
}

interface FakeView {
	readonly webContents: FakeContents;
	readonly preferences: unknown;
	bounds?: { x: number; y: number; width: number; height: number };
	radius?: number;
	visible: boolean;
	background?: string;
}

const { made, contents, events, loading } = vi.hoisted(() => {
	/** Loads asked now do not end by themselves. */
	const loading = { held: false };
	let nextId = 1;
	const made: FakeView[] = [];
	/** What was done to the pages, in order. */
	const events: string[] = [];
	function contents(): FakeContents & Record<string, unknown> {
		const heard = new Map<string, () => void>();
		const one = {
			id: nextId++,
			destroyed: false,
			zoom: 1,
			url: undefined as string | undefined,
			loads: 0,
			failLoad: (_error: Error) => undefined as void,
			heard,
			captures: [] as ((answer: { url: string } | Error) => void)[],
			capturePage: (...args: unknown[]) => {
				events.push(`capture ${String(one.id)} ${JSON.stringify(args)}`);
				return new Promise((resolve, reject) => {
					one.captures.push((answer) => {
						if (answer instanceof Error) reject(answer);
						else
							resolve({
								isEmpty: () => answer.url === "",
								toDataURL: () => answer.url,
							});
					});
				});
			},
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
				if (!loading.held) return Promise.resolve();
				return new Promise<void>((_, reject) => {
					one.failLoad = reject;
				});
			},
			close: () => {
				one.destroyed = true;
			},
			focus: () => undefined,
		};
		return one;
	}
	return { made, contents, events, loading };
});

vi.mock("../electron.js", () => ({
	electron: {
		WebContentsView: class {
			readonly webContents = contents();
			bounds?: FakeView["bounds"];
			visible = true;
			radius?: number;
			background?: string;
			constructor(readonly options: { webPreferences: unknown }) {
				made.push(this);
			}
			get preferences(): unknown {
				return this.options.webPreferences;
			}
			setBounds(bounds: FakeView["bounds"]): void {
				this.bounds = bounds;
			}
			setBorderRadius(radius: number): void {
				this.radius = radius;
			}
			setVisible(visible: boolean): void {
				events.push(
					`${visible ? "show" : "hide"} ${String(this.webContents.id)}`,
				);
				this.visible = visible;
				// The keys leave a view as it is hidden, before this returns.
				if (!visible) this.webContents.heard.get("blur")?.();
			}
			setBackgroundColor(colour: string): void {
				this.background = colour;
			}
		},
	},
}));

import {
	STILL_TIMEOUT_MS,
	STILL_TRIES,
	stillRetryDelay,
	TabViews,
	type LaidPage,
} from "./tabViews.js";
import { fakeOf } from "../../model/fake.testKit.js";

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

const fake = (page: Electron.WebContents) =>
	made.find((one) => Object.is(one.webContents, page))!.webContents;

function setUp() {
	made.length = 0;
	events.length = 0;
	const window = fakeWindow();
	const asked = fakeOf<Electron.BrowserWindow>("BrowserWindow", window);
	const focusHost = vi.fn();
	const seenChanged = vi.fn();
	const stillTaken = vi.fn();
	const views = new TabViews({
		window: () => asked,
		mayFocus: () => true,
		focusHost,
		focusChanged: () => undefined,
		overlayPage: () => ({
			url: "devhub-app://shell/page-overlay.html",
			preload: "/out/preload/pageOverlay.js",
		}),
		tabPreload: () => "/out/preload/tabPage.js",
		seenChanged,
		stillTaken,
	});
	return { window, views, focusHost, seenChanged, stillTaken };
}

const RECT = { x: 300, y: 80, width: 600, height: 500 };
const WHOLE = { state: "shown", boxes: { kind: "whole" } } as const;
const KEPT = { state: "kept", boxes: { kind: "whole" } } as const;

function place(
	page: Electron.WebContents,
	overlay: LaidPage["overlay"],
	visible = true,
): LaidPage {
	return {
		contents: page,
		rect: RECT,
		radius: 10,
		visible,
		...(overlay ? { overlay } : {}),
	};
}

describe("a tab's page", () => {
	// Elsewhere a hidden view draws on (`tabViews.ts`, rule c).
	it(
		"held and not seen, is shown with one pixel of it in the window, and hidden once let go",
		needs(lacksLinux()),
		() => {
			const { views, focusHost } = setUp();
			const page = views.make("persist:devhub-browser");
			const view = made[0]!;
			views.lay([place(page, undefined)], () => true);
			expect(view.bounds).toEqual(RECT);
			fake(page).heard.get("focus")?.();
			views.lay([place(page, undefined, false)], () => true);
			expect(view.bounds).toEqual({
				x: 1 - RECT.width,
				y: 1 - RECT.height,
				width: RECT.width,
				height: RECT.height,
			});
			expect(view.visible).toBe(true);
			expect(focusHost).toHaveBeenCalledOnce();
			views.lay([place(page, undefined, false)], () => false);
			expect(view.visible).toBe(false);
			views.lay([place(page, undefined)], () => false);
			expect(view.bounds).toEqual(RECT);
		},
	);

	it("hands the keys back to the document as it is hidden with them", () => {
		const { views, focusHost } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, undefined)], () => false);
		fake(page).heard.get("focus")?.();
		expect(views.focused()).toBe(page);
		views.lay([place(page, undefined, false)], () => false);
		expect(views.focused()).toBeUndefined();
		expect(focusHost).toHaveBeenCalledTimes(1);
	});

	it("is made with a tab's preferences, DevHub's tab preload among them, in its partition", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		const view = made.find((one) => Object.is(one.webContents, page));
		expect(view?.preferences).toMatchObject({
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInSubFrames: false,
			preload: "/out/preload/tabPage.js",
			partition: "persist:devhub-browser",
		});
		expect(views.preferences()).toMatchObject({
			preload: "/out/preload/tabPage.js",
		});
	});
});

describe("a view's corners (rule g)", () => {
	const viewOf = (contents: unknown) =>
		made.find((one) => one.webContents === contents);

	it("are its card's, a page's and its guard's alike, and follow it", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([place(page, WHOLE)], () => true);
		expect(viewOf(page)?.radius).toBe(10);
		expect(viewOf(views.overlayOf(page)[0])?.radius).toBe(10);
		views.lay([{ ...place(page, WHOLE), radius: 13 }], () => true);
		expect(viewOf(page)?.radius).toBe(13);
		expect(viewOf(views.overlayOf(page)[0])?.radius).toBe(13);
	});

	it("are not a pin's mark's, which is no card", () => {
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		const mark = { x: 310, y: 90, width: 20, height: 20 };
		views.lay(
			[
				place(page, {
					state: "shown",
					boxes: { kind: "marks", rects: [mark] },
				}),
			],
			() => false,
		);
		expect(viewOf(views.overlayOf(page)[0])?.radius).toBe(0);
	});
});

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
			// The keys are in a comment's field.
			focusOnNavigation: false,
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
		const overlay = fake(views.overlayOf(page)[0]!);
		overlay.heard.get("focus")?.();
		expect(focusHost).not.toHaveBeenCalled();
		await loopTurn();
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

describe("a page's overlay whose page does not load", () => {
	const failed = "a page's overlay did not load";
	const said = async (end: boolean): Promise<string> => {
		const error = hushed("error");
		loading.held = true;
		try {
			const { views } = setUp();
			const page = views.make("persist:devhub-browser");
			views.lay([place(page, WHOLE)], () => true);
			const overlay = fake(views.overlayOf(page)[0]!);
			if (end) views.lay([place(page, undefined)], () => false);
			overlay.failLoad(new Error("ERR_FAILED"));
			await loopTurn();
			return error.mock.calls.flat().join("\n");
		} finally {
			loading.held = false;
			error.mockRestore();
		}
	};

	it("is said", async () => {
		expect(await said(false)).toContain(failed);
	});

	it("is no fault once it is let go of, whose load that ends", async () => {
		expect(await said(true)).toBe("");
	});
});

describe("a page's overlay over a page no Agent operates", () => {
	const MARKS = [
		{ x: 340, y: 120, width: 24, height: 25 },
		{ x: 700, y: 400, width: 24, height: 25 },
	];
	const marks = (
		rects: readonly (typeof RECT)[],
		state: "shown" | "kept" = "shown",
	) => ({ state, boxes: { kind: "marks", rects } }) as const;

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

describe("a covered page (rule f)", () => {
	const OTHER = { x: 920, y: 80, width: 600, height: 500 };
	const live = (page: Electron.WebContents, rect = RECT): LaidPage => ({
		contents: page,
		rect,
		radius: 10,
		visible: true,
	});
	const covered = (page: Electron.WebContents, rect = RECT): LaidPage => ({
		contents: page,
		rect,
		radius: 10,
		visible: false,
		covered: true,
	});
	const viewOf = (page: Electron.WebContents) =>
		made.find((one) => one.webContents === (page as unknown));
	/** Let the answered captures be heard. */
	const settle = () => vi.advanceTimersByTimeAsync(0);

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("is hidden at once, before its still comes, its still asked for first, drawing", () => {
		vi.useFakeTimers();
		const { views, stillTaken } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([live(page)], () => false);
		events.length = 0;
		views.lay([covered(page)], () => false);
		const id = String(fake(page).id);
		// No `stayHidden`: the capture keeps the page drawing while hidden.
		expect(events).toEqual([`capture ${id} []`, `hide ${id}`]);
		expect(viewOf(page)?.visible).toBe(false);
		expect(views.pageOnScreen(page)).toBe(false);
		expect(stillTaken).not.toHaveBeenCalled();
	});

	it("is at its place while covered, and live there at once", () => {
		vi.useFakeTimers();
		const { views } = setUp();
		const OTHER_RECT = { x: 920, y: 80, width: 600, height: 500 };
		const page = views.make("persist:devhub-browser");
		// First laid while something floats: at its place, hidden.
		views.lay([covered(page)], () => false);
		expect(viewOf(page)?.bounds).toEqual(RECT);
		expect(viewOf(page)?.visible).toBe(false);
		// Moved while covered: its view follows, so its still is its size.
		views.lay([covered(page, OTHER_RECT)], () => false);
		expect(viewOf(page)?.bounds).toEqual(OTHER_RECT);
		views.lay([live(page, OTHER_RECT)], () => false);
		expect(viewOf(page)?.bounds).toEqual(OTHER_RECT);
		expect(viewOf(page)?.visible).toBe(true);
	});

	it("is never shown live while covered, whatever else is said of it", () => {
		vi.useFakeTimers();
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([{ ...covered(page), visible: true }], () => false);
		expect(viewOf(page)?.visible).toBe(false);
	});

	it("sends its still with the place it was taken for, once per covering", async () => {
		vi.useFakeTimers();
		const { views, stillTaken } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([covered(page)], () => false);
		views.lay([covered(page)], () => false);
		expect(fake(page).captures).toHaveLength(1);
		fake(page).captures[0]!({ url: "data:image/png;base64,AA" });
		await settle();
		expect(stillTaken).toHaveBeenCalledWith(
			page,
			"data:image/png;base64,AA",
			RECT,
		);
		views.lay([covered(page)], () => false);
		expect(fake(page).captures).toHaveLength(1);
	});

	it("takes its still again once the page under it has loaded another", async () => {
		vi.useFakeTimers();
		const { views, stillTaken } = setUp();
		const page = views.make("persist:devhub-browser");
		const loaded = () => fake(page).heard.get("did-stop-loading")?.();
		views.lay([live(page)], () => false);
		loaded();
		expect(fake(page).captures).toHaveLength(0);
		views.lay([covered(page)], () => false);
		loaded();
		expect(fake(page).captures).toHaveLength(2);
		fake(page).captures[0]!({ url: "data:before" });
		fake(page).captures[1]!({ url: "data:after" });
		await settle();
		expect(stillTaken).toHaveBeenCalledTimes(1);
		expect(stillTaken).toHaveBeenCalledWith(page, "data:after", RECT);
	});

	it("takes each page's own still, side by side", async () => {
		vi.useFakeTimers();
		const { views, stillTaken } = setUp();
		const left = views.make("persist:devhub-browser");
		const right = views.make("persist:devhub-browser");
		views.lay([live(left), live(right, OTHER)], () => false);
		views.lay([covered(left), covered(right, OTHER)], () => false);
		expect(viewOf(left)?.visible).toBe(false);
		expect(viewOf(right)?.visible).toBe(false);
		fake(right).captures[0]!({ url: "data:right" });
		fake(left).captures[0]!({ url: "data:left" });
		await settle();
		expect(stillTaken).toHaveBeenCalledWith(right, "data:right", OTHER);
		expect(stillTaken).toHaveBeenCalledWith(left, "data:left", RECT);
	});

	it("takes its still again once it moved, left the screen or was live, and drops one that comes late", async () => {
		vi.useFakeTimers();
		const { views, stillTaken } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([covered(page)], () => false);
		// Moved, a still of the old place on its way.
		views.lay([covered(page, OTHER)], () => false);
		expect(fake(page).captures).toHaveLength(2);
		fake(page).captures[0]!({ url: "data:old" });
		await settle();
		expect(stillTaken).not.toHaveBeenCalled();
		// Off the screen, and back at the same place, still covered.
		views.lay([], () => false);
		views.lay([covered(page, OTHER)], () => false);
		expect(fake(page).captures).toHaveLength(3);
		// Live, then covered again at the same place.
		views.lay([live(page, OTHER)], () => false);
		views.lay([covered(page, OTHER)], () => false);
		expect(fake(page).captures).toHaveLength(4);
		fake(page).captures[3]!({ url: "data:now" });
		await settle();
		expect(stillTaken).toHaveBeenCalledTimes(1);
		expect(stillTaken).toHaveBeenCalledWith(page, "data:now", OTHER);
	});

	it("says a capture that fails, comes back empty or never answers, and asks again a few times", async () => {
		vi.useFakeTimers();
		const said = hushed("error");
		const { views, stillTaken } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([covered(page)], () => false);
		fake(page).captures[0]!({ url: "" });
		await settle();
		expect(said).toHaveBeenCalledTimes(1);
		expect(String(said.mock.calls[0]?.[0])).toMatch(
			new RegExp(
				`try 1 of ${String(STILL_TRIES)}.*empty image.*asked again`,
				"u",
			),
		);
		await vi.advanceTimersByTimeAsync(stillRetryDelay(1));
		expect(fake(page).captures).toHaveLength(2);
		fake(page).captures[1]!(new Error("no surface"));
		await settle();
		expect(String(said.mock.calls[1]?.[0])).toMatch(/try 2 .*no surface/u);
		await vi.advanceTimersByTimeAsync(stillRetryDelay(2));
		expect(fake(page).captures).toHaveLength(3);
		await vi.advanceTimersByTimeAsync(STILL_TIMEOUT_MS);
		expect(String(said.mock.calls[2]?.[0])).toMatch(
			/try 3 .*did not answer.*plain surface/u,
		);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fake(page).captures).toHaveLength(3);
		expect(stillTaken).not.toHaveBeenCalled();
		expect(viewOf(page)?.visible).toBe(false);
	});

	it("asks no more once its page is live again", async () => {
		vi.useFakeTimers();
		hushed("error");
		const { views } = setUp();
		const page = views.make("persist:devhub-browser");
		views.lay([covered(page)], () => false);
		fake(page).captures[0]!({ url: "" });
		await settle();
		views.lay([live(page)], () => false);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fake(page).captures).toHaveLength(1);
		expect(viewOf(page)?.visible).toBe(true);
	});
});
