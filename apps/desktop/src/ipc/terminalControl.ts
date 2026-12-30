/**
 * What a view of one PTY in the pty host (`main/ptyHost/ptyView.ts`) and the
 * page that draws it say to each other (`docs/terminal-mode.md`): the
 * terminal's size and name, its dirty rows as libghostty-vt read them, and
 * the page's input.
 */

import type { GridSize } from "../model/geometry.js";
import type { FindStatus, Search } from "../model/find.js";
import { commandTitle } from "../model/commands.js";
import {
	between,
	exactly,
	flag,
	kinds,
	kindsOf,
	listOf,
	Malformed,
	oneOf,
	optional,
	recordOf,
	such,
	type Take,
	text,
	upTo,
	whole,
} from "./takes.js";
import type { Cell, Selection, CellRange } from "../model/terminalSelection.js";
import { isCanonicalKey, type Key } from "../model/vimKeys.js";
import {
	attachmentIdentity,
	terminalCells,
	TerminalFailure,
	type AttachedView,
} from "./terminal.js";

/** Colours are 24-bit RGB; absent is the default. */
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

export interface VtRow {
	readonly y: number;
	/** As `TermCell.text` (`model/terminalSelection.ts`). */
	readonly cells: readonly string[];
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

export interface VtCursor extends Cell {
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

/**
 * Rows under the screen a frame carries while the view is scrolled back
 * (`VtFrame.below`): what the page shows of them as the wheel moves the
 * view by less than a row, and the row ahead of the wheel going down
 * (docs/terminal-mode.md, "The wheel").
 */
export const BELOW_ROWS = 2;

export interface VtFrame extends GridSize {
	/** Every row is in `rows`: the screen was cleared, resized or switched. */
	readonly full: boolean;
	readonly dirty: readonly VtRow[];
	readonly cursor: VtCursor | undefined;
	/** Styles first used in this frame, by id (every style, with `all`). */
	readonly styles: readonly (readonly [number, VtStyle])[];
	/**
	 * The URI of every link id the frame's rows use, by id: ids are the engine's
	 * own, so a frame names each link it carries.
	 */
	readonly links?: readonly (readonly [number, string])[];
	/**
	 * Rows the view moved through the history since the last frame (down
	 * positive): the wheel, or a key bringing it back to the bottom. Output moving
	 * the screen is not a scroll.
	 */
	readonly scrolled?: number;
	/** `VtPane.viewport`'s: what a selection's rows count from. */
	readonly top?: number;
	/**
	 * How many rows of the history are under the screen (`VtPane.viewport`):
	 * 0 at the bottom, where the program writes. A view scrolled back is
	 * put back where it was when its region is made again
	 * (`shell/window/keptViews.ts`).
	 */
	readonly back?: number;
	/**
	 * The rows under the screen (at most `BELOW_ROWS`, as many as the
	 * history has under it), numbered on from the screen's last row: sent
	 * whenever the view moved, and on every frame while they may be the
	 * program's live rows. Absent: as the last frame that had them, or none
	 * when `back` is 0.
	 */
	readonly below?: readonly VtRow[];
	/**
	 * How many `wheel` messages the view took since the last frame, a wheel
	 * that moved nothing (at the top, or on the alternate screen) as well:
	 * the page knows which of the lines it asked for are in the picture.
	 */
	readonly wheels?: number;
}

export interface PaneModes {
	/** It asked for the mouse: a click and the wheel are its own. */
	readonly mouse: boolean;
	/** A full-screen program: there is no history for the wheel to scroll. */
	readonly alternateScreen: boolean;
}

/**
 * At which cell (from 0), with which button (0 left, 1 middle, 2 right; a move
 * with none held has none) and keys held.
 */
export type MouseInput = Cell & {
	readonly shift: boolean;
	readonly alt: boolean;
	readonly ctrl: boolean;
} & MouseDeed;
export type MouseDeed =
	| {
			readonly action: ButtonAct;
			readonly button: MouseButton;
	  }
	| { readonly action: "move"; readonly button?: MouseButton }
	/** One wheel event's steps: a report each, or a row each in a pager. */
	| { readonly action: WheelAct; readonly times: number };
export type MouseButton = 0 | 1 | 2;
export type ButtonAct = "press" | "release";
export type WheelAct = "wheel-up" | "wheel-down";

export type ControlToPage =
	/** What the find bar's query found so far; `current` in the engine's rows. */
	| ({
			readonly kind: "found";
			readonly current?: CellRange & {
				/** From 0, from the top. */
				readonly index: number;
			};
	  } & Pick<FindStatus, "total" | "complete">)
	| ({ readonly kind: "layout" } & GridSize)
	| {
			readonly kind: "pane";
			readonly seq: number;
			readonly frame: VtFrame;
			readonly modes: PaneModes;
	  }
	/** Text for the system clipboard: a copy the program made (OSC 52). */
	| { readonly kind: "clipboard"; readonly text: string }
	/**
	 * Something DevHub was asked to do in the terminal and did not (what was
	 * typed did not reach its program). DevHub's own failure, so the page
	 * hands it to main's notices (`raiseFailure`). `technical`: what it came
	 * of, in the program's words.
	 */
	| {
			readonly kind: "failure";
			readonly summary: string;
			readonly technical?: string;
	  }
	| { readonly kind: "ended"; readonly reason: ViewEnd };

/**
 * How a view ended: its program did (`exited`); DevHub let go of it
 * (`detached`); or what carried it went under it, its PTY still the
 * machine's: the machine's stream (`stream_ended`, an SSH connection lost
 * above all) or the pty host (`host_restarted`).
 */
export type ViewEnd = "exited" | "detached" | "stream_ended" | "host_restarted";

/** As numbers (`0xrrggbb`). */
export interface EngineColors {
	readonly foreground: number;
	readonly background: number;
	readonly palette?: readonly number[];
}

export type PageToControl =
	/** In DevHub's one notation, each sent as the terminal sends it. */
	| { readonly kind: "keys"; readonly keys: readonly Key[] }
	/**
	 * Text the person typed that no key carried (an IME's commit, a dead
	 * key's character): written as it reads, and broadcast as a key is.
	 */
	| { readonly kind: "text"; readonly text: string }
	/**
	 * The mouse over a program that takes it, and the wheel over any that
	 * fills the screen: this program's alone, never broadcast.
	 */
	| { readonly kind: "mouse"; readonly input: MouseInput }
	/** A paste (Cmd+V, the Edit menu's Paste), bracketed if the program asked. */
	| { readonly kind: "paste"; readonly text: string }
	| ({ readonly kind: "resize" } & GridSize)
	/**
	 * The wheel over a program on the ordinary screen that takes no mouse: the view's own history
	 * scrolled by this many lines, up when negative — one event's lines in
	 * one message, so they scroll, and glide, as one.
	 */
	| { readonly kind: "wheel"; readonly lines: number }
	/**
	 * The find bar's query, searched in every row the engine keeps
	 * (`main/ptyHost/ptyFind.ts`); empty: nothing is searched any more.
	 */
	| ({ readonly kind: "find" } & Search)
	/** `FindBarHandle.step`. */
	| { readonly kind: "find-step"; readonly delta: 1 | -1 }
	| { readonly kind: "visible"; readonly visible: boolean }
	/** Its pane gained or lost the keys (`shell/window/paneKeys.ts`). */
	| { readonly kind: "focus"; readonly focused: boolean }
	| { readonly kind: "ack"; readonly seq: number }
	/**
	 * DevHub's selection to the clipboard (Cmd+C, the scrollback mode's
	 * `y`), in the engine's rows (`VtFrame.top`): its text is read from every
	 * row the engine keeps, the history the screen scrolled past too, and
	 * comes back as `clipboard`.
	 */
	| { readonly kind: "copy"; readonly selection: Selection }
	| (EngineColors & {
			readonly kind: "colors";
	  });

export interface ViewRequest extends AttachedView {
	readonly message: PageToControl;
}

const MAX_KEYS = 256;
const MAX_KEY_LENGTH = 64;
export const INPUT_UNREACHED = `入力がターミナルのプログラムに届きませんでした。もう一度入力してください。続くときは「${commandTitle("restart_terminals")}」を実行してください（動いているプログラムは終わりません）。`;

const MAX_TEXT = 1 << 20;
const MAX_QUERY = 10_000;
/** More rows than any screen. */
const MAX_WHEEL = 1000;
/** In UTF-16 code units. */
const MAX_PASTE = 16 << 20;

const upToNumber = (max: number) => between(0, max);
const within = (max: number) =>
	such(
		whole,
		(given) => Math.abs(given) <= max,
		`a whole number within ${String(max)} of 0`,
	);
const at = upToNumber(10_000);
const rgb = upToNumber(0xffffff);
/** In the engine's rows (`VtFrame.top`). */
const cell = recordOf<Cell>({ x: within(1e9), y: within(1e9) });

const mouse = {
	x: at,
	y: at,
	shift: flag,
	alt: flag,
	ctrl: flag,
};
const button = oneOf(0, 1, 2);
const pressed = { ...mouse, button };
const turned = { ...mouse, times: upToNumber(MAX_WHEEL) };
const mouseInput: Take<MouseInput> = kinds("action", {
	press: pressed,
	release: pressed,
	move: { ...mouse, button: optional(button) },
	"wheel-up": turned,
	"wheel-down": turned,
});

const pasted: Take<string> = (given, what) => {
	const paste = text(given, what);
	if (paste.length > MAX_PASTE)
		throw new TerminalFailure("invalid_request", {
			summary: `貼り付ける文字が多すぎるため、貼り付けていません（一度に ${String(MAX_PASTE >> 20)} M 文字まで）。分けて貼り付けるか、ファイルに保存して渡してください。`,
		});
	return paste;
};

const pageToControl = kindsOf<PageToControl, "kind">("kind", {
	keys: {
		keys: such(
			listOf(
				such(
					text,
					(key): key is Key =>
						key.length <= MAX_KEY_LENGTH && isCanonicalKey(key),
					"a key",
				) as Take<Key>,
			),
			(keys) => keys.length <= MAX_KEYS,
			`at most ${String(MAX_KEYS)} keys`,
		),
	},
	text: { text: upTo(MAX_TEXT) },
	mouse: { input: mouseInput },
	paste: { text: pasted },
	resize: terminalCells,
	wheel: {
		lines: such(within(1_000_000), (lines) => lines !== 0, "other than 0"),
	},
	copy: {
		selection: recordOf<Selection>({
			anchor: cell,
			head: cell,
			unit: oneOf("cell", "word", "line"),
		}),
	},
	find: { query: upTo(MAX_QUERY), caseSensitive: flag, word: flag },
	"find-step": { delta: oneOf(1, -1) },
	visible: { visible: flag },
	focus: { focused: flag },
	ack: { seq: upToNumber(Number.MAX_SAFE_INTEGER) },
	colors: {
		foreground: rgb,
		background: rgb,
		palette: optional(
			such(
				listOf(rgb),
				(palette) => palette.length === 256,
				"a palette of 256 colours",
			),
		),
	},
});

const controlRequest = exactly({
	...attachmentIdentity,
	message: pageToControl,
});

export function validateControlRequest(value: unknown): ViewRequest {
	try {
		return controlRequest(value, "request");
	} catch (error) {
		if (!(error instanceof Malformed)) throw error;
		throw new TerminalFailure("invalid_request", { cause: error });
	}
}
