/**
 * What a view of one PTY in the pty host (`main/ptyHost/ptyView.ts`) and the
 * page that draws it say to each other (`docs/terminal-mode.md`): the
 * terminal's size and name, its dirty rows as libghostty-vt read them, and
 * the page's input.
 */

import type { Cell, Selection, Unit } from "./terminalSelection.js";
import { TerminalFailure, validateIdentity } from "./terminal.js";

/** A cell's look, apart from its text. Colours are 24-bit RGB; absent is the default. */
export interface VtStyle {
	readonly fg?: number;
	readonly bg?: number;
	readonly bold?: boolean;
	readonly italic?: boolean;
	readonly faint?: boolean;
	readonly blink?: boolean;
	readonly inverse?: boolean;
	readonly invisible?: boolean;
	readonly strikethrough?: boolean;
	readonly overline?: boolean;
	/** `GhosttySgrUnderline`: 1 single, 2 double, 3 curly, 4 dotted, 5 dashed. */
	readonly underline?: number;
}

/** One row as the painter takes it. */
export interface VtRow {
	readonly y: number;
	/** Each cell's text: `""` for the right half of a wide character. */
	readonly cells: string[];
	/** Each cell's style id (`VtFrame.styles`); 0 is the default look. */
	readonly styles: Uint32Array;
	/**
	 * Each cell's OSC 8 hyperlink (`VtFrame.links`), 0 none; absent when no
	 * cell of the row has one.
	 */
	readonly links?: Uint32Array;
	/** The row's text goes on in the next row (a soft wrap, not a newline). */
	readonly wrapped?: boolean;
}

export interface VtCursor {
	readonly x: number;
	readonly y: number;
	readonly visible: boolean;
	readonly blinking: boolean;
	/** `GhosttyCursorVisualStyle`: 0 bar, 1 block, 2 underline, 3 hollow block. */
	readonly shape: number;
	/**
	 * The colour the program set for the cursor (OSC 12, until OSC 112 resets
	 * it), as 24-bit RGB; absent: the theme's `cursor`.
	 */
	readonly color?: number;
}

/** What changed since the last read. */
export interface VtFrame {
	readonly cols: number;
	readonly rows: number;
	/** Every row is in `rows`: the screen was cleared, resized or switched. */
	readonly full: boolean;
	readonly dirty: readonly VtRow[];
	readonly cursor: VtCursor | undefined;
	/** Styles first used in this frame, by id (every style, with `all`). */
	readonly styles: readonly (readonly [number, VtStyle])[];
	/**
	 * The URI of every link id the frame's rows use, by id: ids are the
	 * engine's own, and a pane's rows come from its engine or its copy
	 * mode's, so a frame names each link it carries.
	 */
	readonly links?: readonly (readonly [number, string])[];
	/**
	 * Rows the view moved through the history since the last frame (down
	 * positive): the wheel, or a key bringing it back to the bottom. The
	 * page glides the new picture in from where the old one was
	 * (`scrollGlide.ts`); output moving the screen is not a scroll.
	 */
	readonly scrolled?: number;
	/**
	 * The screen's first row among every row the engine keeps, history first
	 * (`VtPane.viewport`): what a selection's rows count from, so that it
	 * stays on its text as the view scrolls and the output moves it, and is
	 * copied whole however far it went past the screen (`copy`).
	 */
	readonly top?: number;
	/**
	 * How many rows of the history are under the screen (`VtPane.viewport`):
	 * 0 at the bottom, where the program writes. A view scrolled back is
	 * put back where it was when its region is made again
	 * (`shell/window/keptViews.ts`).
	 */
	readonly back?: number;
}

/** Cells `x0`…`x1` (inclusive) of row `y` of the terminal. */
export interface CopySpan {
	readonly y: number;
	readonly x0: number;
	readonly x1: number;
}

/** The modes of a pane the page encodes input by. */
export interface PaneModes {
	/** 0 off, else the tracking mode: 9, 1000, 1002 or 1003. */
	readonly mouse: number;
	readonly sgrMouse: boolean;
	readonly bracketedPaste: boolean;
	readonly focusEvents: boolean;
	readonly alternateScreen: boolean;
}

export type ControlToPage =
	| {
			readonly kind: "layout";
			readonly cols: number;
			readonly rows: number;
	  }
	| {
			readonly kind: "pane";
			readonly seq: number;
			readonly frame: VtFrame;
			readonly modes: PaneModes;
	  }
	/** Text for the system clipboard: a copy the program made (OSC 52). */
	| { readonly kind: "clipboard"; readonly text: string }
	/**
	 * Something DevHub was asked to do in the terminal and did not (a key it
	 * cannot send). DevHub's own failure, so the page hands it to main's
	 * notices (`raiseFailure`).
	 */
	| {
			readonly kind: "failure";
			readonly summary: string;
			readonly detail?: string;
	  }
	| { readonly kind: "ended"; readonly reason: string };

