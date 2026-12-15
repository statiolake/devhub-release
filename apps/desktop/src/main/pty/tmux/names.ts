/**
 * The names both halves of the tmux PTY server agree on: the session every
 * PTY is a window of, the window option that carries DevHub's id for it,
 * and the words the session's hooks say a PTY's end and its bell with.
 * Main makes and marks (`terminal/tmux.ts`); the pty host reads
 * (`machineStream.ts`).
 */

/** The one session every PTY behind the PTY server is a window of. */
export const PTY_SESSION = "devhub-pty";
/** A PTY as it is named to a person: its window of the PTY session. */
export function ptyName(id: string): string {
	return `${PTY_SESSION}:${id}`;
}
/** A PTY window's id, DevHub's (a window option). */
export const PTY_OPTION = "@devhub-pty";
/** `pane-died`: `<word> <id> <status> <signal>`. */
export const PTY_DIED_MESSAGE = "devhub-pty-died";
/** `alert-bell`: `<word> <id>`. */
export const PTY_BELL_MESSAGE = "devhub-pty-bell";
