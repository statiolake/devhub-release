/**
 * What is written to a PTY (`PtyInput`), as the tmux commands that write it,
 * for both halves of the port: `send-keys` without `-K`, so no key table of
 * tmux's ever runs and a key is the program's.
 *
 * tmux knows how the program reads its cursor keys, and whether it asked for
 * bracketed paste: no format says so, but `paste-buffer -p` brackets exactly
 * when it did.
 */

import { splitsPair } from "../../../model/splitsPair.js";
import { hexPairs } from "../../../model/hexText.js";
import { tmuxArgument } from "../../terminal/tmuxWords.js";
import { PASTE_BUFFER_PREFIX } from "./names.js";
import { randomBytes } from "node:crypto";
import { Refusal } from "../../../model/refusal.js";
import type { PtyInput } from "../ptyServer.js";
import { keyParts, type Key } from "../../../model/vimKeys.js";
import { hasControlCharacter } from "../../../model/controlCharacters.js";

/** What a command names its window by until it is filled in. */
export const PTY_TARGET = "\u0000pty-target";

/**
 * Said before what is typed to a pane another tmux client put into a mode (copy
 * mode): there a key is the mode's, not the program's, and one that opens tmux's
 * prompt holds up every command after it on the client that sent it.
 */
export const outOfModes = (target: string): readonly string[] => [
	"copy-mode",
	"-q",
	"-t",
	target,
];

/** `target`: a pane's id. */
export const filledIn = (
	words: readonly string[],
	target: string,
): readonly string[] =>
	words.map((word) => (word === PTY_TARGET ? target : word));

/**
 * How a word reaches tmux: `argv`, as a client's argument, where a
 * trailing `;` ends a command (`tmuxArgument`); `line`, inside a control
 * client's command line, which is quoted whole (`commandLine`).
 */
export type WordForm = "argv" | "line";

function nulRefused(): Refusal {
	return new Refusal(
		"NUL（値 0 の文字）が含まれているため、ターミナルに何も送っていません。取り除いてから、もう一度送ってください。",
	);
}

function wordIn(form: WordForm, text: string): string {
	if (text.includes("\0")) throw nulRefused();
	return form === "argv" ? tmuxArgument(text) : text;
}

/** `model/vimKeys.ts`'s names, by tmux's. */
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

/** A key name, or literal text (`-l`). */
export function tmuxKey(
	key: Key,
):
	| { readonly kind: "named"; readonly name: string }
	| { readonly kind: "literal"; readonly text: string } {
	const { modifiers, name, char } = keyParts(key);
	const named = name === undefined ? char : NAMED[name];
	if (named === undefined || modifiers.has("D"))
		throw new Refusal(
			`${key}: ターミナルにこのキーはありません。何も送っていません。`,
		);
	const mods = `${modifiers.has("C") ? "C-" : ""}${modifiers.has("M") ? "M-" : ""}`;
	const shift = modifiers.has("S");
	if (char !== undefined) {
		if (modifiers.size === 0) return { kind: "literal", text: char };
		// Meta with a capital is the capital after an escape: tmux writes
		// `M-S-x` as `M-x` to a program that did not ask for extended keys.
		if (shift && mods === "M-")
			return { kind: "named", name: `M-${char.toUpperCase()}` };
		return {
			kind: "named",
			name: `${mods}${shift ? "S-" : ""}${char === " " ? "Space" : char}`,
		};
	}
	if (name === "Tab" && shift && mods === "")
		return { kind: "named", name: "BTab" };
	return { kind: "named", name: `${mods}${shift ? "S-" : ""}${named}` };
}

/** One `set-buffer` at most, well under `EXEC_ARGUMENT_LIMIT`. */
export const PASTE_CHUNK = 64 * 1024;

export function sendsFor(
	input: PtyInput,
	form: WordForm,
): readonly (readonly string[])[] {
	switch (input.kind) {
		case "text":
			// A control client's command line holds no line break: text with
			// a control character in it goes as its bytes.
			if (form === "line" && hasControlCharacter(input.text))
				return [hexSend(new TextEncoder().encode(input.text))];
			return input.text.length === 0 ? [] : [textSend(input.text, form)];
		case "keys":
			return input.keys.map((key) => {
				const sent = tmuxKey(key);
				return sent.kind === "named"
					? ["send-keys", "-t", PTY_TARGET, sent.name]
					: textSend(sent.text, form);
			});
		case "paste":
			return pasteSends(input.text, form);
		case "bytes":
			return input.bytes.length === 0 ? [] : [hexSend(input.bytes)];
	}
}

/** Through a buffer of its own: `docs/terminal-mode.md`, "Paste". */
function pasteSends(text: string, form: WordForm): string[][] {
	if (text.length === 0) return [];
	if (text.includes("\0")) throw nulRefused();
	const name = `${PASTE_BUFFER_PREFIX}${randomBytes(6).toString("hex")}`;
	const sends: string[][] = [];
	for (let at = 0, end = 0; at < text.length; at = end) {
		end = at + PASTE_CHUNK;
		// Each word is encoded by itself: a character is never cut in two.
		if (splitsPair(text, end)) end -= 1;
		const chunk = text.slice(at, end);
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

function textSend(text: string, form: WordForm): string[] {
	return ["send-keys", "-t", PTY_TARGET, "-l", "--", wordIn(form, text)];
}

function hexSend(bytes: Uint8Array): string[] {
	return ["send-keys", "-t", PTY_TARGET, "-H", ...hexPairs(bytes)];
}
