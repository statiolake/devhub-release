/**
 * How a pane's whole state is read from tmux and given to a fresh engine:
 * what `display-message` is asked for (`PANE_STATE_FIELDS`), and the bytes
 * that put an engine where the pane is (`restoreSequence`), from those
 * fields and `capture-pane`'s lines (`captureWords`). One reading, used by every
 * view that shows a pane and by the PTY server's snapshot, so a snapshot and
 * a view never disagree about a pane.
 *
 * Measured exact (`docs/decisions/layout.md`, the probe): 0 of 3000 cells
 * differ from an engine fed the whole stream, for a shell with colours and
 * wide characters, vim in the alternate screen, and less.
 */

import { endedWords } from "../../../model/endedWords.js";
import { FIELD_SEPARATOR } from "../../terminal/command.js";
import type { PtySnapshot } from "../ptyServer.js";
import type { PageFacts } from "../../../model/pageLabel.js";
import { PTY_DEAD, PTY_END, PTY_FACTS, ptyEnd } from "./names.js";

/**
 * The modes a program set that tmux knows: the format that says one, the
 * answer it has when the mode is not as a fresh engine has it, and the bytes
 * that put it so. Those tmux does not know are kept by the view
 * (`ptyHost/ptyView.ts`, `UNSAID_MODES`).
 */
const MODES: readonly (readonly [format: string, is: string, vt: string])[] = [
	["#{mouse_standard_flag}", "1", "\x1b[?1000h"],
	["#{mouse_button_flag}", "1", "\x1b[?1002h"],
	// `mouse_any_flag` is another thing: that any of these is set.
	["#{mouse_all_flag}", "1", "\x1b[?1003h"],
	["#{mouse_utf8_flag}", "1", "\x1b[?1005h"],
	["#{mouse_sgr_flag}", "1", "\x1b[?1006h"],
	["#{cursor_flag}", "0", "\x1b[?25l"],
	["#{wrap_flag}", "0", "\x1b[?7l"],
];

/** Where in `PANE_STATE_FIELDS` a fact is. */
export const PANE_STATE = {
	cursorX: 0,
	cursorY: 1,
	alternate: 2,
	regionTop: 3,
	regionBottom: 4,
	width: 5,
	height: 6,
	/** Not the restore's: the most lines of history it keeps. */
	historyLimit: 7,
	/** Not the restore's: what the pane is called (`model/pageLabel.ts`). */
	command: 8,
	cwd: 9,
	/** Its program has ended, and with what. */
	dead: 10,
	deadStatus: 11,
	deadSignal: 12,
	/** `MODES`' answers, from here. */
	modes: 13,
	/**
	 * The title: this field and every one after it, joined again. Last, as
	 * the one a program writes.
	 */
	title: 13 + MODES.length,
} as const;

/** The pane's facts a restore needs, where `PANE_STATE` says. */
export const PANE_STATE_FIELDS: readonly string[] = [
	"#{cursor_x}",
	"#{cursor_y}",
	"#{alternate_on}",
	"#{scroll_region_upper}",
	"#{scroll_region_lower}",
	"#{pane_width}",
	"#{pane_height}",
	"#{history_limit}",
	PTY_FACTS.command,
	PTY_FACTS.cwd,
	PTY_DEAD,
	...PTY_END,
	...MODES.map(([format]) => format),
	PTY_FACTS.title,
];

/**
 * The capture `restoreSequence` reads, given the pane's `fields`: from the
 * first line of the history there is, or of the screen for a full-screen
 * program, whose screen has none; each row whole (`-N`), with its colours
 * (`-e`) and, ahead of it, what it is (`-F`).
 */
export function captureWords(
	target: string,
	fields: readonly string[],
): string[] {
	const from = fields[PANE_STATE.alternate] === "1" ? "0" : "-";
	return ["capture-pane", "-p", "-e", "-N", "-F", "-t", target, "-S", from];
}

/** What the pane is called by, from `PANE_STATE_FIELDS`' answer. */
function paneFacts(fields: readonly string[]): PageFacts {
	return {
		command: fields[PANE_STATE.command] ?? "",
		cwd: fields[PANE_STATE.cwd] ?? "",
		title: fields.slice(PANE_STATE.title).join(FIELD_SEPARATOR),
	};
}

/**
 * The colours and attributes in force along a capture: tmux says a row's
 * only where they differ from the row's before.
 */
class Style {
	readonly #parts = new Map<number, string>();

	/** What puts them in force from none. */
	get sequence(): string {
		return this.#parts.size === 0
			? ""
			: `\x1b[${[...this.#parts.values()].join(";")}m`;
	}

