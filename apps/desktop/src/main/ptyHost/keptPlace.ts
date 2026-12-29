/**
 * Where a view scrolled back into its history stands, kept across a fresh
 * picture of its PTY (`PtyView`, `#resync`): a new size, or output that was
 * read faster than it could be sent. The rows are numbered anew then, a new
 * width having wrapped the lines otherwise, so the place is the text the
 * view shows first, looked for from where it should be, outwards.
 */

import { withoutEscapes } from "../../model/terminalEscapes.js";
import type { PtySnapshot } from "../pty/ptyServer.js";
import type { VtPane } from "./vt/libghosttyVt.js";

/** What of the engine is read: rows by number, history first. */
type PlacedRows = Pick<
	VtPane,
	"cols" | "rows" | "screenRows" | "viewport" | "screenRow"
>;

/** What of the fresh picture is read (`PtySnapshot`). */
type GridPicture = Pick<PtySnapshot, "vt" | "cols" | "rows" | "history">;

/** A place in the history, by the text there. */
export interface KeptPlace {
	/** The view's first row, and how many rows there were, at `cols` wide. */
	readonly top: number;
	readonly of: number;
	readonly cols: number;
	/** Rows with no text above the first that has some. */
	readonly blank: number;
	/** The text from there on, its blanks left out: how it wraps is not in it. */
	readonly text: string;
}

/** Characters of text enough to tell a place by, and the rows read for them. */
const ENOUGH = 200;
const ENOUGH_ROWS = 10;
const textOf = (rows: PlacedRows, y: number): string =>
	(rows.screenRow(y)?.cells.join("") ?? "").replace(/\s+/gu, "");

/** Where the view is; undefined at the bottom, where it stays by itself. */
export function viewPlace(rows: PlacedRows): KeptPlace | undefined {
	const { top, back } = rows.viewport;
	if (back === 0) return undefined;
	let blank = 0;
	let text = "";
	for (
		let y = top;
		y < top + Math.min(rows.rows, blank + ENOUGH_ROWS) && text.length < ENOUGH;
		y++
	) {
		const row = textOf(rows, y);
		if (row === "" && text === "") blank++;
		text += row;
	}
	return { top, of: rows.screenRows, cols: rows.cols, blank, text };
}

/** What a captured line has beside its text, its colours and links aside: blanks, and the shifts between character sets. A place's text has none of it. */
// eslint-disable-next-line no-control-regex -- the characters it is about
const UNSEEN = /[\s\u000e\u000f]+/gu;

/**
 * The row of a fresh picture the view's first row is at: where the place's
 * text is, the nearest to where it should be. Text that is not there (it
 * left the history, or a program drew over it) answers where it should be.
 *
 * It is looked for in the picture itself, which has a line for each row: a
 * new width can move a place by thousands of rows, and ten thousand are read
 * there in the time the engine takes to read a thousand back.
 */
export function keptRow(place: KeptPlace, picture: GridPicture): number {
	const total = picture.history + picture.rows;
	const last = Math.max(0, total - 1);
	// Output since then is under it; a new width moves it as it does the rest.
	const expected = Math.min(
		last,
		picture.cols === place.cols
			? place.top
			: Math.round((place.top / place.of) * total),
	);
	if (place.text === "") return expected;
	const lines = new TextDecoder().decode(picture.vt).split("\r\n", total);
	const read: string[] = [];
	const at = (y: number): string =>
		(read[y] ??= withoutEscapes(lines[y] ?? "").replace(UNSEEN, ""));
	/** The place's text begins in row `y`. */
	const beginsIn = (y: number): boolean => {
		let text = at(y);
		const first = text.length;
		if (first === 0) return false;
		for (
			let next = y + 1;
			next < lines.length && text.length < first - 1 + place.text.length;
			next++
		)
			text += at(next);
		const found = text.indexOf(place.text);
		return found >= 0 && found < first;
	};
	const from = Math.min(last, expected + place.blank);
	for (let away = 0; away < total; away++)
		for (const y of away === 0 ? [from] : [from - away, from + away])
			if (y >= 0 && y < total && beginsIn(y))
				return Math.max(0, y - place.blank);
	return expected;
}
