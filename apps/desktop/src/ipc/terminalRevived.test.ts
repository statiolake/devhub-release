import { describe, expect, it } from "vitest";
import { revivedKey, revivesSurface } from "./terminal.js";

describe("a terminal told to attach again", () => {
	it("with a key, is only the surface that key names", () => {
		expect(revivesSurface("pane-a", "pane-a")).toBe(true);
		expect(revivesSurface("pane-a", "pane-b")).toBe(false);
	});

	it("with no key, is every surface: Restart Terminals", () => {
		expect(revivesSurface(undefined, "pane-a")).toBe(true);
	});

	it("reads a key only from a string", () => {
		expect(revivedKey("pane-a")).toBe("pane-a");
		expect(revivedKey(undefined)).toBeUndefined();
		expect(revivedKey(7)).toBeUndefined();
	});
});
