const STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `bytes` as text, a byte order mark kept; undefined when they are not UTF-8, one cut short in a character included. */
export function utf8Of(bytes: Uint8Array): string | undefined {
  try {
    return STRICT.decode(bytes);
  } catch {
    return undefined;
  }
}

/** `text` without the byte order mark an editor may have written: the file's encoding, not its text. */
export const withoutMark = (text: string): string =>
  text.replace(/^\uFEFF/u, "");
