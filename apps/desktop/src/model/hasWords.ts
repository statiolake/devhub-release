/** Whether `text` was given and says something: not only blanks. */
export function hasWords(text: string | undefined): text is string {
  return text !== undefined && text.trim() !== "";
}
