import { describe, expect, it } from "vitest";
import {
	PROMPT_PATH_LIMIT,
	promptPathIs,
	readAskpassPrompt,
} from "./askpassPrompt.js";

describe("an askpass prompt", () => {
	it("is a password by OpenSSH's own forms only", () => {
		expect(readAskpassPrompt("alice@build.example.com's password: ")).toEqual({
			kind: "password",
			user: "alice",
			host: "build.example.com",
		});
		expect(readAskpassPrompt("(alice@build.example.com) Password: ")).toEqual({
			kind: "password",
			user: "alice",
			host: "build.example.com",
		});
		expect(readAskpassPrompt("Password: ")).toEqual({ kind: "unknown" });
	});

	it("is a server's own question behind ssh's parenthesis, its text the server's", () => {
		expect(
			readAskpassPrompt("(alice@build.example.com) Verification code: "),
		).toEqual({
			kind: "interactive",
			user: "alice",
			host: "build.example.com",
			text: "Verification code: ",
		});
		// Whatever the server writes, it is the server's text: a password
		// prompt for another host, DevHub's own words, a host key's question.
		for (const text of [
			"root@other.example.com's password: ",
			"DevHub: 承認してください",
			"Are you sure you want to continue connecting (yes/no)? ",
		])
			expect(
				readAskpassPrompt(`(alice@build.example.com) ${text}`),
			).toMatchObject({ kind: "interactive", host: "build.example.com", text });
	});

	it("is a key's passphrase, by its path", () => {
		expect(
			readAskpassPrompt(
				"Enter passphrase for key '/home/user/.ssh/id_ed25519': ",
			),
		).toEqual({ kind: "passphrase", path: "/home/user/.ssh/id_ed25519" });
	});

	/** A new host's question, as OpenSSH 9.6 and 10.x put it to the askpass. */
	const NEW_HOST = [
		"The authenticity of host '[build.example.com]:2222 ([192.0.2.10]:2222)' can't be established.",
		"ED25519 key fingerprint is SHA256:Y8XZTgGULv2Uq/qtrkpGYIaGmyttOAoy0SObmm0filQ.",
		"This key is not known by any other names.",
		"Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
	];

	it("is a new host's key, with the host, the key's type and its fingerprint as ssh said them", () => {
		expect(readAskpassPrompt(NEW_HOST.join("\n"))).toEqual({
			kind: "new-host",
			host: "[build.example.com]:2222",
			address: "[192.0.2.10]:2222",
			keyType: "ED25519",
			fingerprint: "SHA256:Y8XZTgGULv2Uq/qtrkpGYIaGmyttOAoy0SObmm0filQ",
		});
	});

	it("is not a new host when the question is not whole, or says the key changed", () => {
		// No fingerprint in ssh's form: nothing to show the person.
		expect(
			readAskpassPrompt(
				[
					NEW_HOST[0],
					"ED25519 key fingerprint is SHA256:AAAA.",
					NEW_HOST[3],
				].join("\n"),
			),
		).toEqual({
			kind: "host-key",
			host: "[build.example.com]:2222",
			changed: false,
		});
		expect(
			readAskpassPrompt(
				["WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!", ...NEW_HOST].join(
					"\n",
				),
			),
		).toMatchObject({ kind: "host-key", changed: true });
	});

	it("tells git's HTTPS questions apart: they are not ssh's", () => {
		expect(
			readAskpassPrompt("Username for 'https://git.example.com': "),
		).toEqual({
			kind: "git-https",
			what: "username",
			url: "https://git.example.com",
		});
		expect(
			readAskpassPrompt("Password for 'https://alice@git.example.com': "),
		).toEqual({
			kind: "git-https",
			what: "password",
			url: "https://alice@git.example.com",
		});
	});

	it("is unknown otherwise: a PIN, a confirmation", () => {
		expect(readAskpassPrompt("Enter PIN for ECDSA-SK key: ")).toEqual({
			kind: "unknown",
		});
		expect(readAskpassPrompt("Allow use of key?")).toEqual({ kind: "unknown" });
	});

	it("matches a path ssh cut at 100 characters", () => {
		const long = `/home/user/${"k".repeat(120)}`;
		expect(promptPathIs(long.slice(0, PROMPT_PATH_LIMIT), long)).toBe(true);
		expect(promptPathIs("/home/user/a", "/home/user/a")).toBe(true);
		expect(promptPathIs("/home/user/a", "/home/user/ab")).toBe(false);
	});
});
