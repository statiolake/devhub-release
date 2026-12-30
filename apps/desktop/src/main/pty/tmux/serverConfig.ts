/**
 * What every tmux server DevHub starts is started with (`-f`), and nothing else
 * (`docs/remote-ssh.md`, "DevHub's tmux reads no config of yours"). What is not
 * set here is tmux's default, and the views' engine is kept to it
 * (`scroll-on-clear`, `VtPane.write`).
 */

export const PROTOCOL_OPTION = "@devhub-protocol";
export const PROTOCOL_VALUE = "1";

/**
 * The startup config. One line, so the marker is set in the same command
 * sequence as the server's settings: a server is DevHub's from its first
 * instant, or not at all.
 */
export function serverConfig(): string {
	return [
		[
			// A copy reaches this Mac's clipboard only from a buffer, and tmux's
			// default, `external`, makes none of a program's OSC 52
			// (`docs/clipboard.md`).
			"set -s set-clipboard on",
			// Every client is a control client DevHub draws, and the engines
			// render 24-bit colour: said on the server, so a program emits
			// 24-bit sequences instead of quantising to 256.
			"set -s terminal-features ',*:RGB'",
			// The server is kept while it has no session: the PTY session goes
			// with its last window and is made again by the next spawn, and the
			// marker is the server's, not a session's.
			"set -s exit-empty off",
			`set -g ${PROTOCOL_OPTION} ${PROTOCOL_VALUE}`,
		].join(" ; "),
		"",
	].join("\n");
}
