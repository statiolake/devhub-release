/**
 * `bcrypt_pbkdf`, the key derivation OpenSSH encrypts a private key with
 * (`openssh-key-v1` with kdf `bcrypt`, ssh-keygen's default since 6.5), as
 * OpenBSD's `bcrypt_pbkdf.c` defines it, and the Blowfish it is built on.
 *
 * Node's crypto has neither (Electron's BoringSSL carries no Blowfish, and
 * this needs Blowfish's key schedule itself, not its cipher), and no
 * dependency of DevHub's has them, so they are here: a few dozen lines.
 *
 * Blowfish's initial state is the fractional hexadecimal digits of pi, in
 * order: the 18 words of P, then the 4 × 256 words of S. They are computed
 * once, on first use, from Machin's formula in integers (`piWords`), rather
 * than written out as a kilobyte table; the tests hold their first and last
 * words to the published ones.
 */

import { createHash } from "node:crypto";

/** How many 32-bit words Blowfish's initial state holds: P, then S. */
const STATE_WORDS = 18 + 4 * 256;

let initial: Uint32Array | undefined;

/** The first `count` 32-bit words of pi's fractional part, in hexadecimal. */
export function piWords(count: number): Uint32Array {
	const bits = BigInt(count * 32 + 64);
	const one = 1n << bits;
	// atan(1/x) × one, by its series.
	const atanInverse = (x: bigint): bigint => {
		let sum = 0n;
		let power = one / x;
		const square = x * x;
		for (let k = 0n; power !== 0n; k += 1n) {
			const term = power / (2n * k + 1n);
			sum += k % 2n === 0n ? term : -term;
			power /= square;
		}
		return sum;
	};
	// pi = 16 atan(1/5) - 4 atan(1/239).
	const pi = 16n * atanInverse(5n) - 4n * atanInverse(239n);
	// Drop the integer part (3) and the guard bits.
	const fraction = (pi - 3n * one) >> 64n;
	const words = new Uint32Array(count);
	for (let index = 0; index < count; index += 1)
		words[index] = Number(
			(fraction >> BigInt((count - 1 - index) * 32)) & 0xffffffffn,
		);
	return words;
}

/** Blowfish's state: P (18 words) and the four S-boxes. */
class Blowfish {
	readonly p: Uint32Array;
	readonly s: Uint32Array;

	constructor() {
		initial ??= piWords(STATE_WORDS);
		this.p = initial.slice(0, 18);
		this.s = initial.slice(18);
	}