	/** A blank is seen: a background, reversed, or a line through or by it. */
	get showsBlanks(): boolean {
		return [48, 7, 4, 9, 53, 21].some((code) => this.#parts.has(code));
	}

	/** Go on past `line`. */
	pass(line: string): void {
		// eslint-disable-next-line no-control-regex -- a sequence begins with ESC
		for (const [, codes = ""] of line.matchAll(/\u001b\[([\d;:]*)m/gu))
			this.#set(codes.split(";"));
	}

	#set(codes: string[]): void {
		for (let i = 0; i < codes.length; i++) {
			let part = codes[i] ?? "";
			const code = Number(part.split(":")[0]);
			if (code === 0) {
				this.#parts.clear();
				continue;
			}
			// A colour by its number (`38;5;n`) or its parts (`38;2;r;g;b`).
			if (part === "38" || part === "48" || part === "58") {
				const more = codes.slice(i + 1, i + (codes[i + 1] === "5" ? 3 : 5));
				part = [part, ...more].join(";");
				i += more.length;
			}
			if (code === 39 || code === 49 || code === 59)
				this.#parts.delete(code - 1);
			else if ((code >= 30 && code < 38) || (code >= 90 && code < 98))
				this.#parts.set(38, part);
			else if ((code >= 40 && code < 48) || (code >= 100 && code < 108))
				this.#parts.set(48, part);
			else this.#parts.set(code, part);
		}
	}
}

/**
 * The captured rows, written so that the engine has each as tmux does, one
 * for one, with no count of how wide its characters are. A row the width
 * wrapped goes on in the next here too, so the two are one line to a copy, a
 * search and a new width: it is made to wrap first, by a blank in its last
 * cell and one more, and then written over. tmux leaves blanks past the
 * width as it fits lines with wide characters to a new one: those at a row's
 * end are left out, or, where they are seen, kept from wrapping. (A row the
 * engine takes to be wider than tmux does, as the two count a character
 * otherwise, still takes two.) A new row is begun with no colour (an engine fills it with the one in force) and
 * then given the row's.
 */
function written(
	lines: readonly string[],
	width: number,
	height: number,
): string {
	const style = new Style();
	const wrap = `\x1b[${String(width)}G  \x1b[A\x1b[G`;
	return lines
		.map((captured, index) => {
			const flags = captured.indexOf(" ");
			const line = captured.slice(flags + 1);
			const wraps =
				captured.slice(0, flags).includes("W") &&
				index < lines.length - 1 &&
				// There is a row to come back up from.
				height > 1;
			const begun = style.sequence;
			style.pass(line);
			const row = !line.endsWith(" ")
				? line
				: style.showsBlanks
					? `\x1b[?7l${line}\x1b[?7h`
					: line.replace(/ +$/u, "");
			return `${wraps ? wrap : ""}${begun}${row}\x1b[0m`;
		})
		.join("\r\n");
}

/**
 * How a PTY that stays after its program ended, under the last it wrote: in
 * the picture, not in tmux's screen, which is the program's output alone
 * (tmux's own line there would push the first row of it out of sight).
 */
function ended(fields: readonly string[], height: number): string {
	const { status, signal } = ptyEnd(
		fields[PANE_STATE.deadStatus],
		fields[PANE_STATE.deadSignal],
	);
	const how = endedWords({ code: status ?? null, signal: signal ?? null });
	const below =
		fields[PANE_STATE.alternate] === "1"
			? `\x1b[${String(height)};1H\r\n`
			: Number(fields[PANE_STATE.cursorX]) > 0
				? "\r\n"
				: "";
	return `${below}\x1b[2m終了しました（${how}）\x1b[0m\x1b[?25l`;
}

/** The pane as tmux has it now, from its captured `lines` and its state's `fields`. */
export function paneSnapshot(
	lines: readonly string[],
	fields: readonly string[],
): PtySnapshot {
	const rows = Number(fields[PANE_STATE.height]) || 24;
	return {
		cols: Number(fields[PANE_STATE.width]) || 80,
		rows,
		vt: new TextEncoder().encode(restoreSequence(lines, fields)),
		facts: paneFacts(fields),
		alternate: fields[PANE_STATE.alternate] === "1",
		history: Math.max(0, lines.length - rows),
		historyLimit: Number(fields[PANE_STATE.historyLimit]) || 0,
	};
}

/**
 * The bytes that put an engine where tmux's pane is: the captured lines (the
 * history, then the screen), the screen's modes and the cursor. Of one whose
 * program has ended, no modes: nobody is there to take the mouse.
 */
export function restoreSequence(
	lines: readonly string[],
	fields: readonly string[],
): string {
	const at = (fact: number) => Number(fields[fact]);
	const height = at(PANE_STATE.height) || lines.length;
	const dead = fields[PANE_STATE.dead] === "1";
	let out = fields[PANE_STATE.alternate] === "1" ? "\x1b[?1049h\x1b[H" : "";
	out += written(lines, at(PANE_STATE.width), height);
	// The captured screen is the last `height` lines: the cursor is placed in it.
	const regionTop = at(PANE_STATE.regionTop);
	const regionBottom = at(PANE_STATE.regionBottom);
	if (
		!dead &&
		Number.isInteger(regionTop) &&
		Number.isInteger(regionBottom) &&
		(regionTop > 0 || regionBottom < height - 1)
	) {
		out += `\x1b[${String(regionTop + 1)};${String(regionBottom + 1)}r`;
	}
	MODES.forEach(([, is, vt], index) => {
		if (!dead && fields[PANE_STATE.modes + index] === is) out += vt;
	});
	out += `\x1b[${String(at(PANE_STATE.cursorY) + 1)};${String(at(PANE_STATE.cursorX) + 1)}H`;
	if (dead) out += ended(fields, height);
	return out;
}
