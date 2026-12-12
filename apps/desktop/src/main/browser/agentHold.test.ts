import { describe, expect, it } from "vitest";
import {
	applyHolds,
	heldPageCount,
	heldTabs,
	keepAppAwakeWith,
} from "./agentHold.js";
import type { BrowserTab } from "./types.js";

/** A tab whose debugger has `clients` Agent clients, and what was done to it. */
function tab(id: number, clients: number, openerId?: number) {
	const done = { throttled: true, visible: false };
	const one = {
		id,
		clients,
		...(openerId === undefined ? {} : { openerId }),
		done,
		contents: {
			isDestroyed: () => false,
			getType: () => "webview",
			hostWebContents: null,
			setBackgroundThrottling: (on: boolean) => {
				done.throttled = on;
			},
			// Electron's channel to a guest's page for its visibility.
			_sendInternal: (channel: string, state: string) => {
				if (channel === "GUEST_INSTANCE_VISIBILITY_CHANGE")
					done.visible = state === "visible";
			},
		},
		mux: {
			hasClients: () => one.clients > 0,
		},
	};
	return one;
}
const asTabs = (tabs: ReturnType<typeof tab>[]) =>
	tabs as unknown as BrowserTab[];

describe("a page an Agent works on", () => {
	it("is the tab with an Agent's client, and a popup it opened", () => {
		const driven = tab(1, 1);
		const popup = tab(2, 0, 1);
		const popupOfPopup = tab(3, 0, 2);
		const own = tab(4, 0);
		const ownPopup = tab(5, 0, 4);
		const held = heldTabs(asTabs([driven, popup, popupOfPopup, own, ownPopup]));
		expect([...held].map((one) => one.id).sort()).toEqual([1, 2, 3]);
	});

	it("is unthrottled and told it is visible while held, and given back when the hold ends", () => {
		const driven = tab(1, 1);
		const own = tab(2, 0);
		const tabs = asTabs([driven, own]);
		applyHolds(tabs);
		expect(driven.done).toEqual({ throttled: false, visible: true });
		expect(own.done).toEqual({ throttled: true, visible: false });
		driven.clients = 0;
		applyHolds(tabs);
		// Throttled again, and told what its window says: none here, so
		// visible.
		expect(driven.done).toEqual({ throttled: true, visible: true });
		expect(heldPageCount()).toBe(0);
	});

	it("is not told by Electron that its window hid while held, and is told what the window last said once let go", () => {
		const driven = tab(1, 1);
		const tabs = asTabs([driven]);
		applyHolds(tabs);
		expect(driven.done.visible).toBe(true);
		// The window hides: Electron tells its guests.
		const contents = driven.contents as unknown as {
			_sendInternal: (channel: string, state: string) => void;
		};
		contents._sendInternal("GUEST_INSTANCE_VISIBILITY_CHANGE", "hidden");
		expect(driven.done.visible).toBe(true);
		driven.clients = 0;
		applyHolds(tabs);
		expect(driven.done).toEqual({ throttled: true, visible: false });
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
			const a = tab(1, 1);
			const b = tab(2, 1);
			applyHolds(asTabs([a]));
			applyHolds(asTabs([b]));
			expect(started).toEqual([1]);
			a.clients = 0;
			applyHolds(asTabs([a]));
			expect(stopped).toEqual([]);
			// A closed tab is let go.
			applyHolds(asTabs([]), asTabs([b]));
			expect(stopped).toEqual([1]);
			expect(heldPageCount()).toBe(0);
		} finally {
			keepAppAwakeWith(undefined);
		}
	});
});
