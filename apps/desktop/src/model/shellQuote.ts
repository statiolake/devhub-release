/**
 * One quoting rule for the whole app.
 *
 * `ssh host -- a b c` does **not** deliver an argv. OpenSSH joins the words
 * with spaces and hands the string to the remote login shell, so a runtime
 * that runs anything on another machine has to compose that command line
 * itself — and the moment there are two functions that do it, one of them is
 * the one that gets a branch name with a quote in it wrong.
 *
 * So it is here, once: the remote runtimes, the scripts DevHub writes and a
 * path put into a terminal all quote with it. The contract is *any* bytes in,
 * one shell word out. The local runtime never calls it: locally the argv is
 * handed to `spawn`, which is the same guarantee obtained for free.
 *
 * The rule is the single-quote rule, and it is the only POSIX quoting rule
 * with no exceptions: inside `'…'` every byte is literal, including `$`,
 * backslash, newline and `!`, and the one byte that cannot appear is the
 * single quote itself — which is written by leaving the string, escaping one
 * quote, and going back in. Nothing here needs to know what the bytes mean,
 * which is why nothing here can be wrong about a byte it has not met.
 *
 * `launcher.ts` and `install.ts` build shell scripts with the same helper for
 * the same reason: a path a person chose is not a token DevHub gets to assume
 * anything about.
 */

/**
 * Quote one value as exactly one POSIX shell word, whatever is in it.
 *
 * The empty string quotes to `''` rather than to nothing, which is the case
 * that a naive "quote if it looks dangerous" rule always gets wrong: an
 * unquoted empty argument disappears from the command line entirely, turning
 * `git commit -m ""` into `git commit -m` and a message into a missing one.
 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** What a shell reads as itself: a word of only these needs no quotes. */
const BARE = /^[A-Za-z0-9_@%+=:,./-]+$/u;

/** What a prompt takes for a key: a backspace typed inside quotes deletes the quote before it. A new line in quotes is one. */
const KEYS = /[^\P{Cc}\n]/u;

/**
 * `value` as one shell word for a line a person reads (typed at their
 * prompt, dropped into their terminal): left bare when it has nothing a
 * shell reads, quoted as `shellQuote` does otherwise. One with a control
 * character is spelled for `printf` to print, since the prompt acts on such
 * a character before the shell sees the quotes around it.
 */
export function readableShellWord(value: string): string {
  if (KEYS.test(value)) return `"$(printf '${printfFormat(value)}')"`;
  return BARE.test(value) ? value : shellQuote(value);
}

/** `value` as the format `printf` prints it from, with nothing in it a prompt or single quotes read. */
function printfFormat(value: string): string {
  return value.replace(/[\p{Cc}'\\%]/gu, (one) =>
    one === "%"
      ? "%%"
      : Array.from(
          new TextEncoder().encode(one),
          (byte) => `\\${byte.toString(8).padStart(3, "0")}`,
        ).join(""),
  );
}

/**
 * Quote a whole argv into one command line.
 *
 * The join is a plain space because every word is already exactly one word;
 * that is the property `shellQuote` exists to establish, and it is what makes
 * this function boring enough to be the only one.
 */
export function shellQuoteArgv(argv: readonly string[]): string {
  return argv.map(shellQuote).join(" ");
}
