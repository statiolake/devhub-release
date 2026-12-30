/** SHA-256 in hex: how DevHub names and compares contents. For Node's processes. */

import { createHash } from "node:crypto";

/** `length`: that many of its characters, for a name. */
export function sha256Hex(of: string | Uint8Array, length = 64): string {
  return createHash("sha256").update(of).digest("hex").slice(0, length);
}

export function isSha256Hex(text: string, length = 64): boolean {
  return text.length === length && /^[0-9a-f]+$/u.test(text);
}
