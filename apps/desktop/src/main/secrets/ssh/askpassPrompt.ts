/**
 * What ssh asks its askpass program, read (`docs/secrets.md`, "SSH"). The
 * strings are those of OpenSSH's client (`sshconnect2.c`, `sshconnect.c`), the
 * same in DevHub's OpenSSH 10.6 and in the 9.x a system has.
 *
 * A keyboard-interactive prompt is the server's, behind the `(<user>@<host>) `
 * OpenSSH puts before it: only one that is exactly `Password:` is a password,
 * and the text of any other is the server's, never DevHub's word.
 */

import { saysHostKeyChanged } from "../../runtime/sshFailures.js";

const NAME = "[^\\s@'()]+";

const LOGIN = `(${NAME})@(${NAME})`;

const PASSWORD = new RegExp(`^${LOGIN}'s password: ?$`, "u");
const KEYBOARD = new RegExp(`^\\(${LOGIN}\\) Password: ?$`, "u");
const PASSPHRASE = /^Enter passphrase for key '(.+)': ?$/u;
/** The longest path ssh puts in a passphrase prompt (`%.100s`). */
export const PROMPT_PATH_LIMIT = 100;
const INTERACTIVE = new RegExp(`^\\(${LOGIN}\\) ([^\\n]+)$`, "u");
const HOST_KEY =
	/authenticity of host|continue connecting|host key|REMOTE HOST IDENTIFICATION|fingerprint/iu;
/**
 * Read only whole: the host, the key's type and its fingerprint, in ssh's own
 * form.
 */
const NEW_HOST =
	/^The authenticity of host '([^'\s]+) \(([^)\s]+)\)' can't be established\.\n([A-Za-z0-9-]+) key fingerprint is ((?:SHA256:[A-Za-z0-9+/]{43}|MD5:(?:[0-9a-f]{2}:){15}[0-9a-f]{2}))\.\n(?:[^\n]*\n)*Are you sure you want to continue connecting \(yes\/no(?:\/\[fingerprint\])?\)\? ?$/u;
const GIT_HTTPS = /^(Username|Password) for '(https?:\/\/[^'\s]+)': ?$/u;

export type AskpassPrompt =
	| {
			readonly kind: "password";
			readonly user: string;
			readonly host: string;
	  }
	| {
			readonly kind: "interactive";
			readonly user: string;
			readonly host: string;
			readonly text: string;
	  }
	| { readonly kind: "passphrase"; readonly path: string }
	| {
			readonly kind: "new-host";
			readonly host: string;
			readonly address: string;
			readonly keyType: string;
			readonly fingerprint: string;
	  }
	| {
			/**
			 * Not a new host's question read whole. `changed`: it says the key
			 * differs from the one known.
			 */
			readonly kind: "host-key";
			readonly host: string;
			readonly changed: boolean;
	  }
	| {
			readonly kind: "git-https";
			readonly what: "username" | "password";
			readonly url: string;
	  }
	| { readonly kind: "unknown" };

export function readAskpassPrompt(prompt: string): AskpassPrompt {
	const text = prompt.replace(/[\r\n]+$/u, "");
	const password = PASSWORD.exec(text) ?? KEYBOARD.exec(text);
	if (password !== null)
		return { kind: "password", user: password[1]!, host: password[2]! };
	const passphrase = PASSPHRASE.exec(text);
	if (passphrase !== null) return { kind: "passphrase", path: passphrase[1]! };
	const git = GIT_HTTPS.exec(text);
	if (git !== null)
		return {
			kind: "git-https",
			what: git[1] === "Username" ? "username" : "password",
			url: git[2]!,
		};
	// Read before a host key's question: behind ssh's parenthesis a server may
	// write anything, a host key's words too.
	const interactive = INTERACTIVE.exec(text);
	if (interactive !== null)
		return {
			kind: "interactive",
			user: interactive[1]!,
			host: interactive[2]!,
			text: interactive[3]!,
		};
	const changed = saysHostKeyChanged(text) || /Offending .*key/iu.test(text);
	const fresh = changed ? null : NEW_HOST.exec(text);
	if (fresh !== null)
		return {
			kind: "new-host",
			host: fresh[1]!,
			address: fresh[2]!,
			keyType: fresh[3]!,
			fingerprint: fresh[4]!,
		};
	if (HOST_KEY.test(text))
		return {
			kind: "host-key",
			host: /authenticity of host '([^' ]+)/u.exec(text)?.[1] ?? "",
			changed,
		};
	return { kind: "unknown" };
}

/** Or what ssh kept of `path`, where it cut it. */
export function promptPathIs(promptPath: string, path: string): boolean {
	if (promptPath === path) return true;
	return (
		promptPath.length === PROMPT_PATH_LIMIT &&
		path.length > PROMPT_PATH_LIMIT &&
		path.startsWith(promptPath)
	);
}
