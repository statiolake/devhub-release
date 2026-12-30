/** A letter or a digit, of any script: anything a name is read by. */
export function hasLetter(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}
