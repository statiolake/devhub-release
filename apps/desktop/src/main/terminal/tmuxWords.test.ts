import { describe, it, expect } from "vitest";
import { quoteWord } from "../pty/tmux/tmuxControl.js";
import { tmuxArgument, tmuxFormatText } from "./tmuxWords.js";

describe("tmuxArgument and tmuxFormatText", () => {
	it("write only a last ; otherwise, as \\;", () => {
		expect(tmuxArgument("a;b;")).toBe("a;b\\;");
		expect(tmuxArgument("#(x) #{pid} $HOME ;")).toBe("#(x) #{pid} $HOME \\;");
	});

	it("write each # tmux would expand twice, and one that begins a style once", () => {
		expect(tmuxFormatText("/w/a#(touch x)")).toBe("/w/a##(touch x)");
		expect(tmuxFormatText("b#{pid}c##")).toBe("b##{pid}c####");
		expect(tmuxFormatText("d#[x] ##[y] #")).toBe("d#[x] ##[y] ##");
		expect(tmuxFormatText("e#;")).toBe("e##\\;");
	});
});

describe("quoteWord", () => {
	// What tmux reads back from each was checked against tmux itself: a
	// pane started after `source-file` of these held the value byte for byte.
	it("quotes a word so tmux expands nothing in it", () => {
		expect(quoteWord("$HOME ~/x #{pane_id} ; {")).toBe(
			"'$HOME ~/x #{pane_id} ; {'",
		);
		expect(quoteWord("")).toBe("''");
	});

	it("writes a quote and a backslash outside the quotes", () => {
		expect(quoteWord("it's")).toBe("'it'\\''s'");
		expect(quoteWord("a\\\nb")).toBe("'a'\\\\'\nb'");
	});
});
