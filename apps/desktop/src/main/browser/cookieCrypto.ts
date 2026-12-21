/**
 * Chromium's encryption on macOS and Linux (`components/os_crypt`), read:
 * what `importFromBrowser` decrypts a cookie and a saved password with
 * (`docs/browser.md`, "Importing cookies and passwords from Chrome or
 * Edge"). Both stores use the same `os_crypt` and the same key.
 *
 * - A value is `v10` or `v11`, then AES-128-CBC with an IV of sixteen
 *   spaces and PKCS#7 padding.
 * - The key is PBKDF2-HMAC-SHA1 of a password, salt `saltysalt`, 16 bytes:
 *   1003 iterations on macOS (the password is the Keychain's "… Safe
 *   Storage"), 1 on Linux (`v10`: the fixed `peanuts`; `v11`: the
 *   keyring's). Chromium once encrypted with an empty password when
 *   KWallet answered nothing, so Linux tries that key after the others.
 * - A cookie: from the store's meta version 24 the plaintext starts with
 *   SHA-256(host_key): checked, then taken off. A saved password has no
 *   such hash. A wrong key is told by bad padding, a hash that does not
 *   match, or text that is not UTF-8 — for a password, by the padding and
 *   the UTF-8 alone, so a wrong key that happens to give valid padding and
 *   text (rare: about one in 256 for the padding, less with the text) is
 *   not told; the one key macOS has makes that moot there.
 *
 * Pure: no file, no process, no Electron. A value is only ever in memory,
 * and no failure carries it.
 */

import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";

export const MAC_ITERATIONS = 1003;
export const LINUX_ITERATIONS = 1;

/** The key a Safe Storage password derives. */
export function chromiumKey(
	password: Uint8Array | string,
	iterations: number,
): Buffer {
	return pbkdf2Sync(password, "saltysalt", iterations, 16, "sha1");
}

/** The keys to try for each prefix, in order. */
export interface CookieKeys {
	readonly v10: readonly Buffer[];
	readonly v11: readonly Buffer[];
}

/** Why a value could not be decrypted: never the value or the key. */
export type DecryptFailure =
	/** No key for its prefix (Linux `v11` with no keyring answer, say). */
	| "no-key"
	/** Every key was tried, and none gave a value. */
	| "wrong-key"
	/** Not `v10`/`v11`, or not whole AES blocks. */
	| "unknown-format";

export type Decrypted =
	| { readonly ok: true; readonly value: string }
	| { readonly ok: false; readonly failure: DecryptFailure };

const IV = Buffer.alloc(16, " ");
const HASH_PREFIX_FROM = 24;
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** One stored cookie value, decrypted with the first key that opens it. */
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

/** One saved password (`logins.password_value`), decrypted with the first key that opens it. */
export function decryptPasswordValue(
	encrypted: Uint8Array,
	keys: CookieKeys,
): Decrypted {
	return decryptWith(encrypted, keys, (plain) => plain);
}

/**
 * A value of either store: the first key whose plaintext `unwrap` accepts
 * and that is UTF-8 text.
 */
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
		try {
			return { ok: true, value: utf8.decode(text) };
		} catch {
			// Not text: this key is not the one; the next is tried.
		}
	}
	return { ok: false, failure: "wrong-key" };
}

/** The plaintext, or nothing when the padding says the key is wrong. */
function openWith(key: Buffer, body: Uint8Array): Buffer | undefined {
	try {
		const decipher = createDecipheriv("aes-128-cbc", key, IV);
		return Buffer.concat([decipher.update(body), decipher.final()]);
	} catch {
		return undefined;
	}
}
