/** Bytes as text on a wire that carries only JSON, and back. */

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // By stretches: a call takes only so many arguments.
  const stretch = 0x8000;
  for (let at = 0; at < bytes.length; at += stretch)
    binary += String.fromCharCode(...bytes.subarray(at, at + stretch));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
