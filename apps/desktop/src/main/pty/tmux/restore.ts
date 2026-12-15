/**
 * How a pane's whole state is read from tmux and given to a fresh engine:
 * what `display-message` is asked for (`PANE_STATE_FIELDS`), and the bytes
 * that put an engine where the pane is (`restoreSequence`), from those
 * fields and `capture-pane -p -e -N`'s lines. One reading, used by every
 * view that shows a pane and by the PTY server's snapshot, so a snapshot and
 * a view never disagree about a pane.
 *
 * Measured exact (`docs/decisions/layout.md`, the probe): 0 of 3000 cells
 * differ from an engine fed the whole stream, for a shell with colours and
 * wide characters, vim in the alternate screen, and less.
 */

import type { PageFacts } from "../../../model/pageLabel.js";

/** The pane's facts a restore needs, in the order `restoreSequence` reads them. */
export const PANE_STATE_FIELDS: readonly string[] = [
	"#{cursor_x}",
	"#{cursor_y}",
	"#{cursor_flag}",
	"#{alternate_on}",
	"#{mouse_standard_flag}",
	"#{mouse_button_flag}",
	"#{mouse_any_flag}",
	"#{mouse_sgr_flag}",
	"#{scroll_region_upper}",
	"#{scroll_region_lower}",
	"#{pane_width}",
	"#{pane_height}",
	// Not the restore's: what the pane is called (`model/pageLabel.ts`).
	"#{pane_current_command}",
	"#{pane_current_path}",
	// Last: the one a program writes.
	"#{pane_title}",
];

/** Where in `PANE_STATE_FIELDS` a fact is. */
export const PANE_STATE = {
	alternate: 3,
	width: 10,
	height: 11,
	command: 12,
	cwd: 13,
	/** The title: this field and every one after it, joined again. */
	title: 14,
} as const;

/** What the pane is called by, from `PANE_STATE_FIELDS`' answer split on `separator`. */
export function factsOf(
	fields: readonly string[],
	separator: string,
): PageFacts {
	return {
		command: fields[PANE_STATE.command] ?? "",
		cwd: fields[PANE_STATE.cwd] ?? "",
		title: fields.slice(PANE_STATE.title).join(separator),
	};
}

/**
 * The bytes that put an engine where tmux's pane is: the captured lines (the
 * history, then the screen), the screen's modes and the cursor. Each line
 * ends with its attributes reset, so a line's colour does not run into the
 * next one's blank cells.
 */
export function restoreSequence(
	lines: readonly string[],
	fields: readonly string[],
): string {
	const [
		cursorX,
		cursorY,
		cursorFlag,
		alternate,
		standard,
		button,
		any,
		sgr,
		upper,
		lower,
		,
		heightText,
	] = fields;
	const height = Number(heightText) || lines.length;
	let out = alternate === "1" ? "\x1b[?1049h\x1b[H" : "";
	out += lines.map((line) => `${line}\x1b[0m`).join("\r\n");
	// The captured screen is the last `height` lines: the cursor is placed in it.
	const regionTop = Number(upper);
	const regionBottom = Number(lower);
	if (
		Number.isInteger(regionTop) &&
		Number.isInteger(regionBottom) &&
		(regionTop > 0 || regionBottom < height - 1)
	) {
		out += `\x1b[${String(regionTop + 1)};${String(regionBottom + 1)}r`;
	}
	if (any === "1") out += "\x1b[?1003h";
	else if (button === "1") out += "\x1b[?1002h";
	else if (standard === "1") out += "\x1b[?1000h";
	if (sgr === "1") out += "\x1b[?1006h";
	if (cursorFlag === "0") out += "\x1b[?25l";
	out += `\x1b[${String(Number(cursorY) + 1)};${String(Number(cursorX) + 1)}H`;
	return out;
}
