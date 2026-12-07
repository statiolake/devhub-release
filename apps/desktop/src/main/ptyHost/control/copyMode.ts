/**
 * Copy mode (and view mode) on a control client (
 * `docs/terminal-mode.md`). Copy mode is tmux's: a key in it goes through
 * the mode's key table (the person's `copy-mode-vi`), and tmux moves the
 * cursor, selects, searches and copies. What tmux does not do for a control
 * client is draw it, so DevHub reads the mode's state from tmux's own
 * formats (`window_copy_formats`) and paints it in place on the pane: the
 * lines the mode shows (`capture-pane -M`, the mode's frozen copy, from
 * `-scroll_position`), the copy cursor, the selection in the selection
 * colour, the search's matches, and tmux's position indicator
 * (`copy-mode-position-format`, expanded by tmux) as a badge.
 *
 * Pure: `controlClient.ts` asks and sends.
 */

import {
	copySelectionSpans,
	type CopySelection,
	type CopySpan,
} from "../../../ipc/terminalControl.js";

const FIELD = "\u001f";

/** The formats read, in order: what `copyState` takes apart. */
export const COPY_FORMAT = [
	"#{pane_mode}",
	"#{scroll_position}",
	"#{copy_position}",
	"#{copy_position_limit}",
	"#{copy-mode-line-numbers}",
	"#{copy_cursor_x}",
	"#{copy_cursor_y}",
	"#{selection_present}",
	"#{selection_start_x}",
	"#{selection_start_y}",
	"#{selection_end_x}",
	"#{selection_end_y}",
	"#{rectangle_toggle}",
	"#{selection_mode}",
	"#{search_present}",
	"#{pane_search_string}",
	"#{pane_width}",
	"#{pane_height}",
	"#{E:copy-mode-position-format}",
].join(FIELD);

export interface CopyState {
	readonly mode: string;
	/** Lines scrolled back from the bottom (`scroll_position`, tmux's `oy`). */
	readonly scroll: number;
	/** The mode's history size: its absolute line `hsize + y` is row `y`. */
	readonly history: number;
	readonly cursor: { readonly x: number; readonly y: number };
	/** On the history's lines: `selection_start_y` is `hsize + cy - oy`. */
	readonly selection?: CopySelection;
	/** The search's string, while a search is shown. */
	readonly search?: string;
	readonly width: number;
	readonly height: number;
	/** tmux's position indicator, styles dropped. */
	readonly badge: string;
}

