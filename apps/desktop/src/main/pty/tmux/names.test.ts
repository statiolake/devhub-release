import { describe, expect, it } from "vitest";
import { ptyEnd } from "./names.js";

describe("how a PTY's program ended, as tmux says it", () => {
	it("is its exit status, or nothing where neither is said", () => {
		expect(ptyEnd("3", "")).toEqual({ code: 3, signal: null });
		expect(ptyEnd("", "")).toEqual({ code: null, signal: null });
	});

	it("names a signal the same way whichever machine the tmux is on", () => {
		// A Mac's tmux says the name, Linux's the number.
		for (const said of ["kill", "9"])
			expect(ptyEnd("", said)).toEqual({ code: null, signal: "SIGKILL" });
		expect(ptyEnd("", "31")).toEqual({ code: null, signal: "SIGSYS" });
		expect(ptyEnd("", "40")).toEqual({ code: null, signal: "40" });
	});
});
