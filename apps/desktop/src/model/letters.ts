/** Whether `text` has a letter or a digit in it, of any script: anything a name is read by. */
export function hasLetter(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}
