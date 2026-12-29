/** When a window of DevHub's appears by itself (`firstPaint.ts`). */

import { hushed } from "../../model/console.testKit.js";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appearWithFirstPaint } from "./firstPaint.js";
import { resetLifecycleForTests, shutdown } from "./lifecycle.js";
import { fakeOf } from "../../model/fake.testKit.js";

class FakeWindow extends EventEmitter {
	readonly show = vi.fn(() => {
		this.emit("show");
	});
	readonly showInactive = vi.fn(() => {
		this.emit("show");
	});
}

function made(withoutKeys?: () => void): FakeWindow {
	const window = new FakeWindow();
	appearWithFirstPaint(
		fakeOf<Electron.BrowserWindow>("BrowserWindow", window),
		withoutKeys,
	);
	return window;
}

afterEach(() => {
	resetLifecycleForTests();
	vi.restoreAllMocks();
});

describe("a window's first appearance", () => {
	it("comes with its page's first paint, once", () => {
		const window = made();
		expect(window.show).not.toHaveBeenCalled();
		window.emit("ready-to-show");
		window.emit("ready-to-show");
		expect(window.show).toHaveBeenCalledTimes(1);
	});

	it("is not made again by the paint when a request showed it sooner", () => {
		const window = made();
		window.show();
		window.emit("ready-to-show");
		expect(window.show).toHaveBeenCalledTimes(1);
	});

	it("comes without the keyboard where that is asked, and says so once", () => {
		const withoutKeys = vi.fn();
		const window = made(withoutKeys);
		window.emit("ready-to-show");
		window.emit("ready-to-show");
		expect(window.showInactive).toHaveBeenCalledTimes(1);
		expect(window.show).not.toHaveBeenCalled();
		expect(withoutKeys).toHaveBeenCalledTimes(1);
	});

	it("owes no keyboard when a request showed it sooner", () => {
		const withoutKeys = vi.fn();
		const window = made(withoutKeys);
		window.show();
		window.emit("ready-to-show");
		expect(window.showInactive).not.toHaveBeenCalled();
		expect(withoutKeys).not.toHaveBeenCalled();
	});

	it("does not come once DevHub is quitting", async () => {
		hushed("log");
		const window = made();
		await shutdown({ stopping: [], stopped: [] }, { deadlineMs: 1_000 });
		window.emit("ready-to-show");
		expect(window.show).not.toHaveBeenCalled();
	});
});
