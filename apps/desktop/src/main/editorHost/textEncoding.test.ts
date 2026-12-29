/**
 * A file's bytes as the Editor's text and back (`textEncoding.ts`): which
 * encoding a file is found in, Shift_JIS as Windows writes it byte for
 * byte, and a write refused for a character the encoding does not have.
 */

import type { Decoding } from "../../model/textEncoding.js";
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import iconv from "iconv-lite";
import { decodeFile, encodeText } from "./textEncoding.js";

const DETECT: Decoding = { fallback: "shift_jis" };
/** Windows' own: the NEC and IBM extensions, the wave dash and minus as Windows writes them. */
const WINDOWS = "髙﨑①㈱～－ｱ日本語のテキストです\r\n";

describe("decodeFile: which encoding", () => {
	it("is the byte order mark's", () => {
		expect(decodeFile(Buffer.from("\uFEFFあ", "utf8"), DETECT)).toEqual({
			kind: "text",
			text: "あ",
			encoding: "utf-8",
			bom: true,
		});
		const le = Buffer.concat([
			Buffer.from([0xff, 0xfe]),
			Buffer.from("a\0b", "utf16le"),
		]);
		// UTF-16 is full of NULs: the mark comes before the binary check.
		expect(decodeFile(le, DETECT)).toEqual({
			kind: "text",
			text: "a\0b",
			encoding: "utf-16le",
			bom: true,
		});
		const be = Buffer.from([0xfe, 0xff, 0x30, 0x42]);
		expect(decodeFile(be, DETECT)).toMatchObject({
			text: "あ",
			encoding: "utf-16be",
		});
	});

	it("is UTF-8 for valid UTF-8 (ASCII alone included), keeping a U+FFFD the file holds", () => {
		expect(decodeFile(Buffer.from("plain\n"), DETECT)).toMatchObject({
			encoding: "utf-8",
			bom: false,
		});
		expect(decodeFile(Buffer.from("a\uFFFDb", "utf8"), DETECT)).toMatchObject({
			text: "a\uFFFDb",
			encoding: "utf-8",
		});
	});

	it("is Shift_JIS (CP932) for a Windows file, its text exact", () => {
		const bytes = iconv.encode(WINDOWS, "cp932");
		expect(decodeFile(bytes, DETECT)).toEqual({
			kind: "text",
			text: WINDOWS,
			encoding: "shift_jis",
			bom: false,
		});
	});

	it("is EUC-JP for one that Shift_JIS does not read", () => {
		const text = "日本語のテキストです";
		const bytes = iconv.encode(text, "eucjp");
		expect(decodeFile(bytes, DETECT)).toEqual({
			kind: "text",
			text,
			encoding: "euc-jp",
			bom: false,
		});
	});

	it("is the fallback's when both read it, and says the other", () => {
		// Half-width katakana in Shift_JIS (A1–DF) are EUC-JP's pairs too.
		const bytes = Buffer.from([0xb1, 0xb2, 0xb3, 0xb4]);
		expect(decodeFile(bytes, DETECT)).toMatchObject({
			encoding: "shift_jis",
			ambiguous: "euc-jp",
		});
		expect(decodeFile(bytes, { fallback: "euc-jp" })).toMatchObject({
			encoding: "euc-jp",
			ambiguous: "shift_jis",
		});
	});

	it("refuses binary and what no encoding reads, never with replacement characters", () => {
		expect(decodeFile(Buffer.from([0x61, 0x00, 0x62]), DETECT)).toEqual({
			kind: "refused",
			reason: "バイナリのため開きません",
		});
		expect(decodeFile(Buffer.from([0x63, 0x61, 0x66, 0xe9]), DETECT)).toEqual({
			kind: "refused",
			reason: "UTF-8 でも Shift_JIS でも EUC-JP でもないため開きません",
		});
	});

	it("reads in the encoding named alone, and refuses bytes not valid in it", () => {
		const bytes = Buffer.from([0xb1, 0xb2]);
		expect(decodeFile(bytes, { ...DETECT, encoding: "euc-jp" })).toMatchObject({
			encoding: "euc-jp",
		});
		expect(
			decodeFile(iconv.encode("日本語", "cp932"), {
				...DETECT,
				encoding: "utf-8",
			}),
		).toEqual({
			kind: "refused",
			reason: "UTF-8 として読めないため開きません",
		});
	});
});

describe("encodeText", () => {
	it("writes Shift_JIS back byte for byte", () => {
		const bytes = iconv.encode(WINDOWS, "cp932");
		const read = decodeFile(bytes, DETECT);
		if (read.kind !== "text") throw new Error("not read");
		expect(encodeText(read.text, read.encoding, read.bom)).toEqual({
			kind: "bytes",
			bytes,
		});
	});

	it("puts a Unicode file's BOM back, and gives a legacy one none", () => {
		const written = encodeText("あ", "utf-16be", true);
		expect(written).toEqual({
			kind: "bytes",
			bytes: Buffer.from([0xfe, 0xff, 0x30, 0x42]),
		});
		expect(encodeText("a", "shift_jis", true)).toEqual({
			kind: "bytes",
			bytes: Buffer.from("a"),
		});
	});

	it("refuses a character the encoding does not have, naming it and where it is", () => {
		expect(encodeText("一\n二😀", "shift_jis", false)).toEqual({
			kind: "refused",
			reason:
				"Shift_JIS で書けない文字「😀」（U+1F600、2 行目、2 列目）があるため書き込みません",
		});
		// iconv-lite would write `?` for `¬` (CP932 has only the full-width ￢).
		expect(encodeText("¬", "shift_jis", false).kind).toBe("refused");
		expect(encodeText("😀", "utf-8", false).kind).toBe("bytes");
	});
});
