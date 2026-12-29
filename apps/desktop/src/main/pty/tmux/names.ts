import type { ProgramEnded } from "../../../model/endedWords.js";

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
/**
 * A session as a command's target (`-t`): exactly the one of that name. A
 * bare name is, where no session has it, any that begins with it.
 */
export function sessionTarget(name: string): string {
	return `=${name}`;
}
/** The same, for a command that takes a window or a pane: its current one. */
export function currentWindowTarget(name: string): string {
	return `${sessionTarget(name)}:`;
}
/** The PTYs' session as such a target. */
export const PTY_SESSION_TARGET = currentWindowTarget(PTY_SESSION);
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

/** Linux's signals that have a name, from 1. */
const LINUX_SIGNALS =
	"HUP INT QUIT ILL TRAP ABRT BUS FPE KILL USR1 SEGV USR2 PIPE ALRM TERM STKFLT CHLD CONT STOP TSTP TTIN TTOU URG XCPU XFSZ VTALRM PROF WINCH IO PWR SYS".split(
		" ",
	);

/**
 * A signal as DevHub names every one (`SIGKILL`). tmux says the name its
 * machine's C library has for it, in small letters (`kill`, on a Mac), and
 * the number where the library has none: on Linux, so a number is Linux's.
 */
function signalName(said: string): string {
	if (!/^\d+$/u.test(said)) return `SIG${said.toUpperCase()}`;
	const name = LINUX_SIGNALS[Number(said) - 1];
	return name === undefined ? said : `SIG${name}`;
}

/** `PTY_END`'s answers, read: neither known, both `null`. */
export function ptyEnd(status = "", signal = ""): ProgramEnded {
	return {
		code: status === "" ? null : Number(status),
		signal: signal === "" ? null : signalName(signal),
	};
}

/** The buffers a paste goes through (`input.ts`): not the clipboard's. */
export const PASTE_BUFFER_PREFIX = "devhub-paste-";
