/**
 * How a command line's words read, for every `devhub --tell` verb and the
 * browser's words under it (`docs/devhub-cli.md`, "Words"). The `devhub`
 * command (`cli/`, Go) reads its own options by the same rule
 * (`ParseArguments`).
 */

export const END_OF_OPTIONS = "--";

export const STDIN_TEXT = "-";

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
 * Whether `word` is shaped as an option: a phrase, whose blank comes before any
 * `=`, is text.
 */
export function optionShaped(word: string): boolean {
  return /^(?:--[^\s=]|-[A-Za-z])[^\s=]*(?:=|$)/u.test(word);
}

export function splitList(text: string): string[] {
  return text
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");
}
