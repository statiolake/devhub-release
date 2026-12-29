/** `text` as the words of a Markdown link or picture, `[here]`: without the brackets that would end them. */
export function markdownLabel(text: string): string {
  return text.replace(/[[\]]/gu, "");
}
