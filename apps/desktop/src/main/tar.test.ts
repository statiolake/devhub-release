import { describe, expect, it } from "vitest";
import {
	BLOCK,
	safePath,
	TAR_END,
	tarEnd,
	tarFile,
	tarRecords,
} from "./tar.js";

function entry(name: string, body: string, type = "0"): Uint8Array {
	const bytes = new TextEncoder().encode(body);
	const out = new Uint8Array(BLOCK + Math.ceil(bytes.length / BLOCK) * BLOCK);
	const put = (text: string, at: number) => {
		out.set(new TextEncoder().encode(text), at);
	};
	put(name, 0);
	put("0000644", 100);
	put(bytes.length.toString(8).padStart(11, "0"), 124);
	put(type, 156);
	put("ustar", 257);
	out.set(bytes, BLOCK);
	return out;
}

const tar = (...parts: readonly Uint8Array[]): Uint8Array =>
	new Uint8Array(Buffer.concat(parts));

/** Its own length, in bytes, comes first. */
function pax(key: string, value: string): string {
	const rest = Buffer.byteLength(` ${key}=${value}\n`);
	let length = rest + String(rest).length;
	if (rest + String(length).length !== length) length += 1;
	return `${String(length)} ${key}=${value}\n`;
}

describe("the entries of a tar", () => {
	it("counts a pax record in bytes: a name past ASCII, and the record after it", () => {
		const records = pax("comment", "日本語") + pax("path", "資料/読む.txt");
		expect(
			[...tarRecords(tar(entry("h", records, "x"), entry("short", "x")))].map(
				(one) => one.name,
			),
		).toEqual(["資料/読む.txt"]);
		expect(() => [
			...tarRecords(entry("h", records, "x"), "no pax here"),
		]).toThrow("no pax here");
	});

	it("a pax header names the entry after it alone, a global one none", () => {
		const names = tarRecords(
			tar(
				entry("g", pax("path", "everywhere"), "g"),
				entry("a", "1"),
				entry("h", pax("path", "long"), "x"),
				entry("short", "2"),
				entry("b", "3"),
			),
		);
		expect([...names].map((one) => one.name)).toEqual(["a", "long", "b"]);
	});

	it("takes no path with a NUL or a backslash, nor one that leads out", () => {
		expect(safePath("./a/../b/")).toBe("b");
		for (const name of ["a\0b", "a\\b", "..\\b", "/a", "../a", "a/../../b"])
			expect(() => safePath(name), JSON.stringify(name)).toThrow();
	});

	it("refuses an archive that is cut off", () => {
		const whole = entry("a", "x".repeat(BLOCK * 2));
		expect(() => [...tarRecords(whole.subarray(0, BLOCK * 2))]).toThrow(
			/cut off/u,
		);
	});

	it("appends a file where an archive's entries end", () => {
		const whole = tar(entry("a", "one"), TAR_END);
		const longer = tar(
			whole.subarray(0, tarEnd(whole)),
			...tarFile("b", new TextEncoder().encode("two"), true),
			TAR_END,
		);
		expect(
			[...tarRecords(longer)].map(({ name, executable, body }) => [
				name,
				executable,
				new TextDecoder().decode(body),
			]),
		).toEqual([
			["a", false, "one"],
			["b", true, "two"],
		]);
		expect(() => tarFile("x".repeat(101), new Uint8Array(), false)).toThrow(
			/too long/u,
		);
	});
});
