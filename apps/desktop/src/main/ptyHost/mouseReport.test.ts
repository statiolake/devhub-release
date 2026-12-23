/** What a program is told of the mouse, by what it asked for. */

import { describe, expect, it } from "vitest";
import type { MouseInput } from "../../ipc/terminalControl.js";
import { mouseReport } from "./mouseReport.js";

const at = { x: 4, y: 2, shift: false, alt: false, ctrl: false };
const press: MouseInput = { ...at, action: "press", button: 0 };
const release: MouseInput = { ...at, action: "release", button: 0 };
const drag: MouseInput = { ...at, action: "move", button: 0 };
const move: MouseInput = { ...at, action: "move", button: undefined };
const wheel: MouseInput = { ...at, action: "wheel-up", times: 1 };

const told = (
	input: MouseInput,
	tracking: number,
	sgr = true,
	utf8 = false,
) => {
	const bytes = mouseReport(input, { tracking, sgr, utf8 });
	return bytes === undefined
		? undefined
		: String.fromCharCode(...bytes).replaceAll("\x1b", "ESC");
};

describe("a mouse report", () => {
	it("is SGR's when the program asked for it: button, keys held, column and row from 1", () => {
		expect(told(press, 1000)).toBe("ESC[<0;5;3M");
		expect(told(release, 1000)).toBe("ESC[<0;5;3m");
		expect(told(wheel, 1000)).toBe("ESC[<64;5;3M");
		expect(told({ ...at, action: "wheel-down", times: 2 }, 1000)).toBe(
			"ESC[<65;5;3MESC[<65;5;3M",
		);
		expect(told({ ...press, button: 2, ctrl: true, alt: true }, 1000)).toBe(
			"ESC[<26;5;3M",
		);
	});

	it("is the old one's otherwise, which cannot say which button went or a column past 223", () => {
		expect(told(press, 1000, false)).toBe("ESC[M %#");
		expect(told(release, 1000, false)).toBe("ESC[M#%#");
		expect(told(wheel, 1000, false)).toBe("ESC[M`%#");
		expect(told({ ...press, x: 223 }, 1000, false)).toBeUndefined();
		expect(told({ ...press, x: 223 }, 1000)).toBe("ESC[<0;224;3M");
	});

	it("is the old one's in UTF-8 when asked for, which reaches column 2015", () => {
		expect(told(press, 1000, false, true)).toBe("ESC[M %#");
		// Column 224 is U+0100, two bytes.
		expect(told({ ...press, x: 223 }, 1000, false, true)).toBe(
			"ESC[M \u00c4\u0080#",
		);
		expect(told({ ...press, x: 2015 }, 1000, false, true)).toBeUndefined();
	});

	it("is written only of what was asked for", () => {
		const asked = (tracking: number) =>
			Object.entries({ press, release, wheel, drag, move })
				.filter(([, input]) => told(input, tracking) !== undefined)
				.map(([name]) => name);
		expect(asked(0)).toEqual([]);
		expect(asked(9)).toEqual(["press"]);
		expect(asked(1000)).toEqual(["press", "release", "wheel"]);
		expect(asked(1002)).toEqual(["press", "release", "wheel", "drag"]);
		expect(asked(1003)).toEqual(["press", "release", "wheel", "drag", "move"]);
		expect(told(drag, 1002)).toBe("ESC[<32;5;3M");
		expect(told(move, 1003)).toBe("ESC[<35;5;3M");
	});
});
