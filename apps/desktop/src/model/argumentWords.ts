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
 * - Before it, `-` alone, where a text may come from a pipe, is what is
 *   piped in.
 */

/** The word after which every word is text. */
export const END_OF_OPTIONS = "--";

/** Text given as this is read from what is piped in. */
export const STDIN_TEXT = "-";

/** Whether `word` is one that asks for help. */
export function isHelpWord(word: string): boolean {
  return word === "--help" || word === "-h";
}

/** Whether `words` ask for help: `--help` or `-h` before any `--`. */
export function asksForHelp(words: readonly string[]): boolean {
  for (const word of words) {
    if (word === END_OF_OPTIONS) return false;
    if (isHelpWord(word)) return true;
  }
  return false;
}

/**
 * Whether `word` is shaped as an option: `--name`, `-x…`, or either with
 * `=value` (the value is anything), and no blank in the name. `-` alone
 * (stdin), `-3`, and a phrase such as "- one item" or "-- a comment" are
 * text.
 */
export function optionShaped(word: string): boolean {
  return /^(?:--[^\s=]|-[A-Za-z])[^\s=]*(?:=|$)/u.test(word);
}

/** The entries of a list written in one text, divided by commas: `a, b ,c`. */
export function splitList(text: string): string[] {
  return text
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");
}
