import { lacksOpenSsh, needs } from "../../../model/needs.testKit.js";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bcryptPbkdf, piWords } from "./bcryptPbkdf.js";
import {
	fingerprint,
	opensshKeyText,
	parsePrivateKey,
	RSA_SHA2_256,
	RSA_SHA2_512,
	SshKeyRefused,
	verifySignature,
} from "./sshKeys.js";
import { WireReader } from "./sshWire.js";

/** Test values: no secret. Every key is made when the test runs. */
const PASSPHRASE = "value-for-tests-only";
const DATA = Buffer.from("data to sign");

function refusal(run: () => unknown): SshKeyRefused {
	try {
		run();
	} catch (failure: unknown) {
		if (failure instanceof SshKeyRefused) return failure;
		throw failure;
	}
	throw new Error("not refused");
}

describe("bcrypt_pbkdf", () => {
	it("starts Blowfish from pi's digits", () => {
		const words = piWords(18 + 1024);
		expect(words[0]).toBe(0x243f6a88);
		expect(words[18]).toBe(0xd1310ba6);
		expect(words.at(-1)).toBe(0x3ac372e6);
	});

	it("gives OpenBSD's answer", () => {
		// pyca/bcrypt's vector: kdf(b"password", b"salt", 32, rounds=4).
		expect(
			bcryptPbkdf(Buffer.from("password"), Buffer.from("salt"), 32, 4).toString(
				"hex",
			),
		).toBe("5bbf0cc293587f1c3635555c27796598d47e579071bf427e9d8fbe842aba34d9");
	});
});

describe("a private key", () => {
	it("is read from OpenSSH's own form, plain and encrypted, and signs", () => {
		const { privateKey } = generateKeyPairSync("ed25519");
		const plain = parsePrivateKey(
			opensshKeyText(privateKey, "alice@example.com"),
			undefined,
		);
		expect(plain.type).toBe("ssh-ed25519");
		expect(plain.comment).toBe("alice@example.com");
		expect(fingerprint(plain.blob)).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/u);
		expect(verifySignature(plain.blob, DATA, plain.sign(DATA, 0))).toBe(true);
		expect(
			verifySignature(plain.blob, Buffer.from("other"), plain.sign(DATA, 0)),
		).toBe(false);

		const text = opensshKeyText(privateKey, "alice@example.com", PASSPHRASE);
		const encrypted = parsePrivateKey(text, PASSPHRASE);
		expect(encrypted.blob.equals(plain.blob)).toBe(true);
		expect(
			refusal(() => parsePrivateKey(text, undefined)).needsPassphrase,
		).toBe(true);
		const wrong = refusal(() => parsePrivateKey(text, "not-the-passphrase"));
		expect(wrong.needsPassphrase).toBe(false);
		expect(wrong.message).toContain("パスフレーズ");
	});

	it("is read from PEM: RSA with SHA-2 signatures, and ECDSA", () => {
		const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const held = parsePrivateKey(
			rsa.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
			undefined,
		);
		expect(held.type).toBe("ssh-rsa");
		for (const [flags, name] of [
			[RSA_SHA2_256, "rsa-sha2-256"],
			[RSA_SHA2_512, "rsa-sha2-512"],
		] as const) {
			const signature = held.sign(DATA, flags);
			expect(new WireReader(signature).text()).toBe(name);
			expect(verifySignature(held.blob, DATA, signature)).toBe(true);
		}

		const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
		const ecdsa = parsePrivateKey(
			ec.privateKey
				.export({
					format: "pem",
					type: "pkcs8",
					cipher: "aes-256-cbc",
					passphrase: PASSPHRASE,
				})
				.toString(),
			PASSPHRASE,
		);
		expect(ecdsa.type).toBe("ecdsa-sha2-nistp256");
		expect(verifySignature(ecdsa.blob, DATA, ecdsa.sign(DATA, 0))).toBe(true);
	});

	it("refuses what is not a private key, saying what to store", () => {
		expect(
			refusal(() => parsePrivateKey("ssh-ed25519 AAAA alice", undefined))
				.message,
		).toContain("公開鍵 .pub ではなく");
	});

	it(
		"is the key ssh-keygen reads, with the same fingerprint",
		needs(lacksOpenSsh("ssh-keygen")),
		() => {
			const directory = mkdtempSync(join(tmpdir(), "devhub-sshkey-"));
			const { privateKey } = generateKeyPairSync("ed25519");
			const file = join(directory, "id_ed25519");
			writeFileSync(file, opensshKeyText(privateKey, "test", PASSPHRASE, 4), {
				mode: 0o600,
			});
			const held = parsePrivateKey(
				opensshKeyText(privateKey, "test"),
				undefined,
			);
			const said = spawnSync("ssh-keygen", ["-l", "-E", "sha256", "-f", file], {
				encoding: "utf8",
			});
			expect(said.stdout).toContain(fingerprint(held.blob));
			const pub = spawnSync(
				"ssh-keygen",
				["-y", "-P", PASSPHRASE, "-f", file],
				{
					encoding: "utf8",
				},
			);
			expect(pub.stdout.split(" ")[1]).toBe(held.blob.toString("base64"));
		},
	);
});