	#f(x: number): number {
		const s = this.s;
		return (
			(((s[x >>> 24]! + s[256 + ((x >>> 16) & 0xff)]!) ^
				s[512 + ((x >>> 8) & 0xff)]!) +
				s[768 + (x & 0xff)]!) >>>
			0
		);
	}

	/** One block, in place in `block` (two words). */
	encipher(block: Uint32Array, at = 0): void {
		const p = this.p;
		let left = block[at]!;
		let right = block[at + 1]!;
		left = (left ^ p[0]!) >>> 0;
		for (let round = 1; round <= 16; round += 2) {
			right = (right ^ this.#f(left) ^ p[round]!) >>> 0;
			left = (left ^ this.#f(right) ^ p[round + 1]!) >>> 0;
		}
		right = (right ^ p[17]!) >>> 0;
		block[at] = right;
		block[at + 1] = left;
	}

	/** `Blowfish_expandstate`: the key schedule with a salt (`data`). */
	expand(data: Uint8Array, key: Uint8Array): void {
		const keyStream = new WordStream(key);
		for (let index = 0; index < 18; index += 1)
			this.p[index] = (this.p[index]! ^ keyStream.next()) >>> 0;
		const dataStream = new WordStream(data);
		const block = new Uint32Array(2);
		const fill = (target: Uint32Array) => {
			for (let index = 0; index < target.length; index += 2) {
				block[0] = (block[0]! ^ dataStream.next()) >>> 0;
				block[1] = (block[1]! ^ dataStream.next()) >>> 0;
				this.encipher(block);
				target[index] = block[0]!;
				target[index + 1] = block[1]!;
			}
		};
		fill(this.p);
		fill(this.s);
	}

	/** `Blowfish_expand0state`: the key schedule without a salt. */
	expand0(key: Uint8Array): void {
		const keyStream = new WordStream(key);
		for (let index = 0; index < 18; index += 1)
			this.p[index] = (this.p[index]! ^ keyStream.next()) >>> 0;
		const block = new Uint32Array(2);
		const fill = (target: Uint32Array) => {
			for (let index = 0; index < target.length; index += 2) {
				this.encipher(block);
				target[index] = block[0]!;
				target[index + 1] = block[1]!;
			}
		};
		fill(this.p);
		fill(this.s);
	}
}

/** `Blowfish_stream2word`: big-endian words of `bytes`, over and over. */
class WordStream {
	readonly #bytes: Uint8Array;
	#at = 0;

	constructor(bytes: Uint8Array) {
		this.#bytes = bytes;
	}

	next(): number {
		let word = 0;
		for (let index = 0; index < 4; index += 1) {
			if (this.#at >= this.#bytes.length) this.#at = 0;
			word = ((word << 8) | (this.#bytes[this.#at] ?? 0)) >>> 0;
			this.#at += 1;
		}
		return word;
	}
}

/** The 32 bytes `bcrypt_hash` encrypts: "OxychromaticBlowfishSwatDynamite". */
const MAGIC = Buffer.from("OxychromaticBlowfishSwatDynamite", "ascii");

/** `bcrypt_hash`: 32 bytes from the hashed passphrase and salt. */
function bcryptHash(sha2pass: Buffer, sha2salt: Buffer): Buffer {
	const state = new Blowfish();
	state.expand(sha2salt, sha2pass);
	for (let round = 0; round < 64; round += 1) {
		state.expand0(sha2salt);
		state.expand0(sha2pass);
	}
	const data = new Uint32Array(8);
	for (let index = 0; index < 8; index += 1)
		data[index] = MAGIC.readUInt32BE(index * 4);
	for (let round = 0; round < 64; round += 1)
		for (let block = 0; block < 8; block += 2) state.encipher(data, block);
	const out = Buffer.alloc(32);
	// Little-endian, as `bcrypt_hash` writes its words out.
	for (let index = 0; index < 8; index += 1)
		out.writeUInt32LE(data[index]!, index * 4);
	return out;
}

function sha512(...parts: Buffer[]): Buffer {
	const hash = createHash("sha512");
	for (const part of parts) hash.update(part);
	return hash.digest();
}

/**
 * `bcrypt_pbkdf(pass, salt, keylen, rounds)`: `keyLength` bytes, the output
 * blocks interleaved across the key as OpenBSD's code does.
 */
export function bcryptPbkdf(
	passphrase: Buffer,
	salt: Buffer,
	keyLength: number,
	rounds: number,
): Buffer {
	if (rounds < 1) throw new Error("bcrypt_pbkdf needs at least one round");
	if (keyLength < 1 || keyLength > 32 * 32)
		throw new Error("bcrypt_pbkdf's key length is out of range");
	const key = Buffer.alloc(keyLength);
	const stride = Math.ceil(keyLength / 32);
	let amount = Math.ceil(keyLength / stride);
	const sha2pass = sha512(passphrase);
	let left = keyLength;
	for (let count = 1; left > 0; count += 1) {
		const countBytes = Buffer.alloc(4);
		countBytes.writeUInt32BE(count, 0);
		let tmp = bcryptHash(sha2pass, sha512(salt, countBytes));
		const out = Buffer.from(tmp);
		for (let round = 1; round < rounds; round += 1) {
			tmp = bcryptHash(sha2pass, sha512(tmp));
			for (let index = 0; index < out.length; index += 1)
				out[index] = out[index]! ^ tmp[index]!;
		}
		amount = Math.min(amount, left);
		let written = 0;
		for (; written < amount; written += 1) {
			const destination = written * stride + (count - 1);
			if (destination >= keyLength) break;
			key[destination] = out[written]!;
		}
		left -= written;
	}
	return key;
}
