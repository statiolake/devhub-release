/** For the words of a Markdown link or picture, which its brackets would end. */
export function markdownLabel(text: string): string {
  return text.replace(/[[\]]/gu, "");
}
