/** Escape sequences a terminal program writes: CSI, OSC, and the two-byte ones. */
const ESCAPES =
  // eslint-disable-next-line no-control-regex -- terminal escapes are control characters
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/gu;

/** `text` without them: its colours, its links, where it moved the cursor. */
export const withoutEscapes = (text: string): string =>
  text.replace(ESCAPES, "");
