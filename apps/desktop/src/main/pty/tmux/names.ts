/**
 * The names both halves of the tmux PTY server agree on: the session every
 * PTY is a window of, the window option that carries DevHub's id for it,
 * the words the session's hooks say a PTY's end and its bell with, and how
 * tmux is asked for what is said of a PTY in more than one place.
 * Main makes and marks (`terminal/ptyWindows.ts`); the pty host reads
 * (`machineStream.ts`).
 */

/** The one session every PTY behind the PTY server is a window of. */
export const PTY_SESSION = "devhub-pty";
/** That session as a command's target (`-t`): exactly its name, and its current window. */
export const PTY_SESSION_TARGET = `=${PTY_SESSION}:`;
/** A PTY as it is named to a person: its window of the PTY session. */
export function ptyName(id: string): string {
	return `${PTY_SESSION}:${id}`;
}
/** A PTY window's id, DevHub's (a window option). */
export const PTY_OPTION = "@devhub-pty";
/** `pane-died`: `<word> <id>` and `PTY_END`'s two. */
export const PTY_DIED_MESSAGE = "devhub-pty-died";
/** `alert-bell`: `<word> <id>`. */
export const PTY_BELL_MESSAGE = "devhub-pty-bell";

/** What a PTY is called by (`PageFacts`). The title is asked last: a program writes it. */
export const PTY_FACTS = {
	command: "#{pane_current_command}",
	cwd: "#{pane_current_path}",
	title: "#{pane_title}",
} as const;
/** Where its screen stands: it moves as the PTY writes. */
export const PTY_WRITTEN = "#{history_size}:#{cursor_x}:#{cursor_y}";
/** Its program has ended (`1`). */
export const PTY_DEAD = "#{pane_dead}";
/** How: its exit status, and the signal that ended it; each empty where it was not that. */
export const PTY_END = ["#{pane_dead_status}", "#{pane_dead_signal}"] as const;

/** `PTY_END`'s answers, read. */
export function ptyEnd(
	status = "",
	signal = "",
): { readonly status?: number; readonly signal?: string } {
	return {
		...(status === "" ? {} : { status: Number(status) }),
		...(signal === "" ? {} : { signal }),
	};
}
