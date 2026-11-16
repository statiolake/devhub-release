import { describe, expect, it } from "vitest";
import { AttachHold } from "./attachHold.js";

describe("calls made while a Neovim's attach is answered", () => {
	it("go in order once it is, and none is held otherwise", () => {
		const hold = new AttachHold();
		const sent: string[] = [];
		expect(hold.hold("tnv:1", () => sent.push("before"))).toBe(false);
		const end = hold.begin("tnv:1");
		expect(hold.hold("tnv:1", () => sent.push("click"))).toBe(true);
		expect(hold.hold("tnv:1", () => sent.push("O"))).toBe(true);
		expect(hold.hold("tnv:2", () => sent.push("other"))).toBe(false);
		expect(sent).toEqual([]);
		end();
		expect(sent).toEqual(["click", "O"]);
		expect(hold.hold("tnv:1", () => sent.push("after"))).toBe(false);
	});

	it("a second attach that began meanwhile keeps its own", () => {
		const hold = new AttachHold();
		const sent: string[] = [];
		const first = hold.begin("tnv:1");
		hold.hold("tnv:1", () => sent.push("one"));
		const second = hold.begin("tnv:1");
		hold.hold("tnv:1", () => sent.push("two"));
		first();
		expect(sent).toEqual(["one"]);
		expect(hold.hold("tnv:1", () => sent.push("three"))).toBe(true);
		second();
		expect(sent).toEqual(["one", "two", "three"]);
	});
});
