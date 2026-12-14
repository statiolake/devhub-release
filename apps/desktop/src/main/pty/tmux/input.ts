/**
 * What is written to a PTY (`PtyInput`), as the tmux commands that write
 * it: `send-keys` without `-K`, so no key table of tmux's ever runs and a
 * key is the program's. Pure, and the one encoding both halves of the port
 * use: main's commands (`terminal/tmux.ts`'s `ptySend`, which fills in the
 * window, `PTY_TARGET`, after it has read the window's id in the same
 * permit) and the pty host's stream (`machineStream.ts`, which names the
 * pane it routes by).
 *
 * The server encodes, not the view, because tmux is the terminal the
 * program talks to: it knows whether the program asked for bracketed paste
 * (no format says so; `paste-buffer -p` brackets exactly when it did) and
 * which mouse reports it reads.
 */

import { randomBytes } from "node:crypto";
import type { PtyInput, PtyMouse } from "../ptyServer.js";
import type { KeyStroke } from "../../pane/ports.js";

/** What a command names its window by until it is filled in. */
export const PTY_TARGET = "\u0000pty-target";

/** Which mouse reports a PTY's program asked for (tmux's `mouse_*_flag`). */
export interface PtyMouseModes {
	readonly any: boolean;
	readonly button: boolean;
	readonly standard: boolean;
	readonly sgr: boolean;
}

/**
 * How a word reaches tmux: `argv`, as a client's argument, where a
 * trailing `;` ends a command (`tmuxWord`); `line`, inside a control
 * client's command line, which is quoted whole (`commandLine`).
 */
export type WordForm = "argv" | "line";

/**
 * A word for tmux's argv: a trailing `;` ends a command there, so it is
 * written `\;` (tmux takes the backslash back off). A NUL cannot pass.
 */
export function tmuxWord(text: string): string {
	if (text.includes("\0")) throw new Error("a NUL cannot be sent");
	return text.endsWith(";") ? `${text.slice(0, -1)}\\;` : text;
}

/** Whether `text` holds a C0 control character, or DEL. */
function hasControl(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

function wordIn(form: WordForm, text: string): string {
	if (form === "argv") return tmuxWord(text);
	if (text.includes("\0")) throw new Error("a NUL cannot be sent");
	return text;
}

const NAMED: Readonly<Record<string, string>> = {
	CR: "Enter",
	Esc: "Escape",
	BS: "BSpace",
	Del: "DC",
	Insert: "IC",
	PageUp: "PPage",
	PageDown: "NPage",
	Tab: "Tab",
	Up: "Up",
	Down: "Down",
	Left: "Left",
	Right: "Right",
	Home: "Home",
	End: "End",
	...Object.fromEntries(
		Array.from({ length: 12 }, (_, i) => [
			`F${String(i + 1)}`,
			`F${String(i + 1)}`,
		]),
	),
};

/** One key as tmux's `send-keys` takes it: a key name, or literal text (`-l`). */
export function tmuxKey(
	key: KeyStroke,
): { readonly name: string } | { readonly literal: string } {
	const mods = `${key.ctrl ? "C-" : ""}${key.alt ? "M-" : ""}`;
	if ("char" in key.key) {
		const char = key.key.char;
		if (mods === "" && !key.shift) return { literal: char };
		const base = char === " " ? "Space" : char;
		return { name: `${mods}${key.shift ? "S-" : ""}${base}` };
	}
	if (key.key.name === "Tab" && key.shift && mods === "")
		return { name: "BTab" };
	const name = NAMED[key.key.name];
	if (name === undefined)
		throw new Error(`${key.spelled}: a terminal has no such key`);
	return { name: `${mods}${key.shift ? "S-" : ""}${name}` };
}

/** One `set-buffer` at most: an argument is at most 128 KiB. */
export const PASTE_CHUNK = 64 * 1024;

export function sendsFor(
	input: PtyInput,
	mouse: PtyMouseModes,
	form: WordForm,
): readonly (readonly string[])[] {
	switch (input.kind) {
		case "text":
			// A control client's command line holds no line break: text with
			// a control character in it goes as its bytes.
			if (form === "line" && hasControl(input.text))
				return [hexSend(new TextEncoder().encode(input.text))];
			return input.text.length === 0
				? []
				: [
						[
							"send-keys",
							"-t",
							PTY_TARGET,
							"-l",
							"--",
							wordIn(form, input.text),
						],
					];
		case "keys":
			return input.keys.map((key) => {
				const sent = tmuxKey(key);
				return "name" in sent
					? ["send-keys", "-t", PTY_TARGET, sent.name]
					: [
							"send-keys",
							"-t",
							PTY_TARGET,
							"-l",
							"--",
							wordIn(form, sent.literal),
						];
			});
		case "paste":
			return pasteSends(input.text, form);
		case "mouse": {
			const bytes = mouseBytes(input.event, mouse);
			return bytes === undefined ? [] : [hexSend(bytes)];
		}
		case "bytes":
			return input.bytes.length === 0 ? [] : [hexSend(input.bytes)];
	}
}

/**
 * A paste through a buffer of its own: `paste-buffer -p` brackets it when
 * the program asked, and turns its newlines into the carriage returns a
 * terminal sends; `-d` deletes the buffer once pasted.
 */
function pasteSends(text: string, form: WordForm): string[][] {
	if (text.length === 0) return [];
	if (text.includes("\0")) throw new Error("a NUL cannot be pasted");
	const name = `devhub-paste-${randomBytes(6).toString("hex")}`;
	const sends: string[][] = [];
	for (let at = 0; at < text.length; at += PASTE_CHUNK) {
		const chunk = text.slice(at, at + PASTE_CHUNK);
		sends.push([
			"set-buffer",
			...(at === 0 ? [] : ["-a"]),
			"-b",
			name,
			"--",
			wordIn(form, chunk),
		]);
	}
	sends.push(["paste-buffer", "-p", "-d", "-b", name, "-t", PTY_TARGET]);
	return sends;
}

function hexSend(bytes: Uint8Array): string[] {
	return [
		"send-keys",
		"-t",
		PTY_TARGET,
		"-H",
		...Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")),
	];
}

/**
 * A mouse event as the program asked to be told it (xterm's reports), or
 * nothing when it asked for none of this kind: a terminal does not report
 * what its program did not ask for.
 */
export function mouseBytes(
	event: PtyMouse,
	modes: PtyMouseModes,
): Uint8Array | undefined {
	if (!modes.standard && !modes.button && !modes.any) return undefined;
	if (event.action === "move" && !modes.button && !modes.any) return undefined;
	const mods =
		(event.shift ? 4 : 0) + (event.alt ? 8 : 0) + (event.ctrl ? 16 : 0);
	let code: number;
	switch (event.action) {
		case "press":
			code = event.button;
			break;
		case "release":
			code = modes.sgr ? event.button : 3;
			break;
		case "move":
			code = 32 + event.button;
			break;
		case "wheel-up":
			code = 64;
			break;
		case "wheel-down":
			code = 65;
			break;
	}
	code += mods;
	const x = Math.max(0, Math.floor(event.x)) + 1;
	const y = Math.max(0, Math.floor(event.y)) + 1;
	if (modes.sgr) {
		const end = event.action === "release" ? "m" : "M";
		return new TextEncoder().encode(
			`\x1b[<${String(code)};${String(x)};${String(y)}${end}`,
		);
	}
	// The old encoding has a byte a number: past 223 it cannot say where.
	if (x > 223 || y > 223) return undefined;
	return new Uint8Array([0x1b, 0x5b, 0x4d, 32 + code, 32 + x, 32 + y]);
}
