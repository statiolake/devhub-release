import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { namesOfHostKey, patternsName } from "./knownHosts.js";
import { opensshKeyText, parsePrivateKey } from "./sshKeys.js";

/** A host key's blob, made when the test runs. */
function hostKey(): Buffer {
	const { privateKey } = generateKeyPairSync("ed25519");
	return parsePrivateKey(opensshKeyText(privateKey, "host"), undefined).blob;
}

function hashed(name: string): string {
	const salt = Buffer.alloc(20, 7);
	const mac = createHmac("sha1", salt).update(name).digest("base64");
	return `|1|${salt.toString("base64")}|${mac}`;
}

describe("known_hosts", () => {
	it("matches names, ports, globs, negations and hashed names as ssh does", () => {
		expect(
			patternsName("build.example.com,192.0.2.10", "build.example.com"),
		).toBe(true);
		expect(patternsName("[build.example.com]:2222", "build.example.com")).toBe(
			true,
		);
		expect(patternsName("*.example.com", "build.example.com")).toBe(true);
		expect(
			patternsName("*.example.com,!build.example.com", "build.example.com"),
		).toBe(false);
		expect(patternsName(hashed("build.example.com"), "build.example.com")).toBe(
			true,
		);
		expect(patternsName(hashed("build.example.com"), "other.example.com")).toBe(
			false,
		);
	});

	it("names a host key's names, and none for a revoked key", () => {
		const directory = mkdtempSync(join(tmpdir(), "devhub-known-"));
		const key = hostKey();
		const other = hostKey();
		const line = (patterns: string, blob: Buffer, marker = "") =>
			`${marker}${patterns} ssh-ed25519 ${blob.toString("base64")}`;
		const file = join(directory, "known_hosts");
		writeFileSync(
			file,
			[
				"# a comment",
				line("build.example.com", key),
				line(hashed("hashed.example.com"), key),
				line("other.example.com", other),
				line("*.example.com", key, "@cert-authority "),
			].join("\n"),
		);
		expect(
			namesOfHostKey(
				key,
				[file],
				["build.example.com", "hashed.example.com", "other.example.com"],
			),
		).toEqual(["build.example.com", "hashed.example.com"]);
		expect(namesOfHostKey(key, [file])).toEqual(["build.example.com"]);
		writeFileSync(
			file,
			[line("build.example.com", key), line("*", key, "@revoked ")].join("\n"),
		);
		expect(namesOfHostKey(key, [file], ["build.example.com"])).toEqual([]);
		expect(namesOfHostKey(key, [file])).toEqual([]);
		// A file that is not there is no names, not a failure.
		expect(
			namesOfHostKey(key, [join(directory, "none")], ["build.example.com"]),
		).toEqual([]);
	});
});
