/** The search's order, over rows and a clock of the test's own; what it finds in a real engine is `ptyView.test.ts`'s. */

import { expect, it } from "vitest";
import type { ControlToPage } from "../../ipc/terminalControl.js";
import { PtyFind } from "./ptyFind.js";
import type { VtPane } from "./vt/libghosttyVt.js";

it("searches from where the person reads first, then what is under it", () => {
	const HEIGHT = 1000;
	const matches = new Set([90, 950]);
	const said: Extract<ControlToPage, { kind: "found" }>[] = [];
	const due: (() => void)[] = [];
	let read = 0;
	let clock = 0;
	new PtyFind(
		{
			engine: () =>
				({
					screenRows: HEIGHT,
					rows: 40,
					viewport: { top: 61, back: HEIGHT - 101 },
				}) as VtPane,
			rows: () => ({
				width: 1,
				height: HEIGHT,
				cell: (_x, y) => {
					read++;
					return matches.has(y) ? "x" : ".";
				},
				wrapped: () => false,
			}),
			post: (message) => {
				if (message.kind === "found") said.push(message);
			},
			scroll: () => undefined,
			timers: { set: (fn) => due.push(fn), clear: () => undefined },
			// A row or so between two readings: a slice is a few of them.
			now: () => (clock += 0.2),
		},
		"x",
		{ caseSensitive: false, word: false },
		100,
	);
	// The first slice has the match at hand, its place among those found.
	expect(said).toHaveLength(1);
	expect(said[0]).toMatchObject({
		total: 1,
		complete: false,
		current: { index: 0, start: { x: 0, y: 90 } },
	});
	expect(read).toBeLessThan(HEIGHT / 10);
	for (let run = due.shift(); run !== undefined; run = due.shift()) run();
	// The rest came after, under it: it is still the one the person is on.
	expect(said.at(-1)).toMatchObject({
		total: 2,
		complete: true,
		current: { index: 0, start: { x: 0, y: 90 } },
	});
});
