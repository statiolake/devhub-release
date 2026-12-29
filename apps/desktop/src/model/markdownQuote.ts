/**
 * Words of someone else's put whole into a Markdown text DevHub writes: a
 * report, a message. Every line stays theirs, whatever Markdown is in it.
 */

/** `text` as a block quote, a line of it a line of the quote. */
export function quoted(text: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}
