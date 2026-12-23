/**
 * How a text of the person's is said to tmux: as an argument, as a format,
 * as a word of its configuration, as a pane's own variables.
 */

import { portFailure } from "./ports.js";
import { isEnvironmentName } from "../../model/agentProfile.js";

/**
 * `text` as one argument of a tmux command in argv, where tmux reads nothing
 * of it but a `;` at its end, which ends the command unless written `\;`.
 */
export function tmuxArgument(text: string): string {
	return text.replace(/;$/u, "\\;");
}

/**
 * `text` as an argument tmux expands as a format (a start folder, a pane's
 * title), standing for itself. A `#` begins what is expanded — `#{pid}`, and
 * `#(command)`, which tmux runs — and is written `##`; before a `[`, where
 * it begins a style, tmux leaves every `#` as it is.
 */
export function tmuxFormatText(text: string): string {
	return tmuxArgument(text.replace(/#+(?!#|\[)/gu, "$&$&"));
}

/**
 * `word` as one word of a tmux configuration: in single quotes, where tmux
 * expands nothing (no `$`, no `~`, no `#{}`, no `;`), a quote written `'\''`
 * and a backslash `'\\'` outside them — inside, tmux would take one before
 * a newline for a continued line.
 */
export function tmuxConfigWord(word: string): string {
	let quoted = "'";
	for (const character of word) {
		if (character === "'") quoted += "'\\''";
		else if (character === "\\") quoted += "'\\\\'";
		else quoted += character;
	}
	return `${quoted}'`;
}

/**
 * `new-session -e KEY=VALUE` for each of a session's own variables.
 *
 * Sorted, so the argv a launch produces depends on what is being launched and
 * nothing else. The server's global environment — this DevHub's, stated to
 * the server before it makes a pane there (`stateServerEnvironment`) — is
 * what every pane inherits, PATH aside (`PaneTools.path`); these are the additions
 * to it: the session's origin, always, and an Agent profile's own variables
 * on top.
 */
export function envArguments(
	env: Readonly<Record<string, string>> | undefined,
): string[] {
	if (!env) return [];
	const args: string[] = [];
	for (const key of Object.keys(env).sort()) {
		if (!isEnvironmentName(key)) throw portFailure("failed");
		const value = env[key] ?? "";
		if (value.includes("\0")) throw portFailure("failed");
		args.push("-e", tmuxArgument(`${key}=${value}`));
	}
	return args;
}
