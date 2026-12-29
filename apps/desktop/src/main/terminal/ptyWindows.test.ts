import { describe, expect, it } from "vitest";
import { FIELD_SEPARATOR } from "./command.js";
import { ptyWindowsFrom } from "./ptyWindows.js";

/** A PTY window as tmux lists it: `pid` and whether its pane is dead. */
const listed = (id: string, pid: string, dead: "0" | "1") => {
	const fields = Array.from({ length: 21 }, () => "");
	fields[0] = "pty";
	fields[1] = id;
	fields[6] = pid;
	fields[10] = dead;
	return fields.join(FIELD_SEPARATOR);
};

describe("a PTY window's process", () => {
	it("is named while its program runs, and not once it has ended: tmux still says the old pid, which may be another program's by then", () => {
		const windows = ptyWindowsFrom([
			listed("ra0000001", "4242", "0"),
			listed("ra0000002", "4242", "1"),
			listed("ra0000003", "", "0"),
		]);
		expect(windows.map((one) => one.pid)).toEqual([4242, undefined, undefined]);
		expect(windows.map((one) => one.exited !== undefined)).toEqual([
			false,
			true,
			false,
		]);
	});
});
