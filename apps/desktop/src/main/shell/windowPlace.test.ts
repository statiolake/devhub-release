/** Where a window opens (`windowPlace.ts`), and the main one's across runs (`mainWindowPlace.ts`). */

import { hushed } from "../../model/console.testKit.js";
import { EventEmitter } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type MockInstance,
	vi,
} from "vitest";
import { displays } from "./displays.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const LAPTOP = { x: 0, y: 25, width: 1440, height: 875 };
const DESK = { x: 1440, y: 0, width: 2560, height: 1440 };

vi.mock("../electron.js", async () => ({
	electron: {
		screen: (await import("./displays.testKit.js")).screen,
	},
}));

const { WindowPlace } = await import("./windowPlace.js");
const { mainWindowPlace } = await import("./mainWindowPlace.js");
const { CoalescedFile } = await import("../storage/coalescedFile.js");
const { flushUnwrittenFiles } = await import("../storage/unwrittenFiles.js");
type Placed = import("./windowPlace.js").PlacedWindow;

class FakeWindow extends EventEmitter {
	bounds = { x: 100, y: 100, width: 1200, height: 700 };
	fills: Placed["fills"] = "nothing";
	minimized = false;
	readonly isDestroyed = () => false;
	readonly isMinimized = () => this.minimized;
	readonly isMaximized = () => this.fills === "area";
	readonly isFullScreen = () => this.fills === "screen";
	readonly getNormalBounds = () => this.bounds;
	readonly maximize = vi.fn();
	readonly setFullScreen = vi.fn();
	movedTo(bounds: Electron.Rectangle): void {
		this.bounds = bounds;
		this.emit("move");
		vi.advanceTimersByTime(500);
	}
	/** As a window manager may do it: the display's rectangle first, then its word. */
	filled(fills: Placed["fills"], area: Electron.Rectangle): void {
		this.bounds = area;
		this.emit("resize");
		vi.advanceTimersByTime(100);
		this.fills = fills;
		this.emit("resize");
		vi.advanceTimersByTime(500);
	}
}

function follow(place: InstanceType<typeof WindowPlace>): FakeWindow {
	const window = new FakeWindow();
	place.follow(fakeOf<Electron.BrowserWindow>("BrowserWindow", window));
	window.emit("show");
	return window;
}

const SIZE = { width: 1440, height: 900 };

beforeEach(() => {
	vi.useFakeTimers();
	displays.now = [LAPTOP, DESK];
});
afterEach(() => {
	vi.useRealTimers();
});

describe("where a window opens", () => {
	it("is no place of its own at first, only a size, no larger than the display", () => {
		displays.now = [DESK];
		expect(new WindowPlace(SIZE).opening()).toEqual(SIZE);
		displays.now = [LAPTOP];
		expect(new WindowPlace(SIZE).opening()).toEqual({
			width: 1440,
			height: 875,
		});
	});

	it("is exactly where it was left while its display is there, off its edge too", () => {
		const place = new WindowPlace(SIZE);
		const left = { x: 3800, y: 900, width: 1300, height: 800 };
		follow(place).movedTo(left);
		expect(place.opening()).toEqual(left);
	});

	it("is whole on the nearest display when its own has gone", () => {
		const place = new WindowPlace(SIZE);
		follow(place).movedTo({ x: 1500, y: 300, width: 2000, height: 700 });
		displays.now = [LAPTOP];
		expect(place.opening()).toEqual({ x: 0, y: 200, width: 1440, height: 700 });
		// It comes back: so does the place.
		displays.now = [LAPTOP, DESK];
		expect(place.opening()).toEqual({
			x: 1500,
			y: 300,
			width: 2000,
			height: 700,
		});
	});

	it("fills its display again as it appears, not before, and goes back to its own size", () => {
		for (const [fills, filled, not] of [
			["area", "maximize", "setFullScreen"],
			["screen", "setFullScreen", "maximize"],
		] as const) {
			const place = new WindowPlace(SIZE);
			const before = follow(place);
			const own = before.bounds;
			before.filled(fills, LAPTOP);
			expect(place.opening()).toEqual(own);
			const window = new FakeWindow();
			place.follow(fakeOf<Electron.BrowserWindow>("BrowserWindow", window));
			expect(window[filled]).not.toHaveBeenCalled();
			window.emit("show");
			expect(window[filled]).toHaveBeenCalledOnce();
			expect(window[not]).not.toHaveBeenCalled();
		}
	});

	it("is not where it is while it is minimised", () => {
		const place = new WindowPlace(SIZE);
		const window = follow(place);
		window.movedTo({ x: 10, y: 30, width: 900, height: 600 });
		window.minimized = true;
		window.movedTo({ x: -32000, y: -32000, width: 160, height: 28 });
		expect(place.opening()).toMatchObject({ x: 10, y: 30 });
	});
});

describe("the main window's place", () => {
	let folder: string;
	let path: string;
	/** Every write begun, each settling as it ends. */
	let writes: MockInstance<() => Promise<void>>;
	beforeEach(() => {
		writes = vi.spyOn(CoalescedFile.prototype, "written");
		folder = mkdtempSync(join(tmpdir(), "window-place-"));
		mkdirSync(join(folder, "devhub"));
		path = join(folder, "devhub", "window.json");
	});
	afterEach(async () => {
		// One that a flush overtook may still be putting its staged file here.
		await Promise.allSettled(writes.mock.results.map(({ value }) => value));
		writes.mockRestore();
		rmSync(folder, { recursive: true, force: true });
	});

	it("is there in the next run, written once it moved and not for being opened", () => {
		const { place, refused } = mainWindowPlace(folder);
		expect(refused).toBeUndefined();
		const window = follow(place);
		flushUnwrittenFiles(() => undefined);
		expect(existsSync(path)).toBe(false);
		const at = { x: 200, y: 60, width: 1000, height: 640 };
		window.bounds = at;
		window.emit("move");
		flushUnwrittenFiles(() => undefined);
		expect(existsSync(path)).toBe(false);
		// Closed before it has settled: where it is now is where it was.
		window.emit("close");
		flushUnwrittenFiles(() => undefined);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			bounds: at,
			area: LAPTOP,
			fills: "nothing",
		});
		expect(mainWindowPlace(folder).place.opening()).toEqual(at);
	});

	it("is the first size when the file does not read, which is said", () => {
		hushed("warn");
		for (const text of [
			"{",
			"null",
			JSON.stringify({ bounds: LAPTOP, area: LAPTOP, fills: "wall" }),
			JSON.stringify({
				bounds: { ...LAPTOP, width: 0 },
				area: LAPTOP,
				fills: "nothing",
			}),
			JSON.stringify({
				bounds: { ...LAPTOP, x: 0.5 },
				area: LAPTOP,
				fills: "nothing",
			}),
		]) {
			writeFileSync(path, text);
			const { place, refused } = mainWindowPlace(folder);
			expect(place.opening()).toEqual({ width: 1440, height: 875 });
			expect(refused?.detail).toContain("ウインドウは最初の大きさで開きました");
		}
		// One that cannot be opened at all (here a folder) stops nothing either.
		rmSync(path, { force: true });
		mkdirSync(path);
		expect(mainWindowPlace(folder).refused?.summary).toContain(
			"開けませんでした",
		);
		vi.restoreAllMocks();
	});
});
