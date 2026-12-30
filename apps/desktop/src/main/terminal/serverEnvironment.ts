/**
 * What a tmux server's and the PTY session's environments are made to be, as
 * commands and as `source-file` text.
 */

import { PTY_SESSION_TARGET } from "../pty/tmux/names.js";
import { quoteWord } from "../pty/tmux/tmuxControl.js";
import { tmuxArgument } from "./tmuxWords.js";

/** For the PTYs that are open too. */
export function historyLimitArgs(lines: number): readonly string[] {
	return ["set-option", "-g", "history-limit", String(lines)];
}

/** Values travel as argv, never through a config file. */
export function themeEnvironmentArgs(
	environment: Readonly<Record<string, string>>,
): readonly string[] {
	return Object.keys(environment)
		.sort()
		.flatMap((name, index) => [
			...(index === 0 ? [] : [";"]),
			"set-environment",
			"-g",
			name,
			tmuxArgument(environment[name] ?? ""),
		]);
}

/**
 * The names `show-environment` lists: one variable a line, `NAME=value`, or
 * `-NAME` for one marked to be removed from what a pane gets. tmux shows a
 * newline in a value as another character, so a line is never a value's second
 * line.
 */
export function listedEnvironmentNames(listing: string): string[] {
	const names: string[] = [];
	for (const line of listing.split("\n")) {
		const entry = line.startsWith("-") ? line.slice(1) : line;
		const end = entry.indexOf("=");
		const name = end === -1 ? entry : entry.slice(0, end);
		if (name.length > 0 && !name.startsWith("-")) names.push(name);
	}
	return names;
}

/**
 * What `source-file -` reads to make a server's global environment
 * `environment`, whole: `present` is what the server holds now, and what of it
 * is not in `environment` is removed.
 *
 * Read from the client's stdin, never put on its argv: the environment is the
 * person's, tokens and all, and argv is what `ps` shows anyone on the machine.
 * Nor is it bounded there by `TMUX_COMMAND_LIMIT`.
 */
export function serverEnvironmentSource(
	environment: Readonly<Record<string, string>>,
	present: readonly string[],
): string {
	const removed = [...new Set(present)]
		.filter((name) => !Object.hasOwn(environment, name))
		.sort()
		.map((name) => `set-environment -gu ${quoteWord(name)}\n`);
	const set = Object.keys(environment)
		.filter((name) => name.length > 0)
		.sort()
		.map(
			(name) =>
				`set-environment -g ${quoteWord(name)} ${quoteWord(environment[name] ?? "")}\n`,
		);
	return [...removed, ...set].join("");
}

export function sessionEnvironmentSource(names: readonly string[]): string {
	return [...new Set(names)]
		.sort()
		.map(
			(name) =>
				`set-environment -t ${quoteWord(PTY_SESSION_TARGET)} -u ${quoteWord(name)}\n`,
		)
		.join("");
}

/**
 * The PTY session holds no environment of its own: a session's variables
 * shadow the server's global ones in every pane made in it afterwards, and
 * `new-session -e` keeps the first pane's there — its origin, and the first
 * Agent's own variables, a profile's included — for every later pane to
 * inherit. So what `new-session` was given is taken off the session again
 * in the queue that made it; each pane is given its own (`envArguments`).
 */
export function sessionEnvironmentRemoved(names: readonly string[]): string[] {
	return [...names]
		.sort()
		.flatMap((name) => [
			";",
			"set-environment",
			"-t",
			PTY_SESSION_TARGET,
			"-u",
			name,
		]);
}
