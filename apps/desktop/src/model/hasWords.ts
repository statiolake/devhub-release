export function hasWords(text: string | undefined): text is string {
  return text !== undefined && text.trim() !== "";
}
