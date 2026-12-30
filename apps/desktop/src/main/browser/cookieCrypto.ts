/**
 * Chromium's encryption on macOS and Linux (`components/os_crypt`), read
 * (`docs/browser.md`, "Importing cookies and passwords from Chrome or Edge"). A
 * value is only ever in memory, and no failure carries it.
 *
 * A wrong key is told by bad padding, a cookie's hash that does not match, or
 * text that is not UTF-8. A password has no such hash, so a wrong key that
 * happens to give valid padding and text (about one in 256 for the padding,
 * fewer with the text) is not told. macOS has one key, so none is tried wrongly
 * there.
 */

import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { utf8Of } from "../../model/utf8.js";

export const MAC_ITERATIONS = 1003;
export const LINUX_ITERATIONS = 1;

export function chromiumKey(
	password: Uint8Array | string,
	iterations: number,
): Buffer {
	return pbkdf2Sync(password, "saltysalt", iterations, 16, "sha1");
}

/** To try for each prefix, in order. */
export interface CookieKeys {
	readonly v10: readonly Buffer[];
	readonly v11: readonly Buffer[];
}

export type DecryptFailure =
	/** No key for its prefix (Linux `v11` with no keyring answer, say). */
	| "no-key"
	| "wrong-key"
	/** Not `v10`/`v11`, or not whole AES blocks. */
	| "unknown-format";

export type Decrypted =
	| { readonly ok: true; readonly value: string }
	| { readonly ok: false; readonly failure: DecryptFailure };

const IV = Buffer.alloc(16, " ");
const HASH_PREFIX_FROM = 24;

export function decryptCookieValue(
	encrypted: Uint8Array,
	hostKey: string,
	metaVersion: number,
	keys: CookieKeys,
): Decrypted {
	const hostHash =
		metaVersion >= HASH_PREFIX_FROM
			? createHash("sha256").update(hostKey, "utf8").digest()
			: undefined;
	return decryptWith(encrypted, keys, (plain) => {
		if (hostHash === undefined) return plain;
		if (plain.length < 32 || !plain.subarray(0, 32).equals(hostHash)) {
			return undefined;
		}
		return plain.subarray(32);
	});
}

export function decryptPasswordValue(
	encrypted: Uint8Array,
	keys: CookieKeys,
): Decrypted {
	return decryptWith(encrypted, keys, (plain) => plain);
}

/** With the first key whose plaintext `unwrap` accepts and that is UTF-8 text. */
function decryptWith(
	encrypted: Uint8Array,
	keys: CookieKeys,
	unwrap: (plain: Buffer) => Buffer | undefined,
): Decrypted {
	const prefix = Buffer.from(encrypted.subarray(0, 3)).toString("latin1");
	const candidates =
		prefix === "v10" ? keys.v10 : prefix === "v11" ? keys.v11 : undefined;
	const body = encrypted.subarray(3);
	if (candidates === undefined || body.length === 0 || body.length % 16 !== 0) {
		return { ok: false, failure: "unknown-format" };
	}
	if (candidates.length === 0) return { ok: false, failure: "no-key" };
	for (const key of candidates) {
		const plain = openWith(key, body);
		if (plain === undefined) continue;
		const text = unwrap(plain);
		if (text === undefined) continue;
		const value = utf8Of(text);
		if (value !== undefined) return { ok: true, value };
	}
	return { ok: false, failure: "wrong-key" };
}

/** Nothing when the padding says the key is wrong. */
function openWith(key: Buffer, body: Uint8Array): Buffer | undefined {
	try {
		const decipher = createDecipheriv("aes-128-cbc", key, IV);
		return Buffer.concat([decipher.update(body), decipher.final()]);
	} catch {
		return undefined;
	}
}
