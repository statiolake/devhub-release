/**
 * A file's bytes as the Editor's text, and back (`docs/editor.md`
 * "Encodings"): the one decoder and encoder, here in main, for every file
 * the Editor reads or writes — this Mac's, a host's, a container's — since
 * the bytes come here whichever machine they are on. The codecs are
 * iconv-lite's (`cp932` for Shift_JIS, `eucjp`, and the Unicode ones).
 *
 * **Which encoding** (`decodeFile`, when the read does not name one):
 *
 * 1. a byte order mark: UTF-8 (EF BB BF), UTF-16 LE (FF FE), UTF-16 BE
 *    (FE FF);
 * 2. else valid UTF-8 (a file of ASCII alone is this);
 * 3. else a file with a NUL is binary, and refused;
 * 4. else Shift_JIS and EUC-JP are each tried, strictly: one that decodes
 *    without an invalid sequence is a candidate. One candidate is the
 *    file's; both, `editor.fallback_encoding`'s, and the read says the other
 *    (`ambiguous`) so the page says what it chose; none, refused.
 *
 * A read that names an encoding (`:reopen`) decodes in it alone, strictly:
 * a file that is not valid in it is refused, never opened with
 * replacement characters.
 *
 * **Writing** (`encodeText`): in the buffer's encoding, its BOM put back
 * for a Unicode one. iconv-lite writes `?` for a character the encoding
 * does not have; this never lets that through: the text is decoded back,
 * and one that is not what was written is refused, naming the first
 * character that cannot be written, with its line and column.
 */

import { Buffer } from "node:buffer";
import iconv from "iconv-lite";
import {
	encodingLabel,
	FALLBACK_ENCODINGS,
	takesBom,
	type FallbackEncoding,
	type TextEncoding,
} from "../../model/textEncoding.js";

const CODECS: Readonly<Record<TextEncoding, string>> = {
	"utf-8": "utf8",
	"utf-16le": "utf16le",
	"utf-16be": "utf16be",
	shift_jis: "cp932",
	"euc-jp": "eucjp",
};

const BOMS: readonly {
	readonly encoding: TextEncoding;
	readonly bytes: readonly number[];
}[] = [
	{ encoding: "utf-8", bytes: [0xef, 0xbb, 0xbf] },
	{ encoding: "utf-16le", bytes: [0xff, 0xfe] },
	{ encoding: "utf-16be", bytes: [0xfe, 0xff] },
];

const REPLACEMENT = "\uFFFD";
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** How a read takes the bytes: in `encoding`, or found, with `fallback` for a tie. */
export interface Decoding {
	readonly encoding?: TextEncoding;
	readonly fallback: FallbackEncoding;
}

export type Decoded =
	| {
			readonly kind: "text";
			/** Without the BOM. */
			readonly text: string;
			readonly encoding: TextEncoding;
			readonly bom: boolean;
			/** The other encoding the file could be read in, when it was a tie. */
			readonly ambiguous?: TextEncoding;
	  }
	| { readonly kind: "refused"; readonly reason: string };

function bomOf(bytes: Uint8Array): TextEncoding | undefined {
	return BOMS.find(
		(one) =>
			bytes.length >= one.bytes.length &&
			one.bytes.every((byte, i) => bytes[i] === byte),
	)?.encoding;
}

function bomBytes(encoding: TextEncoding): readonly number[] {
	return BOMS.find((one) => one.encoding === encoding)?.bytes ?? [];
}

/** `bytes` in `encoding`, or `undefined` when they are not valid in it. */
function strictly(
	bytes: Uint8Array,
	encoding: TextEncoding,
): string | undefined {
	if (encoding === "utf-8") {
		try {
			return STRICT_UTF8.decode(bytes);
		} catch {
			return undefined;
		}
	}
	if ((encoding === "utf-16le" || encoding === "utf-16be") && bytes.length % 2)
		return undefined;
	const text = iconv.decode(Buffer.from(bytes), CODECS[encoding], {
		stripBOM: false,
	});
	// iconv-lite says an invalid sequence as U+FFFD. The legacy encodings
	// have no such character; a Unicode file may hold it, and is valid only
	// when it comes back as the same bytes.
	if (
		text.includes(REPLACEMENT) &&
		(!takesBom(encoding) ||
			!Buffer.from(iconv.encode(text, CODECS[encoding])).equals(bytes))
	)
		return undefined;
	return text;
}

