/** The search's order, over rows and a clock of the test's own; what it finds in a real engine is `ptyView.test.ts`'s. */

import { expect, it } from "vitest";
import type { ControlToPage } from "../../ipc/terminalControl.js";
import { PtyFind } from "./ptyFind.js";
import type { VtPane } from "./vt/libghosttyVt.js";

/** A search for "x" from row 100 of a thousand, with one at each of `matches`. */
function searching(matches: Set<number>) {
	const HEIGHT = 1000;
	const said: Extract<ControlToPage, { kind: "found" }>[] = [];
	const due: (() => void)[] = [];
	let read = 0;
	let now = 0;
	const find = new PtyFind(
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
			clock: {
				after: (_ms, run) => {
					due.push(run);
					return () => undefined;
				},
			},
			// A row or so between two readings: a slice is a few of them.
			now: () => (now += 0.2),
		},
		{ query: "x", caseSensitive: false, word: false },
		100,
	);
	return {
		find,
		said,
		read: () => read,
		HEIGHT,
		finish: () => {
			for (let run = due.shift(); run !== undefined; run = due.shift()) run();
		},
	};
}

it("searches from where the person reads first, then what is under it", () => {
	const { said, read, HEIGHT, finish } = searching(new Set([90, 950]));
	// The first slice has the match at hand, its place among those found.
	expect(said).toHaveLength(1);
	expect(said[0]).toMatchObject({
		total: 1,
		complete: false,
		current: { index: 0, start: { x: 0, y: 90 } },
	});
	expect(read()).toBeLessThan(HEIGHT / 10);
	finish();
	// The rest came after, under it: it is still the one the person is on.
	expect(said.at(-1)).toMatchObject({
		total: 2,
		complete: true,
		current: { index: 0, start: { x: 0, y: 90 } },
	});
});

it("goes on in the new numbers when the oldest rows leave under a search", () => {
	const matches = new Set([90, 950]);
	const { find, said, finish } = searching(matches);
	matches.clear();
	for (const y of [80, 940]) matches.add(y);
	find.wrote(-10);
	finish();
	// Every word it said on the way, not the last alone, is in them.
	expect(said.slice(1).map(({ current }) => current?.start.y)).toEqual(
		said.slice(1).map(() => 80),
	);
	expect(said.at(-1)).toMatchObject({ total: 2, complete: true });
});
