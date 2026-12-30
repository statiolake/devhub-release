/**
 * The text encodings the Editor reads and writes files in (`docs/editor.md`
 * "Encodings"): the one list. Shift_JIS is as Windows writes it (CP932, with
 * the NEC and IBM extensions: ①, ㈱, 髙).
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

export const TEXT_ENCODING_IDS: readonly TextEncoding[] = TEXT_ENCODINGS.map(
  (one) => one.id,
);

export function isTextEncoding(value: unknown): value is TextEncoding {
  return TEXT_ENCODING_IDS.includes(value as TextEncoding);
}

function factsOf(encoding: TextEncoding) {
  return TEXT_ENCODINGS.find((one) => one.id === encoding)!;
}

export function encodingLabel(encoding: TextEncoding): string {
  return factsOf(encoding).label;
}

export function takesBom(encoding: TextEncoding): boolean {
  return factsOf(encoding).unicode;
}

/**
 * How a read takes a file's bytes as text: in `encoding` (`:reopen`), or in the
 * one found (`docs/editor.md` "Encodings").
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
  readonly ambiguous?: TextEncoding;
}
