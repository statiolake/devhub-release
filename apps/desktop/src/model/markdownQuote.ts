/**
 * Words of someone else's put whole into a Markdown text DevHub writes: a
 * report, a message. Every line stays theirs, whatever Markdown is in it.
 */

export function quoted(text: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}
