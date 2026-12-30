import type { ProgramEnded } from "../../../model/endedWords.js";
import { type PtyId } from "../../../model/ids.js";
import { FIELD_SEPARATOR, RECORD_SEPARATOR } from "../../terminal/command.js";

/**
 * The names both halves of the tmux PTY server agree on, and how tmux is asked
 * for what is said of a PTY in more than one place. Main makes and marks
 * (`terminal/ptyWindows.ts`); the pty host reads (`machineStream.ts`).
 */

/** The one session every PTY is a window of. */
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
export const PTY_SESSION_TARGET = currentWindowTarget(PTY_SESSION);
/** A PTY as it is named to a person: its window of the PTY session. */
export function ptyName(id: string): string {
	return `${PTY_SESSION}:${id}`;
}
/** The window option that carries DevHub's id for its PTY. */
export const PTY_OPTION = "@devhub-pty";
/** `pane-died`: `<word> <id>` and `PTY_END`'s two. */
export const PTY_DIED_MESSAGE = "devhub-pty-died";
/** `alert-bell`: `<word> <id>`. */
export const PTY_BELL_MESSAGE = "devhub-pty-bell";

/**
 * `variable` with what separates the answers taken out: a program or a folder
 * may have either in its name, and would be read as more answers.
 */
const unseparated = (variable: string): string =>
	`#{s/[${FIELD_SEPARATOR}${RECORD_SEPARATOR}]/?/:${variable}}`;

/** The title is asked last: a program writes it. */
export const PTY_FACTS = {
	command: unseparated("pane_current_command"),
	cwd: unseparated("pane_current_path"),
	title: "#{pane_title}",
} as const;
/**
 * Of every pane that carries a PTY's id, the ones that are the PTYs: one each,
 * the pane made first (tmux numbers them as it makes them). Another tmux client
 * may split a PTY's window, whose new pane reads the window's id as its own, or
 * link it into a session, which lists its pane twice.
 */
export function ptyPanes<T extends { readonly id: PtyId }>(
	listed: readonly T[],
	paneOf: (one: T) => number,
): T[] {
	const first = new Map<PtyId, T>();
	for (const one of listed) {
		const before = first.get(one.id);
		if (before === undefined || paneOf(one) < paneOf(before))
			first.set(one.id, one);
	}
	return [...first.values()];
}
/** Where its screen stands: it moves as the PTY writes. */
export const PTY_WRITTEN = "#{history_size}:#{cursor_x}:#{cursor_y}";
/** `1` once its program has ended. */
export const PTY_DEAD = "#{pane_dead}";
/**
 * Its exit status, and the signal that ended it; each empty where it was not
 * that.
 */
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

export function ptyEnd(status = "", signal = ""): ProgramEnded {
	return {
		code: status === "" ? null : Number(status),
		signal: signal === "" ? null : signalName(signal),
	};
}

/** The buffers a paste goes through (`input.ts`): not the clipboard's. */
export const PASTE_BUFFER_PREFIX = "devhub-paste-";