export type PageToControl =
	/** Key names (`controlKeys.ts`), each sent as the terminal sends it. */
	| { readonly kind: "keys"; readonly keys: readonly string[] }
	/**
	 * Text the person typed that no key carried (an IME's commit, a dead
	 * key's character): written as it reads, and broadcast as a key is.
	 */
	| { readonly kind: "text"; readonly text: string }
	/** Bytes straight to this program alone (a mouse report). */
	| { readonly kind: "bytes"; readonly bytes: Uint8Array }
	/** A paste (Cmd+V, the Edit menu's Paste), bracketed if the program asked. */
	| { readonly kind: "paste"; readonly text: string }
	| { readonly kind: "resize"; readonly cols: number; readonly rows: number }
	/**
	 * The wheel over a program that takes no mouse: the view's own history
	 * scrolled by this many lines, up when negative — one event's lines in
	 * one message, so they scroll, and glide, as one.
	 */
	| { readonly kind: "wheel"; readonly lines: number }
	| { readonly kind: "visible"; readonly visible: boolean }
	| { readonly kind: "ack"; readonly seq: number }
	/**
	 * DevHub's selection to the clipboard (Cmd+C, the scrollback mode's
	 * `y`), in the engine's rows (`VtFrame.top`): its text is read from every
	 * row the engine keeps, the history the screen scrolled past too, and
	 * comes back as `clipboard`.
	 */
	| { readonly kind: "copy"; readonly selection: Selection }
	| {
			readonly kind: "colors";
			readonly foreground: number;
			readonly background: number;
			readonly palette?: readonly number[];
	  };

/** A page's request about its view, checked like every other request. */
export interface ControlRequest {
	readonly surfaceKey: string;
	readonly attachmentId: string;
	readonly targetGeneration: number;
	readonly message: PageToControl;
}

const MAX_KEYS = 256;
const MAX_KEY_LENGTH = 64;
const MAX_BYTES = 1 << 20;
/** The longest paste, in UTF-16 code units: 16 MiB of text. */
const MAX_PASTE = 16 << 20;

function record(value: unknown): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new TerminalFailure("invalid_request");
	}
	return value as Record<string, unknown>;
}

function count(value: unknown, max = 100_000): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 0 ||
		value > max
	) {
		throw new TerminalFailure("invalid_request");
	}
	return value;
}

/** A cell of a selection, in the engine's rows (`VtFrame.top`). */
function cell(value: unknown): Cell {
	const c = record(value);
	const coordinate = (v: unknown) => {
		if (typeof v !== "number" || !Number.isInteger(v) || Math.abs(v) > 1e9)
			throw new TerminalFailure("invalid_request");
		return v;
	};
	return { x: coordinate(c.x), y: coordinate(c.y) };
}

function rgb(value: unknown): number {
	return count(value, 0xffffff);
}

/** A page's control request, whole: its identity and a message of a known shape. */
export function validateControlRequest(value: unknown): ControlRequest {
	const request = record(value);
	const identity = validateIdentity({
		schemaVersion: 1,
		...request,
		message: undefined,
	});
	const m = record(request.message);
	let message: PageToControl;
	switch (m.kind) {
		case "keys": {
			const keys = m.keys;
			if (
				!Array.isArray(keys) ||
				keys.length > MAX_KEYS ||
				!keys.every(
					(k) =>
						typeof k === "string" &&
						k.length > 0 &&
						k.length <= MAX_KEY_LENGTH &&
						!/[\r\n]/.test(k),
				)
			) {
				throw new TerminalFailure("invalid_request");
			}
			message = { kind: "keys", keys: keys as string[] };
			break;
		}
		case "text": {
			if (typeof m.text !== "string" || m.text.length > MAX_BYTES)
				throw new TerminalFailure("invalid_request");
			message = { kind: "text", text: m.text };
			break;
		}
		case "bytes": {
			if (!(m.bytes instanceof Uint8Array) || m.bytes.length > MAX_BYTES)
				throw new TerminalFailure("invalid_request");
			message = { kind: "bytes", bytes: m.bytes };
			break;
		}
		case "paste": {
			if (typeof m.text !== "string" || m.text.length > MAX_PASTE)
				throw new TerminalFailure("invalid_request");
			message = { kind: "paste", text: m.text };
			break;
		}
		case "resize":
			message = {
				kind: "resize",
				cols: count(m.cols, 10_000),
				rows: count(m.rows, 10_000),
			};
			break;
		case "wheel": {
			const lines = m.lines;
			if (
				typeof lines !== "number" ||
				!Number.isInteger(lines) ||
				lines === 0 ||
				Math.abs(lines) > 1_000_000
			)
				throw new TerminalFailure("invalid_request");
			message = { kind: "wheel", lines };
			break;
		}
		case "copy": {
			const selection = record(m.selection);
			const unit = selection.unit;
			if (unit !== "cell" && unit !== "word" && unit !== "line")
				throw new TerminalFailure("invalid_request");
			message = {
				kind: "copy",
				selection: {
					anchor: cell(selection.anchor),
					head: cell(selection.head),
					unit: unit satisfies Unit,
				},
			};
			break;
		}
		case "visible":
			if (typeof m.visible !== "boolean")
				throw new TerminalFailure("invalid_request");
			message = { kind: "visible", visible: m.visible };
			break;
		case "ack":
			message = { kind: "ack", seq: count(m.seq, Number.MAX_SAFE_INTEGER) };
			break;
		case "colors": {
			const palette = m.palette;
			if (
				palette !== undefined &&
				(!Array.isArray(palette) || palette.length !== 256)
			) {
				throw new TerminalFailure("invalid_request");
			}
			message = {
				kind: "colors",
				foreground: rgb(m.foreground),
				background: rgb(m.background),
				...(palette === undefined
					? {}
					: { palette: (palette as unknown[]).map(rgb) }),
			};
			break;
		}
		default:
			throw new TerminalFailure("invalid_request");
	}
	return {
		surfaceKey: identity.surfaceKey,
		attachmentId: identity.attachmentId,
		targetGeneration: identity.targetGeneration,
		message,
	};
}
