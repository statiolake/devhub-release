/**
 * What ssh asks its askpass program (`SSH_ASKPASS`), read
 * (`docs/secrets.md`, "SSH"; `docs/decisions/secrets.md`, record 14). The
 * strings are those of OpenSSH's client (`sshconnect2.c`, `sshconnect.c`),
 * the same in DevHub's OpenSSH 10.6 and in the 9.x a system has:
 *
 * - `<user>@<host>'s password: ` — password authentication;
 * - `(<user>@<host>) Password: ` — keyboard-interactive, whose prompt is
 *   the server's, behind the `(<user>@<host>) ` OpenSSH puts before it;
 *   only a server prompt that is exactly `Password:` is a password;
 * - `(<user>@<host>) <anything else>` — keyboard-interactive, the
 *   server's own question (a verification code, a second factor): the
 *   text after the parenthesis is the server's and is never DevHub's word;
 * - `Enter passphrase for key '<path>': ` — a key file's passphrase, the
 *   path cut at 100 characters by ssh;
 * - `The authenticity of host '<host> (<address>)' can't be established.`
 *   … `<type> key fingerprint is <fingerprint>.` … `Are you sure you want
 *   to continue connecting (yes/no/[fingerprint])?` — a host DevHub's
 *   `known_hosts` has no key for. Read only when the host, the key's type
 *   and its fingerprint are all there in ssh's own form.
 *
 * Told apart so each is refused in its own words:
 *
 * - a host key that CHANGED (`REMOTE HOST IDENTIFICATION HAS CHANGED`,
 *   `Host key verification failed`, a new-host question that does not
 *   parse): never a new host, never accepted by an answer;
 * - git over HTTPS falling back to the askpass (`Username for
 *   'https://…': `, `Password for 'https://…': `): not ssh's question at
 *   all.
 *
 * Anything else (a PIN, a confirmation) is unknown and refused.
 */

import { saysHostKeyChanged } from "../../runtime/sshFailures.js";

/** The host as `<user>@<host>` names it: no spaces, no quotes. */
const NAME = "[^\\s@'()]+";

const PASSWORD = new RegExp(`^(${NAME})@(${NAME})'s password: ?$`, "u");
const KEYBOARD = new RegExp(`^\\((${NAME})@(${NAME})\\) Password: ?$`, "u");
const PASSPHRASE = /^Enter passphrase for key '(.+)': ?$/u;
/** The longest path ssh puts in a passphrase prompt (`%.100s`). */
export const PROMPT_PATH_LIMIT = 100;
/** A server's own keyboard-interactive question, behind ssh's `(<user>@<host>) `. */
const INTERACTIVE = new RegExp(`^\\((${NAME})@(${NAME})\\) ([^\\n]+)$`, "u");
const HOST_KEY =
	/authenticity of host|continue connecting|host key|REMOTE HOST IDENTIFICATION|fingerprint/iu;
/** A new host's question, whole, as `sshconnect.c` composes it. */
const NEW_HOST =
	/^The authenticity of host '([^'\s]+) \(([^)\s]+)\)' can't be established\.\n([A-Za-z0-9-]+) key fingerprint is ((?:SHA256:[A-Za-z0-9+/]{43}|MD5:(?:[0-9a-f]{2}:){15}[0-9a-f]{2}))\.\n(?:[^\n]*\n)*Are you sure you want to continue connecting \(yes\/no(?:\/\[fingerprint\])?\)\? ?$/u;
const GIT_HTTPS = /^(Username|Password) for '(https?:\/\/[^'\s]+)': ?$/u;

/** A prompt, read. */
export type AskpassPrompt =
	| {
			readonly kind: "password";
			readonly user: string;
			readonly host: string;
	  }
	| {
			/** A server's own question: `text` is the server's, never DevHub's. */
			readonly kind: "interactive";
			readonly user: string;
			readonly host: string;
			readonly text: string;
	  }
	| { readonly kind: "passphrase"; readonly path: string }
	| {
			/** A host with no key in `known_hosts`, as ssh itself said it. */
			readonly kind: "new-host";
			readonly host: string;
			readonly address: string;
			readonly keyType: string;
			readonly fingerprint: string;
	  }
	| {
			/**
			 * A host key's question that is not a new host's, read whole:
			 * `changed` when it says the key differs from the one known.
			 */
			readonly kind: "host-key";
			readonly host: string;
			readonly changed: boolean;
	  }
	| {
			/** git asking for an HTTPS remote's user name or password. */
			readonly kind: "git-https";
			readonly what: "username" | "password";
			readonly url: string;
	  }
	| { readonly kind: "unknown" };

/** What `prompt` asks, by OpenSSH's fixed forms. */
export function readAskpassPrompt(prompt: string): AskpassPrompt {
	// ssh's prompt may end with a newline or spaces; nothing else is trimmed.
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
	// A server's own question comes on one line behind ssh's parenthesis; a
	// host key's is ssh's own and is read before it, whatever a server
	// could put in a prompt.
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

/**
 * Whether the file at `path` is the one a passphrase prompt names: the same
 * path, or, when ssh cut it at 100 characters, its first 100.
 */
export function promptPathIs(promptPath: string, path: string): boolean {
	if (promptPath === path) return true;
	return (
		promptPath.length === PROMPT_PATH_LIMIT &&
		path.length > PROMPT_PATH_LIMIT &&
		path.startsWith(promptPath)
	);
}
