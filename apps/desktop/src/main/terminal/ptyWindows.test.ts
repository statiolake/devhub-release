import { describe, expect, it } from "vitest";
import { aNumberedPtyId } from "../../model/ids.testKit.js";
import { FIELD_SEPARATOR } from "./command.js";
import { ptyWindowsFrom } from "./ptyWindows.js";

const ONE = aNumberedPtyId(1);
const TWO = aNumberedPtyId(2);
const THREE = aNumberedPtyId(3);

const listed = (id: string, pid: string, dead: "0" | "1", pane = "%1") => {
	const fields = Array.from({ length: 22 }, () => "");
	fields[0] = "pty";
	fields[1] = id;
	fields[2] = pane;
	fields[5] = "terminal";
	fields[7] = pid;
	fields[11] = dead;
	return fields.join(FIELD_SEPARATOR);
};

describe("a PTY window's process", () => {
	it("is named while its program runs, and not once it has ended: tmux still says the old pid, which may be another program's by then", () => {
		const { windows } = ptyWindowsFrom([
			listed(ONE, "4242", "0"),
			listed(TWO, "4242", "1"),
			listed(THREE, "", "0"),
		]);
		expect(windows.map((one) => one.pid)).toEqual([4242, undefined, undefined]);
		expect(windows.map((one) => one.exited !== undefined)).toEqual([
			false,
			true,
			false,
		]);
	});
});

describe("the listing of every PTY window", () => {
	it("has the others whatever one record of it is, and says what that broke", () => {
		const { windows, unread } = ptyWindowsFrom([
			listed(ONE, "1", "0"),
			["pty", TWO, "%2"].join(FIELD_SEPARATOR),
			"the rest of a record",
			listed(THREE, "3", "0"),
		]);
		expect(windows.map((one) => one.id)).toEqual([ONE, THREE]);
		expect(unread).toHaveLength(2);
	});

	it("has a PTY once, as the pane made first, whatever stands beside it", () => {
		const { windows, unread } = ptyWindowsFrom([
			listed(ONE, "10", "0", "%10"),
			listed(TWO, "4", "0", "%4"),
			listed(ONE, "9", "0", "%9"),
		]);
		expect(windows.map(({ id, pane }) => [id, pane])).toEqual([
			[ONE, "%9"],
			[TWO, "%4"],
		]);
		expect(unread).toEqual([]);
	});
});
