const STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * A byte order mark is kept. Undefined: not UTF-8, one cut short in a character
 * included.
 */
export function utf8Of(bytes: Uint8Array): string | undefined {
  try {
    return STRICT.decode(bytes);
  } catch {
    return undefined;
  }
}

/** The mark is the file's encoding, not its text. */
export const withoutMark = (text: string): string =>
  text.replace(/^\uFEFF/u, "");
