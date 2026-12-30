/**
 * SSH private keys: read, decrypted in memory and used only to sign, never
 * written anywhere and never handed out (`docs/secrets.md`, "SSH").
 *
 * OpenSSH's own form is read here, since Node reads no such file; PEM is Node's
 * crypto's to read.
 */

import { SETTINGS_FILE_NAME } from "../../../model/workspaceSettings.js";
import {
	createDecipheriv,
	createHash,
	createPrivateKey,
	createPublicKey,
	sign as cryptoSign,
	verify as cryptoVerify,
	type JsonWebKey,
	type KeyObject,
} from "node:crypto";

import { failureText } from "../../../model/failure.js";
import { bcryptPbkdf } from "./bcryptPbkdf.js";
import { WireReader, WireWriter } from "./sshWire.js";
import { Refusal } from "../../../model/refusal.js";

const CHECK_PASSPHRASE = `${SETTINGS_FILE_NAME} の [[ssh.keys]] の passphrase が指す値を確かめてください。`;

export type SshKeyType = "ssh-ed25519" | "ssh-rsa" | EcdsaType;

/** The agent protocol's sign request flags for RSA (`SSH_AGENT_RSA_SHA2_*`). */
export const RSA_SHA2_256 = 2;
export const RSA_SHA2_512 = 4;

const RSA_HASHES = {
	"rsa-sha2-512": "sha512",
	"rsa-sha2-256": "sha256",
	"ssh-rsa": "sha1",
} as const;
type RsaAlgorithm = keyof typeof RSA_HASHES;

const isRsaAlgorithm = (name: string): name is RsaAlgorithm =>
	Object.hasOwn(RSA_HASHES, name);

export interface HeldKey {
	readonly type: SshKeyType;
	readonly blob: Buffer;
	/** `""` for PEM. */
	readonly comment: string;
	/** An SSH signature blob: the algorithm's name and the signature. */
	sign(data: Buffer, flags: number): Buffer;
}

export class SshKeyRefused extends Refusal {
	readonly needsPassphrase: boolean;

	constructor(message: string, needsPassphrase = false) {
		super(message);
		this.name = "SshKeyRefused";
		this.needsPassphrase = needsPassphrase;
	}
}

const wrongPassphrase = (why: string): string =>
	`鍵のパスフレーズが違います (${why})。${CHECK_PASSPHRASE}`;

const notOpenssh = (why: string): string =>
	`OpenSSH の秘密鍵として読めません (${why})。`;

const passphraseNeeded = (): SshKeyRefused =>
	new SshKeyRefused(
		'この鍵はパスフレーズで暗号化されています。[[ssh.keys]] のこの鍵に passphrase = "<参照>" を書いて、パスフレーズを保存した参照を指してください。',
		true,
	);

/** Put together here, so that no source file holds a key's header as text. */
export function armour(label: string, end = false): string {
	const dashes = "-".repeat(5);
	return `${dashes}${end ? "END" : "BEGIN"} ${label}${dashes}`;
}

export const OPENSSH_LABEL = `OPENSSH ${"PRIVATE"} KEY`;
export const OPENSSH_MAGIC = Buffer.from("openssh-key-v1\0", "latin1");

const CURVES = {
	"ecdsa-sha2-nistp256": {
		identifier: "nistp256",
		jwk: "P-256",
		hash: "sha256",
		size: 32,
	},
	"ecdsa-sha2-nistp384": {
		identifier: "nistp384",
		jwk: "P-384",
		hash: "sha384",
		size: 48,
	},
	"ecdsa-sha2-nistp521": {
		identifier: "nistp521",
		jwk: "P-521",
		hash: "sha512",
		size: 66,
	},
} as const;

type EcdsaType = keyof typeof CURVES;

function isEcdsa(type: string): type is EcdsaType {
	return type in CURVES;
}

function base64url(bytes: Buffer): string {
	return bytes.toString("base64url");
}

function fromBase64url(text: string | undefined): Buffer {
	return Buffer.from(text ?? "", "base64url");
}

function padded(bytes: Buffer, size: number): Buffer {
	if (bytes.length >= size) return bytes.subarray(bytes.length - size);
	return Buffer.concat([Buffer.alloc(size - bytes.length), bytes]);
}