/** A pane's mode state from `display-message -p COPY_FORMAT`. */
export function copyState(line: string): CopyState | undefined {
	const f = line.split(FIELD);
	if (f.length < 19) return undefined;
	const n = (i: number) => Number(f[i]) || 0;
	const scroll = n(1);
	// `copy_position` is `oy` and its limit `hsize`, unless the line numbers
	// are absolute (`window_copy_line_number_is_absolute`): then hsize - oy + 1.
	const absolute = !["", "off", "default"].includes(f[4]);
	const history = absolute ? n(2) + scroll - 1 : n(3);
	return {
		mode: f[0],
		scroll,
		history,
		cursor: { x: n(5), y: n(6) },
		...(f[7] === "1"
			? {
					selection: {
						start: { x: n(8), y: n(9) },
						end: { x: n(10), y: n(11) },
						rectangle: f[12] === "1",
						line: f[13] === "line",
					},
				}
			: {}),
		...(f[14] === "1" && f[15] !== "" ? { search: f[15] } : {}),
		width: n(16),
		height: n(17),
		badge: f
			.slice(18)
			.join(FIELD)
			.replace(/#\[[^\]]*\]/g, "")
			.replace(/##/g, "#")
			.trim(),
	};
}

/**
 * How many of a pane's heights of lines are read beside what it shows: above
 * and below copy mode's view (`copyCapture`), above a live screen
 * (`historyCapture`). The page scrolls into them before tmux has drawn the
 * scroll (`shell/terminal/control/copyAhead.ts`).
 */
export const AHEAD_SCREENS = 2;

/**
 * `capture-pane -M` for the rows the mode shows, from its own copy, with
 * `AHEAD_SCREENS` of its heights above and below them as far as the mode
 * has lines there. `first` is the line its first row is (`HistoryLines`);
 * the view's rows start at `view` in the answer.
 */
export function copyCapture(
	state: CopyState,
	target: string,
): {
	readonly command: string[];
	readonly first: number;
	readonly view: number;
} {
	const ahead = AHEAD_SCREENS * state.height;
	// The rows tmux has: -history (its oldest line) to height - 1.
	const start = Math.max(-state.history, -state.scroll - ahead);
	const end = Math.min(
		state.height - 1,
		state.height - 1 - state.scroll + ahead,
	);
	return {
		command: [
			"capture-pane",
			"-M",
			"-p",
			"-e",
			"-N",
			"-t",
			target,
			"-S",
			String(start),
			"-E",
			String(end),
		],
		first: state.history + start,
		view: -state.scroll - start,
	};
}

/**
 * `capture-pane` for the lines just above a live screen of `height` rows
 * with `history` lines of history: `AHEAD_SCREENS` of its heights, as far
 * as there are. `first` is the line its first row is (`HistoryLines`).
 * None: there is no history.
 */
export function historyCapture(
	history: number,
	height: number,
	target: string,
): { readonly command: string[]; readonly first: number } | undefined {
	const count = Math.min(history, AHEAD_SCREENS * height);
	if (count <= 0) return undefined;
	return {
		command: [
			"capture-pane",
			"-p",
			"-e",
			"-N",
			"-t",
			target,
			"-S",
			String(-count),
			"-E",
			"-1",
		],
		first: history - count,
	};
}

/** Captured lines, one per row from the top, as an engine is written. */
export function historyScreen(lines: readonly string[]): Uint8Array {
	const body = lines
		.map((line, y) => `\u001b[${String(y + 1)};1H${line}\u001b[0m`)
		.join("");
	return new TextEncoder().encode(
		`\u001b[0m\u001b[H\u001b[2J\u001b[?7l${body}\u001b[?25l`,
	);
}

/**
 * Lines a copy mode's wheel binding scrolls per wheel line, when it is a
 * plain scroll (`scaledWheel`); the direction is the command's.
 */
export function wheelScroll(
	command: string,
): { readonly lines: number; readonly up: boolean } | undefined {
	const scaled = scaledWheel(command, 1);
	if (scaled === undefined) return undefined;
	const match = /-N (\d+) (scroll-up|scroll-down)$/.exec(scaled);
	if (match === null) return undefined;
	return { lines: Number(match[1]), up: match[2] === "scroll-up" };
}

/**
 * Whether a root table's WheelUpPane is tmux's own: into copy mode (and
 * nothing else) over a pane whose program takes no mouse and is off the
 * alternate screen. A binding of the person's own is theirs to run, and is
 * not drawn ahead.
 */
export function wheelEnters(binding: string | undefined): boolean {
	if (binding === undefined) return false;
	const normal = binding.replace(/\s+/g, " ").trim();
	return (
		normal ===
			'if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }' ||
		normal === "copy-mode -e"
	);
}

/**
 * The selection as spans of the rows the state shows
 * (`copySelectionSpans`, the view's top line `history - scroll`).
 */
export function selectionSpans(state: CopyState): CopySpan[] {
	const sel = state.selection;
	if (sel === undefined) return [];
	return copySelectionSpans(
		sel,
		state.history - state.scroll,
		state.height,
		state.width,
	);
}

/** Where the search's string is on the rows shown, as plain text. */
export function matchSpans(
	rows: readonly string[],
	search: string | undefined,
): CopySpan[] {
	if (search === undefined || search === "") return [];
	const spans: CopySpan[] = [];
	rows.forEach((text, y) => {
		const chars = [...text];
		const needle = [...search];
		for (let x = 0; x + needle.length <= chars.length; x++) {
			if (needle.every((c, i) => chars[x + i] === c)) {
				spans.push({ y, x0: x, x1: x + needle.length - 1 });
				x += needle.length - 1;
			}
		}
	});
	return spans;
}

/**
 * The bytes that put the mode's rows into an engine of the pane's size:
 * no wrapping (each captured line is one row), the copy cursor a block.
 */
export function copyScreen(
	lines: readonly string[],
	state: CopyState,
): Uint8Array {
	const rows = lines.slice(0, state.height);
	const body = rows
		.map((line, y) => `\u001b[${String(y + 1)};1H${line}\u001b[0m`)
		.join("");
	return new TextEncoder().encode(
		`\u001b[0m\u001b[H\u001b[2J\u001b[?7l${body}\u001b[2 q\u001b[?25h\u001b[${String(state.cursor.y + 1)};${String(state.cursor.x + 1)}H`,
	);
}

/** The text of a captured line: its escape sequences dropped. */
export function plainLine(line: string): string {
	return line.replace(
		// eslint-disable-next-line no-control-regex
		/\u001b\[[0-9;:]*[A-Za-z]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g,
		"",
	);
}

/**
 * A mouse binding's command aimed at the pane the mouse is over, as tmux
 * aims it (the mouse's pane is the current one): `-t =` is that pane, and
 * the commands that act on a pane and name none are given it.
 */
export function aimAt(command: string, pane: string): string {
	return command
		.replace(
			/(^|\s)-([A-Za-z]*)t\s*=(?=\s|$|;)/g,
			(_, lead: string, flags: string) =>
				`${lead}${flags === "" ? "" : `-${flags} `}-t ${pane}`,
		)
		.replace(
			/(^|;\s*|\\;\s*)(send-keys|send|copy-mode)(?![^;]*\s-t\s)/g,
			`$1$2 -t ${pane}`,
		);
}

/**
 * A copy mode's wheel binding run `count` times as one command, when it is
 * a plain scroll (`send-keys -X [-N n] scroll-up` or `scroll-down`, after a
 * `select-pane \;` or not: tmux's own, and the usual `-N 1`): the lines
 * of a flick that came while the last ones were being scrolled go in one
 * turn, not one round trip each.
 * Anything else is run as it is, once per line.
 */
export function scaledWheel(
	command: string,
	count: number,
): string | undefined {
	const match =
		/^\s*(select-pane\s*\\;\s*)?send(?:-keys)?\s+-X\s+(?:-N\s+(\d+)\s+)?(scroll-up|scroll-down)\s*$/.exec(
			command,
		);
	if (match === null) return undefined;
	const n = Number(match[2] ?? "1") * count;
	return `${match[1] ?? ""}send-keys -X -N ${String(n)} ${match[3]}`;
}
