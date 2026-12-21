import { describe, expect, it } from "vitest";

import {
	listedEnvironmentNames,
	serverEnvironmentSource,
	sessionEnvironmentSource,
	tmuxConfigWord,
} from "./tmux.js";

describe("listedEnvironmentNames", () => {
	it("reads each variable's name, those marked for removal included", () => {
		expect(
			listedEnvironmentNames(
				[
					"HOME=/home/user",
					"PATH=/usr/bin:/bin",
					"-GONE",
					"EMPTY=",
					"WITH_EQUALS=a=b",
					"",
				].join("\n"),
			),
		).toEqual(["HOME", "PATH", "GONE", "EMPTY", "WITH_EQUALS"]);
	});
});

describe("tmuxConfigWord", () => {
	// What tmux reads back from each was checked against tmux itself: a
	// pane started after `source-file` of these held the value byte for byte.
	it("quotes a word so tmux expands nothing in it", () => {
		expect(tmuxConfigWord("$HOME ~/x #{pane_id} ; {")).toBe(
			"'$HOME ~/x #{pane_id} ; {'",
		);
		expect(tmuxConfigWord("")).toBe("''");
	});

	it("writes a quote and a backslash outside the quotes", () => {
		expect(tmuxConfigWord("it's")).toBe("'it'\\''s'");
		expect(tmuxConfigWord("a\\\nb")).toBe("'a'\\\\'\nb'");
	});
});

describe("serverEnvironmentSource", () => {
	it("sets every variable and removes those the server holds and this DevHub does not", () => {
		expect(
			serverEnvironmentSource(
				{ PATH: "/opt/tools/bin:/usr/bin:/bin", HOME: "/home/user" },
				["HOME", "PATH", "STALE", "STALE"],
			),
		).toBe(
			[
				"set-environment -gu 'STALE'",
				"set-environment -g 'HOME' '/home/user'",
				"set-environment -g 'PATH' '/opt/tools/bin:/usr/bin:/bin'",
				"",
			].join("\n"),
		);
	});

	it("carries a value of any length and any line count", () => {
		const long = "x".repeat(64 * 1024);
		expect(serverEnvironmentSource({ LONG: long, LINES: "a\nb" }, [])).toBe(
			`set-environment -g 'LINES' 'a\nb'\nset-environment -g 'LONG' '${long}'\n`,
		);
	});
});

describe("sessionEnvironmentSource", () => {
	it("takes each variable off the PTY session's own environment", () => {
		expect(sessionEnvironmentSource(["B", "A", "B"])).toBe(
			[
				"set-environment -t '=devhub-pty:' -u 'A'",
				"set-environment -t '=devhub-pty:' -u 'B'",
				"",
			].join("\n"),
		);
	});
});
