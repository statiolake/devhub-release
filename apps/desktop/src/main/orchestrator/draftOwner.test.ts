import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createDraftOwnerWatch } from "./draftOwner.js";

describe("the page that owns the draft list", () => {
	const nav = { isMainFrame: true, isSameDocument: false };

	it.each([
		[
			"loads afresh",
			(page: EventEmitter) => page.emit("did-start-navigation", nav),
		],
		["crashes", (page: EventEmitter) => page.emit("render-process-gone")],
		["is destroyed", (page: EventEmitter) => page.emit("destroyed")],
	])("empties the list when it %s", (_name, act) => {
		const clear = vi.fn();
		const page = new EventEmitter();
		createDraftOwnerWatch(clear)(page);
		act(page);
		expect(clear).toHaveBeenCalledTimes(1);
	});

	it("keeps the list over a navigation inside the page or a subframe", () => {
		const clear = vi.fn();
		const page = new EventEmitter();
		createDraftOwnerWatch(clear)(page);
		page.emit("did-start-navigation", { ...nav, isSameDocument: true });
		page.emit("did-start-navigation", { ...nav, isMainFrame: false });
		expect(clear).not.toHaveBeenCalled();
	});

	it("watches a page once, however often it reports", () => {
		const clear = vi.fn();
		const watch = createDraftOwnerWatch(clear);
		const page = new EventEmitter();
		watch(page);
		watch(page);
		page.emit("render-process-gone");
		expect(clear).toHaveBeenCalledTimes(1);
	});
});