/** As `ssh-keygen -l` and `ssh-add -l` print it. */
export function fingerprint(blob: Buffer): string {
	return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/u, "")}`;
}

export function blobType(blob: Buffer): string {
	try {
		return new WireReader(blob).text();
	} catch {
		return "";
	}
}

export function parsePrivateKey(
	text: string,
	passphrase: string | undefined,
): HeldKey {
	const trimmed = text.trim();
	if (trimmed.startsWith(armour(OPENSSH_LABEL)))
		return parseOpenssh(trimmed, passphrase);
	if (/^-{5}BEGIN [A-Z0-9 ]+-{5}/u.test(trimmed))
		return parsePem(trimmed, passphrase);
	throw new SshKeyRefused(
		"秘密鍵の形ではありません: OpenSSH の鍵 (ssh-keygen が書く形) か PEM (RSA、EC、PKCS#8) の秘密鍵のファイルの中身を、そのまま保存してください (公開鍵 .pub ではなく)。",
	);
}

const OPENSSH_CIPHERS: Readonly<
	Record<
		string,
		{
			readonly node: string;
			readonly key: number;
			readonly iv: number;
			readonly block: number;
			readonly tag: number;
		}
	>
> = {
	"aes128-ctr": { node: "aes-128-ctr", key: 16, iv: 16, block: 16, tag: 0 },
	"aes192-ctr": { node: "aes-192-ctr", key: 24, iv: 16, block: 16, tag: 0 },
	"aes256-ctr": { node: "aes-256-ctr", key: 32, iv: 16, block: 16, tag: 0 },
	"aes128-cbc": { node: "aes-128-cbc", key: 16, iv: 16, block: 16, tag: 0 },
	"aes192-cbc": { node: "aes-192-cbc", key: 24, iv: 16, block: 16, tag: 0 },
	"aes256-cbc": { node: "aes-256-cbc", key: 32, iv: 16, block: 16, tag: 0 },
	"aes256-gcm@openssh.com": {
		node: "aes-256-gcm",
		key: 32,
		iv: 12,
		block: 16,
		tag: 16,
	},
};

function parseOpenssh(text: string, passphrase: string | undefined): HeldKey {
	const end = text.indexOf(armour(OPENSSH_LABEL, true));
	if (end < 0)
		throw new SshKeyRefused(
			"OpenSSH の秘密鍵の終わりの行がありません。ファイルの中身を最後の行まで保存してください。",
		);
	const body = Buffer.from(
		text.slice(armour(OPENSSH_LABEL).length, end).replace(/\s+/gu, ""),
		"base64",
	);
	if (!body.subarray(0, OPENSSH_MAGIC.length).equals(OPENSSH_MAGIC))
		throw new SshKeyRefused(notOpenssh("openssh-key-v1 ではありません"));
	try {
		const reader = new WireReader(body.subarray(OPENSSH_MAGIC.length));
		const cipherName = reader.text();
		const kdfName = reader.text();
		const kdfOptions = reader.string();
		const count = reader.uint32();
		if (count !== 1)
			throw new SshKeyRefused(
				`この OpenSSH の秘密鍵のファイルには鍵が ${String(count)} 個あります。1 つの鍵だけのファイルにしてください。`,
			);
		reader.string(); // the public key, again inside
		const sealed = reader.string();
		let section: Buffer;
		if (cipherName === "none") {
			section = sealed;
		} else {
			const cipher = OPENSSH_CIPHERS[cipherName];
			if (cipher === undefined)
				throw new SshKeyRefused(
					`この鍵は ${cipherName} で暗号化されていて、DevHub はその暗号を読めません (読めるのは ${Object.keys(OPENSSH_CIPHERS).join("、")})。ssh-keygen -p -Z aes256-ctr -f <鍵> で暗号を変えてから保存し直してください。`,
				);
			if (kdfName !== "bcrypt")
				throw new SshKeyRefused(
					`この鍵の鍵導出 ${kdfName} を DevHub は読めません (読めるのは bcrypt、ssh-keygen の既定)。`,
				);
			if (passphrase === undefined) throw passphraseNeeded();
			const options = new WireReader(kdfOptions);
			const salt = options.string();
			const rounds = options.uint32();
			const derived = bcryptPbkdf(
				Buffer.from(passphrase, "utf8"),
				salt,
				cipher.key + cipher.iv,
				rounds,
			);
			const decipher = createDecipheriv(
				cipher.node,
				derived.subarray(0, cipher.key),
				derived.subarray(cipher.key),
			);
			decipher.setAutoPadding(false);
			if (cipher.tag > 0) {
				const tag = reader.raw(cipher.tag);
				(decipher as unknown as { setAuthTag(tag: Buffer): void }).setAuthTag(
					tag,
				);
			}
			try {
				section = Buffer.concat([decipher.update(sealed), decipher.final()]);
			} catch {
				throw new SshKeyRefused(wrongPassphrase("復号できませんでした"));
			}
		}
		const inner = new WireReader(section);
		// The same number twice, when the passphrase was the right one.
		const check = inner.uint32();
		if (inner.uint32() !== check)
			throw new SshKeyRefused(
				wrongPassphrase("復号した中身の照合が合いません"),
			);
		return opensshKey(inner);
	} catch (failure: unknown) {
		if (failure instanceof SshKeyRefused) throw failure;
		throw new SshKeyRefused(
			`${notOpenssh("中身が途中で切れているか、壊れています")}ファイルの中身をそのまま保存し直してください。`,
		);
	}
}

function opensshKey(inner: WireReader): HeldKey {
	const type = inner.text();
	if (type === "ssh-ed25519") {
		const publicKey = inner.string();
		const secret = inner.string();
		const comment = inner.text();
		return heldKey(
			"ssh-ed25519",
			createPrivateKey({
				key: {
					kty: "OKP",
					crv: "Ed25519",
					x: base64url(publicKey),
					d: base64url(secret.subarray(0, 32)),
				},
				format: "jwk",
			}),
			comment,
		);
	}
	if (type === "ssh-rsa") {
		const n = inner.mpint();
		const e = inner.mpint();
		const d = inner.mpint();
		const iqmp = inner.mpint();
		const p = inner.mpint();
		const q = inner.mpint();
		const comment = inner.text();
		const big = (bytes: Buffer) => BigInt(`0x${bytes.toString("hex") || "0"}`);
		const bytes = (value: bigint) => {
			const hex = value.toString(16);
			return Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, "hex");
		};
		const dBig = big(d);
		/** `d` for one prime alone, as the key's fast form has it. */
		const exponent = (prime: Buffer) =>
			base64url(bytes(dBig % (big(prime) - 1n)));
		return heldKey(
			"ssh-rsa",
			createPrivateKey({
				key: {
					kty: "RSA",
					n: base64url(n),
					e: base64url(e),
					d: base64url(d),
					p: base64url(p),
					q: base64url(q),
					dp: exponent(p),
					dq: exponent(q),
					qi: base64url(iqmp),
				},
				format: "jwk",
			}),
			comment,
		);
	}
	if (isEcdsa(type)) {
		const curve = CURVES[type];
		const name = inner.text();
		if (name !== curve.identifier)
			throw new SshKeyRefused(`鍵の曲線 ${name} が種類 ${type} と合いません。`);
		const point = inner.string();
		const scalar = inner.mpint();
		const comment = inner.text();
		return heldKey(type, ecPrivate(curve, point, scalar), comment);
	}
	throw new SshKeyRefused(unsupportedType(type));
}

function unsupportedType(type: string): string {
	if (type.startsWith("sk-"))
		return `この鍵 (${type}) はハードウェアのセキュリティキーのもので、DevHub の SSH エージェントは使えません。セキュリティキーはあなた自身の ssh-agent に入れてください (DevHub のエージェントは、持たない鍵の頼みをそこへ渡します)。`;
	if (type.includes("-cert-"))
		return `証明書 (${type}) は DevHub の SSH エージェントでは使えません。秘密鍵だけを保存してください。`;
	if (type === "ssh-dss")
		return "DSA の鍵は OpenSSH がもう使わないため、DevHub も使いません。Ed25519 の鍵を作り直してください (ssh-keygen -t ed25519)。";
	return `鍵の種類 ${type} を DevHub は使えません (使えるのは Ed25519、ECDSA、RSA)。`;
}

/** Undefined: `point` is not an uncompressed point of the curve. */
function ecPublic(curve: (typeof CURVES)[EcdsaType], point: Buffer) {
	if (point[0] !== 4 || point.length !== 1 + 2 * curve.size) return undefined;
	return {
		kty: "EC",
		crv: curve.jwk,
		x: base64url(point.subarray(1, 1 + curve.size)),
		y: base64url(point.subarray(1 + curve.size)),
	};
}

function ecPrivate(
	curve: (typeof CURVES)[EcdsaType],
	point: Buffer,
	scalar: Buffer,
): KeyObject {
	const known = ecPublic(curve, point);
	if (known === undefined)
		throw new SshKeyRefused("ECDSA の鍵の公開点が読めません。");
	return createPrivateKey({
		key: { ...known, d: base64url(padded(scalar, curve.size)) },
		format: "jwk",
	});
}

function parsePem(text: string, passphrase: string | undefined): HeldKey {
	let key: KeyObject;
	try {
		key = createPrivateKey({
			key: text,
			format: "pem",
			...(passphrase === undefined ? {} : { passphrase }),
		});
	} catch (failure: unknown) {
		const said = failureText(failure);
		const encrypted = /ENCRYPTED|Proc-Type: 4,ENCRYPTED/u.test(text);
		if (encrypted && passphrase === undefined) throw passphraseNeeded();
		if (encrypted)
			throw new SshKeyRefused(
				`鍵のパスフレーズが違うか、鍵が読めません (${said})。${CHECK_PASSPHRASE}`,
			);
		throw new SshKeyRefused(`PEM の秘密鍵として読めません (${said})。`);
	}
	const jwk = key.export({ format: "jwk" });
	switch (key.asymmetricKeyType) {
		case "ed25519":
			return heldKey("ssh-ed25519", key, "");
		case "rsa":
			return heldKey("ssh-rsa", key, "");
		case "ec": {
			const type = (Object.keys(CURVES) as EcdsaType[]).find(
				(one) => CURVES[one].jwk === jwk.crv,
			);
			if (type === undefined)
				throw new SshKeyRefused(
					`ECDSA の曲線 ${String(jwk.crv)} を SSH は使えません (使えるのは ${Object.values(
						CURVES,
					)
						.map((one) => one.jwk)
						.join("、")})。`,
				);
			return heldKey(type, key, "");
		}
		default:
			throw new SshKeyRefused(unsupportedType(String(key.asymmetricKeyType)));
	}
}

function publicBlob(type: SshKeyType, jwk: JsonWebKey): Buffer {
	const writer = new WireWriter().string(type);
	if (type === "ssh-ed25519")
		return writer.string(fromBase64url(jwk.x)).bytes();
	if (type === "ssh-rsa")
		return writer
			.mpint(fromBase64url(jwk.e))
			.mpint(fromBase64url(jwk.n))
			.bytes();
	const curve = CURVES[type];
	return writer
		.string(curve.identifier)
		.string(
			Buffer.concat([
				Buffer.from([4]),
				padded(fromBase64url(jwk.x), curve.size),
				padded(fromBase64url(jwk.y), curve.size),
			]),
		)
		.bytes();
}

function heldKey(type: SshKeyType, key: KeyObject, comment: string): HeldKey {
	const blob = publicBlob(type, key.export({ format: "jwk" }));
	return {
		type,
		blob,
		comment,
		sign: (data, flags) => signWith(type, key, data, flags),
	};
}

function signWith(
	type: SshKeyType,
	key: KeyObject,
	data: Buffer,
	flags: number,
): Buffer {
	if (type === "ssh-ed25519")
		return new WireWriter()
			.string(type)
			.string(cryptoSign(null, data, key))
			.bytes();
	if (type === "ssh-rsa") {
		const name: RsaAlgorithm =
			(flags & RSA_SHA2_512) !== 0
				? "rsa-sha2-512"
				: (flags & RSA_SHA2_256) !== 0
					? "rsa-sha2-256"
					: "ssh-rsa";
		return new WireWriter()
			.string(name)
			.string(cryptoSign(RSA_HASHES[name], data, key))
			.bytes();
	}
	const curve = CURVES[type];
	const raw = cryptoSign(curve.hash, data, { key, dsaEncoding: "ieee-p1363" });
	return new WireWriter()
		.string(type)
		.string(
			new WireWriter()
				.mpint(raw.subarray(0, curve.size))
				.mpint(raw.subarray(curve.size))
				.bytes(),
		)
		.bytes();
}

/** Undefined: a type not read. */
export function publicKeyOf(blob: Buffer): KeyObject | undefined {
	try {
		const reader = new WireReader(blob);
		const type = reader.text();
		if (type === "ssh-ed25519")
			return createPublicKey({
				key: { kty: "OKP", crv: "Ed25519", x: base64url(reader.string()) },
				format: "jwk",
			});
		if (type === "ssh-rsa") {
			const e = reader.mpint();
			const n = reader.mpint();
			return createPublicKey({
				key: { kty: "RSA", e: base64url(e), n: base64url(n) },
				format: "jwk",
			});
		}
		if (isEcdsa(type)) {
			const curve = CURVES[type];
			reader.text();
			const point = reader.string();
			const key = ecPublic(curve, point);
			return key && createPublicKey({ key, format: "jwk" });
		}
		return undefined;
	} catch {
		return undefined;
	}
}

export function verifySignature(
	blob: Buffer,
	data: Buffer,
	signature: Buffer,
): boolean {
	const key = publicKeyOf(blob);
	if (key === undefined) return false;
	try {
		const reader = new WireReader(signature);
		const algorithm = reader.text();
		const raw = reader.string();
		const type = blobType(blob);
		if (algorithm === "ssh-ed25519" && type === "ssh-ed25519")
			return cryptoVerify(null, data, key, raw);
		if (type === "ssh-rsa")
			return (
				isRsaAlgorithm(algorithm) &&
				cryptoVerify(RSA_HASHES[algorithm], data, key, raw)
			);
		if (isEcdsa(type) && algorithm === type) {
			const curve = CURVES[type];
			const parts = new WireReader(raw);
			const r = padded(parts.mpint(), curve.size);
			const s = padded(parts.mpint(), curve.size);
			return cryptoVerify(
				curve.hash,
				data,
				{ key, dsaEncoding: "ieee-p1363" },
				Buffer.concat([r, s]),
			);
		}
		return false;
	} catch {
		return false;
	}
}
