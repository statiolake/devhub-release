import type { BrowserTabId } from "../../model/browserTabId.js";
import { anAgentId, aBrowserTabId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { applyHolds, heldPageCount, keepAppAwakeWith } from "./agentHold.js";
import type { BrowserTab } from "./types.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** A tab `clients` Agents operate (one or none), and what was done to it. */
function tab(id: BrowserTabId, clients: number) {
	const done = { throttled: true };
	const page = fakeOf<BrowserTab>("BrowserTab", {
		id,
		contents: {
			isDestroyed: () => false,
			setBackgroundThrottling: (on: boolean) => {
				done.throttled = on;
			},
		},
	});
	return { clients, done, page };
}
type Tab = ReturnType<typeof tab>;
/** The operated ones of `tabs`, as the model says them: each with `clients`, by "agent". */
const operated = (tabs: readonly Tab[]) =>
	new Map(
		tabs
			.filter((one) => one.clients > 0)
			.map((one) => [one.page, anAgentId("agent")]),
	);
/** `applyHolds` as the browser calls it: the operated tabs held. */
const hold = (tabs: readonly Tab[], gone: readonly Tab[] = []) =>
	applyHolds(
		tabs.map((one) => one.page),
		operated(tabs),
		gone.map((one) => one.page),
	);

describe("a page an Agent works on", () => {
	it("is unthrottled while held, and throttled again when the hold ends", () => {
		const driven = tab(aBrowserTabId(1), 1);
		const own = tab(aBrowserTabId(2), 0);
		const tabs = [driven, own];
		hold(tabs);
		expect(driven.done).toEqual({ throttled: false });
		expect(own.done).toEqual({ throttled: true });
		driven.clients = 0;
		hold(tabs);
		expect(driven.done).toEqual({ throttled: true });
		expect(heldPageCount()).toBe(0);
	});

	it("keeps the app awake while some page is held, and only then", () => {
		const started: number[] = [];
		const stopped: number[] = [];
		let next = 0;
		keepAppAwakeWith({
			start: () => {
				next += 1;
				started.push(next);
				return next;
			},
			stop: (id) => stopped.push(id),
		});
		try {
			const a = tab(aBrowserTabId(1), 1);
			const b = tab(aBrowserTabId(2), 1);
			hold([a]);
			hold([b]);
			expect(started).toEqual([1]);
			a.clients = 0;
			hold([a]);
			expect(stopped).toEqual([]);
			// A closed tab is let go.
			hold([], [b]);
			expect(stopped).toEqual([1]);
			expect(heldPageCount()).toBe(0);
		} finally {
			keepAppAwakeWith(undefined);
		}
	});
});
