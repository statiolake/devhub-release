/** SHA-256 of bytes or of a text (UTF-8), in hex: how DevHub names and compares contents. For Node's processes. */

import { createHash } from "node:crypto";

/** The hash of `of`, in hex; `length`: that many of its characters, for a name. */
export function sha256Hex(of: string | Uint8Array, length = 64): string {
  return createHash("sha256").update(of).digest("hex").slice(0, length);
}

/** Whether `text` is one, whole; `length`: or that many of its characters, as a name has them. */
export function isSha256Hex(text: string, length = 64): boolean {
  return text.length === length && /^[0-9a-f]+$/u.test(text);
}
