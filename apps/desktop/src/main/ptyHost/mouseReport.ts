/**
 * The mouse over a terminal, as its program asked to be told it (xterm's
 * reports): what the page says the person did (`MouseInput`), by the modes
 * the program set in the view's engine. The one place that knows how a
 * report is written, and which are written at all.
 */

import type { MouseInput } from "../../ipc/terminalControl.js";

/** What a program asked for. */
export interface MouseModes {
	/**
	 * 0 nothing; 9 presses alone; 1000 releases and the wheel too; 1002 a
	 * move with a button held; 1003 every move.
	 */
	readonly tracking: number;
	/** SGR reports (1006); else the old ones, a character a number. */
	readonly sgr: boolean;
	/** The old ones' characters in UTF-8 (1005); else a byte each. */
	readonly utf8: boolean;
}

/** The wheel is a button to a program: up, down. */
const WHEEL = { "wheel-up": 64, "wheel-down": 65 } as const;

/** The bytes of `input`, or nothing when the program asked for none of its kind. */
export function mouseReport(
	input: MouseInput,
	{ tracking, sgr, utf8 }: MouseModes,
): Uint8Array | undefined {
	const { action } = input;
	if (tracking === 0) return undefined;
	if (tracking === 9 && action !== "press") return undefined;
	if (
		action === "move" &&
		tracking < (input.button === undefined ? 1003 : 1002)
	)
		return undefined;
	const mods =
		tracking === 9
			? 0
			: (input.shift ? 4 : 0) + (input.alt ? 8 : 0) + (input.ctrl ? 16 : 0);
	// 3 is no button: a move with none held and, in the old reports, which
	// button was let go of is not said.
	const code =
		mods +
		(action === "press"
			? input.button
			: action === "release"
				? sgr
					? input.button
					: 3
				: action === "move"
					? 32 + (input.button ?? 3)
					: WHEEL[action]);
	const x = input.x + 1;
	const y = input.y + 1;
	const times = "times" in input ? input.times : 1;
	if (sgr)
		return new TextEncoder().encode(
			`\x1b[<${String(code)};${String(x)};${String(y)}${action === "release" ? "m" : "M"}`.repeat(
				times,
			),
		);
	// Past these a character, of one byte or of two, cannot say where.
	const most = utf8 ? 2015 : 223;
	if (x > most || y > most) return undefined;
	const one = `\x1b[M${String.fromCharCode(32 + code, 32 + x, 32 + y)}`;
	return Uint8Array.from(
		Buffer.from(one.repeat(times), utf8 ? "utf8" : "latin1"),
	);
}
