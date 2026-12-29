/** `bytes` as a Buffer over the same memory: nothing is copied. For Node's processes. */
export function bufferOf(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** What `base64` holds as a URL that carries it. */
export function dataUrl(mediaType: string, base64: string): string {
  return `data:${mediaType};base64,${base64}`;
}

/** What a `data:` URL says of itself, and its `body` as written. */
export interface DataUrl {
  /** Without its parameters; "" when it names none. */
  readonly mediaType: string;
  /** Whether `body` is base64; else it is percent-encoded text. */
  readonly base64: boolean;
  readonly body: string;
}

/** `url`, when it is a `data:` one, in its parts. */
export function dataUrlOf(url: string): DataUrl | undefined {
  const comma = url.indexOf(",");
  if (!url.startsWith("data:") || comma < 0) return undefined;
  const [mediaType = "", ...parameters] = url
    .slice("data:".length, comma)
    .split(";");
  return {
    mediaType,
    base64: parameters.at(-1) === "base64",
    body: url.slice(comma + 1),
  };
}

/** What `view` looks at, as its bytes: the same memory. */
export function bytesOf(view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}