/** `bytes` as text (the order above). */
export function decodeFile(bytes: Uint8Array, how: Decoding): Decoded {
	const marked = bomOf(bytes);
	if (how.encoding !== undefined) {
		const bom = marked === how.encoding;
		const body = bom ? bytes.subarray(bomBytes(how.encoding).length) : bytes;
		const text = strictly(body, how.encoding);
		if (text === undefined || (!takesBom(how.encoding) && text.includes("\0")))
			return {
				kind: "refused",
				reason: `${encodingLabel(how.encoding)} として読めないため開きません`,
			};
		return { kind: "text", text, encoding: how.encoding, bom };
	}
	if (marked !== undefined) {
		const text = strictly(bytes.subarray(bomBytes(marked).length), marked);
		if (text === undefined)
			return {
				kind: "refused",
				reason: `${encodingLabel(marked)} の BOM で始まるが ${encodingLabel(marked)} として読めないため開きません`,
			};
		return { kind: "text", text, encoding: marked, bom: true };
	}
	const utf8 = strictly(bytes, "utf-8");
	if (utf8 !== undefined) {
		if (utf8.includes("\0"))
			return { kind: "refused", reason: "バイナリのため開きません" };
		return { kind: "text", text: utf8, encoding: "utf-8", bom: false };
	}
	if (bytes.includes(0))
		return { kind: "refused", reason: "バイナリのため開きません" };
	const read = FALLBACK_ENCODINGS.map((encoding) => ({
		encoding,
		text: strictly(bytes, encoding),
	})).filter(
		(one): one is { encoding: FallbackEncoding; text: string } =>
			one.text !== undefined,
	);
	if (read.length === 0)
		return {
			kind: "refused",
			reason: `UTF-8 でも ${FALLBACK_ENCODINGS.map(encodingLabel).join(" でも ")} でもないため開きません`,
		};
	const chosen = read.find((one) => one.encoding === how.fallback) ?? read[0]!;
	const other = read.find((one) => one.encoding !== chosen.encoding);
	return {
		kind: "text",
		text: chosen.text,
		encoding: chosen.encoding,
		bom: false,
		...(other === undefined ? {} : { ambiguous: other.encoding }),
	};
}

export type Encoded =
	| { readonly kind: "bytes"; readonly bytes: Buffer }
	| { readonly kind: "refused"; readonly reason: string };

/** `text` as the file's bytes in `encoding` (with its BOM when `bom` and it takes one). */
export function encodeText(
	text: string,
	encoding: TextEncoding,
	bom: boolean,
): Encoded {
	const codec = CODECS[encoding];
	const body = Buffer.from(iconv.encode(text, codec));
	if (iconv.decode(body, codec, { stripBOM: false }) !== text) {
		const at = unwritable(text, codec);
		return {
			kind: "refused",
			reason:
				at === undefined
					? `${encodingLabel(encoding)} で書けない文字があるため書き込みません`
					: `${encodingLabel(encoding)} で書けない文字「${at.char}」(U+${at.char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}、${String(at.line)} 行 ${String(at.column)} 列) があるため書き込みません`,
		};
	}
	const mark = bom && takesBom(encoding) ? bomBytes(encoding) : [];
	return {
		kind: "bytes",
		bytes: mark.length === 0 ? body : Buffer.concat([Buffer.from(mark), body]),
	};
}

/** The first character of `text` that `codec` does not write as itself. */
function unwritable(
	text: string,
	codec: string,
): { char: string; line: number; column: number } | undefined {
	const writes = new Map<string, boolean>();
	let line = 1;
	let column = 1;
	for (const char of text) {
		let ok = writes.get(char);
		if (ok === undefined) {
			ok =
				iconv.decode(Buffer.from(iconv.encode(char, codec)), codec, {
					stripBOM: false,
				}) === char;
			writes.set(char, ok);
		}
		if (!ok) return { char, line, column };
		if (char === "\n") {
			line += 1;
			column = 1;
		} else column += 1;
	}
	return undefined;
}
