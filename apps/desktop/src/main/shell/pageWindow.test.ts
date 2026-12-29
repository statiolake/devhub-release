/** What every window with one page of its own does (`pageWindow.ts`). */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { displays } from "./displays.testKit.js";
import { FakeWindow } from "./pageWindow.testKit.js";

vi.mock("../electron.js", async () => import("./pageWindow.testKit.js"));

const { PageWindow, pageWindows } = await import("./pageWindow.js");

const closed = vi.fn();
const loading = vi.fn();
const page = new PageWindow({
	page: "example",
	title: "Example",
	label: "例",
	width: 600,
	height: 400,
	minWidth: 300,
	minHeight: 200,
	loading,
	closed,
});
const last = () => FakeWindow.made.at(-1)!;

beforeEach(() => {
	displays.now = [{ x: 0, y: 0, width: 1440, height: 900 }];
	page.close();
	vi.clearAllMocks();
	FakeWindow.made = [];
});

describe("a window with one page", () => {
	it("is one of the page windows, with its page and size", () => {
		expect(pageWindows()).toEqual([page]);
		page.show("/preload.js", "Section");
		expect(last().url).toBe("devhub-app://shell/example.html#Section");
		expect(last().options).toMatchObject({
			title: "Example",
			minWidth: 300,
			minHeight: 200,
		});
	});

	it("comes back when it is minimised", () => {
		page.toggle("/preload.js");
		last().minimized = true;
		page.toggle("/preload.js");
		expect(last().restore).toHaveBeenCalledOnce();
		expect(last().focus).toHaveBeenCalledOnce();
		expect(FakeWindow.made).toHaveLength(1);
	});

	it("opens where it last was, and whole on the nearest screen when that one has gone", () => {
		page.show("/preload.js");
		expect(last().options).toMatchObject({ width: 600, height: 400 });
		last().movedTo({ x: 40, y: 50, width: 700, height: 500 });
		page.close();
		expect(closed).toHaveBeenCalledOnce();
		page.show("/preload.js");
		expect(last().options).toMatchObject({
			x: 40,
			y: 50,
			width: 700,
			height: 500,
		});
		page.close();
		displays.now = [{ x: 0, y: 0, width: 600, height: 520 }];
		page.show("/preload.js");
		expect(last().options).toMatchObject({
			x: 0,
			y: 20,
			width: 600,
			height: 500,
		});
	});

	it("says each time its page starts loading", () => {
		page.show("/preload.js");
		last().webContents.emit("did-start-loading");
		expect(loading).toHaveBeenCalledOnce();
	});

	it("is waited for until its page has let it close", async () => {
		page.show("/preload.js");
		const window = last();
		const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
		let over = false;
		const closing = page.closed().then(() => {
			over = true;
		});
		await Promise.resolve();
		expect(close).toHaveBeenCalledOnce();
		expect(over).toBe(false);
		close.mockRestore();
		window.close();
		await closing;
		await page.closed();
	});
});
