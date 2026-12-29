/**
 * The text encodings the Editor reads and writes files in (`docs/editor.md`
 * "Encodings"): the one list. The `editor.encoding` fact and
 * `editor.fallback_encoding` take their values from it, `:reopen` completes
 * from it, the status bar names a buffer's by it, and main's decoder
 * (`main/editorHost/textEncoding.ts`) maps each to its codec.
 *
 * - **Unicode** (`unicode: true`): UTF-8, UTF-16 LE and BE. A file may
 *   start with a byte order mark (`editor.bom`), which is kept on a write.
 * - **Japanese legacy**: Shift_JIS, as Windows writes it (CP932, with the
 *   NEC and IBM extensions: ①, ㈱, 髙), and EUC-JP. They have no BOM.
 */

export const TEXT_ENCODINGS = [
  { id: "utf-8", label: "UTF-8", unicode: true },
  { id: "utf-16le", label: "UTF-16 LE", unicode: true },
  { id: "utf-16be", label: "UTF-16 BE", unicode: true },
  { id: "shift_jis", label: "Shift_JIS", unicode: false },
  { id: "euc-jp", label: "EUC-JP", unicode: false },
] as const;

export type TextEncoding = (typeof TEXT_ENCODINGS)[number]["id"];

/** The encodings told apart by trying them, when a file is neither marked nor UTF-8. */
export const FALLBACK_ENCODINGS = ["shift_jis", "euc-jp"] as const;
/** The one of them where nobody chose. */
export const DEFAULT_FALLBACK_ENCODING = FALLBACK_ENCODINGS[0];
export type FallbackEncoding = (typeof FALLBACK_ENCODINGS)[number];

/** Every encoding's id, in the list's order. */
export const TEXT_ENCODING_IDS: readonly TextEncoding[] = TEXT_ENCODINGS.map(
  (one) => one.id,
);

export function isTextEncoding(value: unknown): value is TextEncoding {
  return TEXT_ENCODING_IDS.includes(value as TextEncoding);
}

function factsOf(encoding: TextEncoding) {
  return TEXT_ENCODINGS.find((one) => one.id === encoding)!;
}

/** What the person reads an encoding as (the status bar, a notice). */
export function encodingLabel(encoding: TextEncoding): string {
  return factsOf(encoding).label;
}

/** Whether a file in `encoding` may carry a byte order mark. */
export function takesBom(encoding: TextEncoding): boolean {
  return factsOf(encoding).unicode;
}

/**
 * How a read takes a file's bytes as text: in `encoding` (`:reopen`), or in
 * the one found, with `fallback` (`editor.fallback_encoding`) when Shift_JIS
 * and EUC-JP both read it.
 */
export interface Decoding {
  readonly encoding?: TextEncoding;
  readonly fallback: FallbackEncoding;
}

/** A file's bytes as text, as they were read. */
export interface DecodedText {
  /** Without the BOM; line ends as the file has them. */
  readonly text: string;
  readonly encoding: TextEncoding;
  readonly bom: boolean;
  /** The other encoding the file could be read in, when the fallback chose. */
  readonly ambiguous?: TextEncoding;
}
