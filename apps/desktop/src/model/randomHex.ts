/** 128 random bits in hex: a name no other thing has. */
import { hexText } from "./hexText.js";

export function randomHex(): string {
  // Not `randomUUID`: the phone's page may be no secure context.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return hexText(bytes);
}
