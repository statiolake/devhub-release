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
		// A server's own keyboard-interactive question is not a password.
		expect(
			readAskpassPrompt("(alice@build.example.com) Verification code: "),
		).toEqual({ kind: "unknown" });
		expect(readAskpassPrompt("Password: ")).toEqual({ kind: "unknown" });
	});

	it("is a key's passphrase, by its path", () => {
		expect(
			readAskpassPrompt(
				"Enter passphrase for key '/home/user/.ssh/id_ed25519': ",
			),
		).toEqual({ kind: "passphrase", path: "/home/user/.ssh/id_ed25519" });
	});

	it("tells a host key's question apart, naming the host", () => {
		const question = [
			"The authenticity of host 'build.example.com (192.0.2.10)' can't be established.",
			"ED25519 key fingerprint is SHA256:AAAA.",
			"Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
		].join("\n");
		expect(readAskpassPrompt(question)).toEqual({
			kind: "host-key",
			host: "build.example.com",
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
