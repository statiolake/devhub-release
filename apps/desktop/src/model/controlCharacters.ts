/**
 * Whether `text` has a character that is not of a line of text: a C0
 * control (a line break and a tab are two) or DEL.
 */
export function hasControlCharacter(text: string): boolean {
  // eslint-disable-next-line no-control-regex -- control characters are the point
  return /[\u0000-\u001f\u007f]/u.test(text);
}
