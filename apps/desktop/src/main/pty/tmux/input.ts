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
 * program talks to: it knows how the program reads its cursor keys, and
 * whether it asked for bracketed paste (no format says so; `paste-buffer
 * -p` brackets exactly when it did).
 */

import { hexPairs } from "../../../model/hexText.js";
import { PASTE_BUFFER_PREFIX } from "./names.js";
import { randomBytes } from "node:crypto";
import { Refusal } from "../../../model/refusal.js";
import type { PtyInput } from "../ptyServer.js";
import { keyParts, type Key } from "../../../model/vimKeys.js";
import { hasControlCharacter } from "../../../model/controlCharacters.js";

/** What a command names its window by until it is filled in. */
export const PTY_TARGET = "\u0000pty-target";

/** A command's `words` with its window filled in: `target`, a pane's id. */
export const filledIn = (
	words: readonly string[],
	target: string,
): readonly string[] =>
	words.map((word) => (word === PTY_TARGET ? target : word));

/**
 * How a word reaches tmux: `argv`, as a client's argument, where a
 * trailing `;` ends a command (`tmuxWord`); `line`, inside a control
 * client's command line, which is quoted whole (`commandLine`).
 */
export type WordForm = "argv" | "line";

function nulRefused(): Refusal {
	return new Refusal(
		"NUL（値 0 の文字）が含まれているため、ターミナルに何も送っていません。取り除いてから、もう一度送ってください。",
	);
}

/**
 * A word for tmux's argv: a trailing `;` ends a command there, so it is
 * written `\;` (tmux takes the backslash back off). A NUL cannot pass.
 */
export function tmuxWord(text: string): string {
	if (text.includes("\0")) throw nulRefused();
	return text.endsWith(";") ? `${text.slice(0, -1)}\\;` : text;
}

function wordIn(form: WordForm, text: string): string {
	if (form === "argv") return tmuxWord(text);
	if (text.includes("\0")) throw nulRefused();
	return text;
}

/** DevHub's named keys (`model/vimKeys.ts`) by tmux's names. */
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
	key: Key,
): { readonly name: string } | { readonly literal: string } {
	const { modifiers, name, char } = keyParts(key);
	const named = name === undefined ? char : NAMED[name];
	if (named === undefined || modifiers.has("D"))
		throw new Refusal(
			`${key}: ターミナルにこのキーはありません。何も送っていません。`,
		);
	const mods = `${modifiers.has("C") ? "C-" : ""}${modifiers.has("M") ? "M-" : ""}`;
	const shift = modifiers.has("S");
	if (char !== undefined) {
		if (modifiers.size === 0) return { literal: char };
		// Meta with a capital is the capital after an escape: tmux writes
		// `M-S-x` as `M-x` to a program that did not ask for extended keys.
		if (shift && mods === "M-") return { name: `M-${char.toUpperCase()}` };
		return {
			name: `${mods}${shift ? "S-" : ""}${char === " " ? "Space" : char}`,
		};
	}
	if (name === "Tab" && shift && mods === "") return { name: "BTab" };
	return { name: `${mods}${shift ? "S-" : ""}${named}` };
}

/** One `set-buffer` at most: an argument is at most 128 KiB. */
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
	if (text.includes("\0")) throw nulRefused();
	const name = `${PASTE_BUFFER_PREFIX}${randomBytes(6).toString("hex")}`;
	const sends: string[][] = [];
	for (let at = 0, end = 0; at < text.length; at = end) {
		end = at + PASTE_CHUNK;
		// Each word is encoded by itself: a character is never cut in two.
		if (/[\uD800-\uDBFF]/u.test(text.charAt(end - 1)) && end < text.length)
			end -= 1;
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

function hexSend(bytes: Uint8Array): string[] {
	return ["send-keys", "-t", PTY_TARGET, "-H", ...hexPairs(bytes)];
}
