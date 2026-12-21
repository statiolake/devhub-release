/**
 * What ssh asks its askpass program (`SSH_ASKPASS`), read
 * (`docs/secrets.md`, "SSH"). Only OpenSSH's fixed prompt forms are
 * answered; the strings are those of its client (`sshconnect2.c`), the same
 * in DevHub's OpenSSH 10.6 and in the 9.x a system has:
 *
 * - `<user>@<host>'s password: ` — password authentication;
 * - `(<user>@<host>) Password: ` — keyboard-interactive, whose prompt is
 *   the server's, behind the `(<user>@<host>) ` OpenSSH puts before it;
 *   only a server prompt that is exactly `Password:` is a password;
 * - `Enter passphrase for key '<path>': ` — a key file's passphrase, the
 *   path cut at 100 characters by ssh: read to say why it is refused
 *   (DevHub's agent holds a key it has the passphrase for, and hands the
 *   passphrase to no one).
 *
 * A host key's question (`The authenticity of host … can't be
 * established`, `Are you sure you want to continue connecting`, a changed
 * key) is told apart, so its refusal says that accepting a host key is the
 * person's. Anything else (a PIN, a confirmation, a server's own question)
 * is unknown and refused.
 */

/** The host as `<user>@<host>` names it: no spaces, no quotes. */
const NAME = "[^\\s@'()]+";

const PASSWORD = new RegExp(`^(${NAME})@(${NAME})'s password: ?$`, "u");
const KEYBOARD = new RegExp(`^\\((${NAME})@(${NAME})\\) Password: ?$`, "u");
const PASSPHRASE = /^Enter passphrase for key '(.+)': ?$/u;
/** The longest path ssh puts in a passphrase prompt (`%.100s`). */
export const PROMPT_PATH_LIMIT = 100;
const HOST_KEY =
	/authenticity of host|continue connecting|host key|REMOTE HOST IDENTIFICATION|fingerprint/iu;

/** A prompt, read. */
export type AskpassPrompt =
	| {
			readonly kind: "password";
			readonly user: string;
			readonly host: string;
	  }
	| { readonly kind: "passphrase"; readonly path: string }
	| { readonly kind: "host-key"; readonly host: string }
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
	if (HOST_KEY.test(text))
		return {
			kind: "host-key",
			host: /authenticity of host '([^' ]+)/u.exec(text)?.[1] ?? "",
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
