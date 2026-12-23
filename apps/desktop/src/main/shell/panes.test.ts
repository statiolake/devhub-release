/**
 * What the person's own line, key or press on the panes ends in (`panes.ts`):
 * what is shown, what a lock refuses, where the keyboard goes. The tree and
 * the service are `pane/treeLayout.test.ts`'s and `pane/paneService.test.ts`'s.
 */

import { describe, expect, it, vi } from "vitest";
import { PANE_CALLS } from "../../ipc/panes.js";
import { LockedRefusal, NothingThereRefusal } from "../../model/layoutTree.js";
import type { PaneAnswer } from "../pane/paneCall.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { Panes, type PanesPorts } from "./panes.js";
import { fakeOf } from "../../model/fake.testKit.js";

function world(inSidebar = false) {
	const said: BoardNotice[] = [];
	const tell = vi.fn();
	const placeOnSurface = vi.fn();
	const panes = new Panes(
		fakeOf<PanesPorts>("PanesPorts", {
			notices: noticesInto(said),
			keyboard: { inSidebar, placeOnSurface },
			pushes: { tell },
		}),
	);
	return { panes, said, tell, placeOnSurface };
}

const answered = (output: boolean): Promise<PaneAnswer> =>
	Promise.resolve({ message: "2 枚", output } as PaneAnswer);
const locked = () =>
	Promise.reject(new LockedRefusal("このタブはロックされています"));

describe("a line on the panes that ran", () => {
	it("shows what was asked for, and moves the keyboard nowhere", async () => {
		const { panes, said, placeOnSurface } = world(true);
		panes.run(answered(true));
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({ summary: "2 枚", level: "info" });
		expect(placeOnSurface).not.toHaveBeenCalled();
	});

	it("says nothing of a change made, and takes the keyboard out of the Sidebar", async () => {
		const { panes, said, placeOnSurface } = world(true);
		panes.run(answered(false));
		await vi.waitFor(() => expect(placeOnSurface).toHaveBeenCalledOnce());
		expect(said).toEqual([]);
	});
});

describe("a locked tab's refusal", () => {
	it("is its mark for a key, and its words for a line typed", async () => {
		const { panes, said, tell } = world();
		panes.run(locked(), true);
		await vi.waitFor(() =>
			expect(tell).toHaveBeenCalledExactlyOnceWith(
				PANE_CALLS.onKeyRefused,
				"lock",
			),
		);
		expect(said).toEqual([]);
		panes.run(locked());
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({
			summary: "このタブはロックされています",
			level: "info",
		});
		expect(tell).toHaveBeenCalledOnce();
	});

	it("goes on to who typed it where the words are theirs", async () => {
		const { panes, tell } = world();
		await expect(panes.lockMarked(false, locked())).rejects.toThrow(
			"ロックされています",
		);
		expect(tell).not.toHaveBeenCalled();
		await panes.lockMarked(true, locked());
		expect(tell).toHaveBeenCalledOnce();
	});
});

describe("a key with nothing there for it", () => {
	const nothing = () =>
		Promise.reject(new NothingThereRefusal("左にペーンはありません。"));

	it("is the pane's edge, no notice; typed, its words", async () => {
		const { panes, said, tell } = world();
		panes.run(nothing(), true);
		await vi.waitFor(() =>
			expect(tell).toHaveBeenCalledExactlyOnceWith(
				PANE_CALLS.onKeyRefused,
				"pane",
			),
		);
		expect(said).toEqual([]);
		panes.run(nothing());
		await vi.waitFor(() => expect(said).toHaveLength(1));
		expect(said[0]).toMatchObject({ level: "info" });
		expect(tell).toHaveBeenCalledOnce();
	});
});

describe("the browser's tabs", () => {
	it("ask nothing of a tree nobody has asked for yet", async () => {
		const { panes, said } = world();
		await panes.browserTabsChanged("550e8400-e29b-41d4-a716-446655440001");
		expect(said).toEqual([]);
	});
});
