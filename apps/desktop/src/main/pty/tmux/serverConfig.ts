/**
 * The PTY server's own config: what every tmux server DevHub starts is
 * started with (`-f`), and nothing else. tmux is a hidden PTY server here
 * (`docs/decisions/layout.md`): no person's `tmux.conf` is read, no key
 * table or status line of its is seen, and a server is the same on every
 * machine whatever the person's tmux setup is. What is not set here is
 * tmux's default, and the views' engine is kept to it: a screen cleared
 * whole goes into the history (`scroll-on-clear`, `VtPane.write`).
 */

/** The server's protocol marker: a global option, set as it starts. */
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
			// A copy reaches this Mac's clipboard (`%paste-buffer-changed`,
			// `machineStream.ts`) only from a buffer, and tmux's default,
			// `external`, makes none of a program's OSC 52 — Neovim's
			// `vim.ui.clipboard.osc52`, a TUI's copy, one from inside a
			// container on a host (`docs/clipboard.md`). A program's OSC 52
			// *read* gets tmux's own top buffer, never the Mac's clipboard.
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
