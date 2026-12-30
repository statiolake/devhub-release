/** Keys for the tests, each made when the test runs. */

import {
	createCipheriv,
	generateKeyPairSync,
	type KeyObject,
} from "node:crypto";
import { writeFileSync } from "node:fs";
import { bcryptPbkdf } from "./bcryptPbkdf.js";
import {
	armour,
	type HeldKey,
	OPENSSH_LABEL,
	OPENSSH_MAGIC,
	parsePrivateKey,
} from "./sshKeys.js";
import { WireWriter } from "./sshWire.js";

/** A new key's file, as `ssh-keygen` writes it. */
export const newKeyText = (comment: string, passphrase?: string): string =>
	opensshKeyText(
		generateKeyPairSync("ed25519").privateKey,
		comment,
		passphrase,
	);

export const newKey = (comment: string): HeldKey =>
	parsePrivateKey(newKeyText(comment), undefined);

export const hostKey = (): HeldKey => newKey("host");

/** Write a new key at `path`, the person's alone: ssh takes no other. */
export function writeKey(
	path: string,
	comment: string,
	passphrase?: string,
): void {
	writeFileSync(path, newKeyText(comment, passphrase), { mode: 0o600 });
}

/** An `openssh-key-v1` file of `key`, which is an Ed25519 key. */
export function opensshKeyText(
	key: KeyObject,
	comment: string,
	passphrase?: string,
	rounds = 2,
): string {
	const jwk = key.export({ format: "jwk" });
	if (jwk.crv !== "Ed25519")
		throw new Error("opensshKeyText writes Ed25519 keys only");
	const publicKey = Buffer.from(jwk.x!, "base64url");
	const seed = Buffer.from(jwk.d!, "base64url");
	const blob = new WireWriter().string("ssh-ed25519").string(publicKey).bytes();
	const check = 0x01020304;
	const section = new WireWriter()
		.uint32(check)
		.uint32(check)
		.string("ssh-ed25519")
		.string(publicKey)
		.string(Buffer.concat([seed, publicKey]))
		.string(comment);
	let plain = section.bytes();
	const block = passphrase === undefined ? 8 : 16;
	const pad: number[] = [];
	for (let index = 1; (plain.length + pad.length) % block !== 0; index += 1)
		pad.push(index);
	plain = Buffer.concat([plain, Buffer.from(pad)]);
	let cipherName = "none";
	let kdfName = "none";
	let kdfOptions: Buffer = Buffer.alloc(0);
	let sealed = plain;
	if (passphrase !== undefined) {
		cipherName = "aes256-ctr";
		kdfName = "bcrypt";
		const salt = Buffer.from("0123456789abcdef", "latin1");
		kdfOptions = new WireWriter().string(salt).uint32(rounds).bytes();
		const derived = bcryptPbkdf(Buffer.from(passphrase), salt, 48, rounds);
		const cipher = createCipheriv(
			"aes-256-ctr",
			derived.subarray(0, 32),
			derived.subarray(32),
		);
		sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
	}
	const body = Buffer.concat([
		OPENSSH_MAGIC,
		new WireWriter()
			.string(cipherName)
			.string(kdfName)
			.string(kdfOptions)
			.uint32(1)
			.string(blob)
			.string(sealed)
			.bytes(),
	]);
	const lines = body.toString("base64").match(/.{1,70}/gu) ?? [];
	return [
		armour(OPENSSH_LABEL),
		...lines,
		armour(OPENSSH_LABEL, true),
		"",
	].join("\n");
}
