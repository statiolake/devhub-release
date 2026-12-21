/**
 * Chromium's cookie encryption, read: values made here the way Chromium
 * makes them (`os_crypt`), opened with the key that made them and refused
 * with any other.
 */

import { createCipheriv, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	chromiumKey,
	decryptCookieValue,
	decryptPasswordValue,
	LINUX_ITERATIONS,
	MAC_ITERATIONS,
} from "./cookieCrypto.js";

function encrypt(
	prefix: "v10" | "v11",
	key: Buffer,
	value: string,
	hostKey?: string,
): Buffer {
	const plain = Buffer.concat([
		hostKey === undefined
			? Buffer.alloc(0)
			: createHash("sha256").update(hostKey).digest(),
		Buffer.from(value, "utf8"),
	]);
	const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
	return Buffer.concat([
		Buffer.from(prefix, "latin1"),
		cipher.update(plain),
		cipher.final(),
	]);
}

const peanuts = chromiumKey("peanuts", LINUX_ITERATIONS);
const keyring = chromiumKey("keyring-password", LINUX_ITERATIONS);
const empty = chromiumKey("", LINUX_ITERATIONS);

describe("the key", () => {
	it("is PBKDF2-SHA1 over saltysalt, 16 bytes, with the platform's iterations", () => {
		// Known values (yt-dlp's tests: `peanuts`, 1 iteration).
		expect(peanuts.toString("hex")).toBe("fd621fe5a2b402539dfa147ca9272778");
		expect(chromiumKey("abc", MAC_ITERATIONS)).toHaveLength(16);
		expect(chromiumKey("abc", MAC_ITERATIONS)).not.toEqual(
			chromiumKey("abc", LINUX_ITERATIONS),
		);
	});
});

describe("a value", () => {
	it("opens v10 and v11 with their own keys", () => {
		const keys = { v10: [peanuts, empty], v11: [keyring, empty] };
		expect(
			decryptCookieValue(encrypt("v10", peanuts, "abc"), "x.com", 23, keys),
		).toEqual({ ok: true, value: "abc" });
		expect(
			decryptCookieValue(encrypt("v11", keyring, "日本"), "x.com", 23, keys),
		).toEqual({ ok: true, value: "日本" });
		// Chromium once encrypted with an empty password; that key is tried last.
		expect(
			decryptCookieValue(encrypt("v11", empty, "e"), "x.com", 23, keys),
		).toEqual({ ok: true, value: "e" });
	});

	it("checks and takes off the host's hash from meta version 24", () => {
		const keys = { v10: [peanuts], v11: [] };
		const value = encrypt("v10", peanuts, "session", ".example.com");
		expect(decryptCookieValue(value, ".example.com", 24, keys)).toEqual({
			ok: true,
			value: "session",
		});
		// The hash of another host: the value is not this cookie's.
		expect(decryptCookieValue(value, ".other.com", 24, keys)).toEqual({
			ok: false,
			failure: "wrong-key",
		});
	});

	it("says why it could not be opened, never what it holds", () => {
		const value = encrypt("v11", keyring, "secret");
		expect(
			decryptCookieValue(value, "x.com", 23, { v10: [peanuts], v11: [] }),
		).toEqual({ ok: false, failure: "no-key" });
		expect(
			decryptCookieValue(value, "x.com", 23, {
				v10: [peanuts],
				v11: [chromiumKey("wrong", LINUX_ITERATIONS)],
			}),
		).toEqual({ ok: false, failure: "wrong-key" });
		expect(
			decryptCookieValue(Buffer.from("v20abcdefghijklmnop"), "x.com", 23, {
				v10: [peanuts],
				v11: [keyring],
			}),
		).toEqual({ ok: false, failure: "unknown-format" });
		expect(
			decryptCookieValue(Buffer.from("v10abc"), "x.com", 23, {
				v10: [peanuts],
				v11: [],
			}),
		).toEqual({ ok: false, failure: "unknown-format" });
	});
});

describe("a saved password", () => {
	const mac = chromiumKey("safe-storage-password", MAC_ITERATIONS);

	it("opens with either prefix's key, with no host hash before it", () => {
		expect(
			decryptPasswordValue(encrypt("v10", mac, "pa55-word"), {
				v10: [mac],
				v11: [],
			}),
		).toEqual({ ok: true, value: "pa55-word" });
		expect(
			decryptPasswordValue(encrypt("v11", keyring, "パスワード"), {
				v10: [peanuts],
				v11: [empty, keyring],
			}),
		).toEqual({ ok: true, value: "パスワード" });
		expect(
			decryptPasswordValue(encrypt("v10", peanuts, "p"), {
				v10: [peanuts, empty],
				v11: [],
			}),
		).toEqual({ ok: true, value: "p" });
	});

	it("says a wrong key, a missing key and an unknown format, never the value", () => {
		const wrong = decryptPasswordValue(encrypt("v10", mac, "pa55-word"), {
			v10: [peanuts],
			v11: [],
		});
		expect(wrong.ok).toBe(false);
		expect(JSON.stringify(wrong)).not.toContain("pa55");
		expect(
			decryptPasswordValue(encrypt("v11", keyring, "x"), {
				v10: [peanuts],
				v11: [],
			}),
		).toEqual({ ok: false, failure: "no-key" });
		expect(
			decryptPasswordValue(Buffer.from("v20abcdefghijklmnop"), {
				v10: [peanuts],
				v11: [keyring],
			}),
		).toEqual({ ok: false, failure: "unknown-format" });
	});
});
