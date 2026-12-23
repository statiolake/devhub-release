import { describe, expect, it } from "vitest";
import { HeardState } from "./heardState.js";

describe("a state a page hears once, for whoever listens to it there", () => {
	it("tells who listens what it is told, and who comes later what was told last", async () => {
		const state = new HeardState<string>();
		const first: string[] = [];
		const late: string[] = [];
		const leave = state.listen((value) => first.push(value));
		expect(first).toEqual([]);
		state.told("one");
		state.told("two");
		state.listen((value) => late.push(value));
		// Once it has begun, never while it is being given the way to stop.
		expect(late).toEqual([]);
		await Promise.resolve();
		expect(late).toEqual(["two"]);
		leave();
		state.told("three");
		expect(first).toEqual(["one", "two"]);
		expect(late).toEqual(["two", "three"]);
	});
});
