/**
 * How a command line's words read, for every `devhub --tell` verb and the
 * browser's words under it (docs/devhub-cli.md, "Words"): one rule, so no
 * verb reads a word otherwise. The `devhub` command (`cli/`, Go) reads its
 * own options by the same rule (`ParseArguments`).
 *
 * - `--` ends the options: every word after it is text, whatever it looks
 *   like.
 * - Before it, `--help` or `-h` is help wherever it stands: never an
 *   argument.
 * - Before it, a word shaped as an option (`optionShaped`) is one: a verb
 *   takes the options it knows and refuses any other, never as text.
 */

/** The word after which every word is text. */
export const END_OF_OPTIONS = "--";

/** Whether `words` ask for help: `--help` or `-h` before any `--`. */
export function asksForHelp(words: readonly string[]): boolean {
	for (const word of words) {
		if (word === END_OF_OPTIONS) return false;
		if (word === "--help" || word === "-h") return true;
	}
	return false;
}

/**
 * Whether `word` is shaped as an option: `--name` or `--name=value`, or
 * `-x…` with no space in it. `-` alone (stdin), `-3`, and a phrase such as
 * "- one item" are text.
 */
export function optionShaped(word: string): boolean {
	return (
		(word.startsWith("--") && word.length > 2) ||
		/^-[A-Za-z][^\s=]*(?:=|$)/u.test(word)
	);
}
