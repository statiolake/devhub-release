/** Each of `bytes` as two hex digits. */
export function hexPairs(bytes: Iterable<number>): string[] {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
}

/** `bytes` in hex, two digits each. */
export function hexText(bytes: Iterable<number>): string {
  return hexPairs(bytes).join("");
}

/** `U+200B`'s label: the code point in hex, at least four digits. */
export function codeLabel(codePoint: number): string {
  return codePoint.toString(16).toUpperCase().padStart(4, "0");
}
