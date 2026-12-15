/**
 * Whether a Workspace's terminal is working, from what tmux says about its PTY.
 *
 * Every round reads the machine's PTYs in the one PTY listing
 * (`PtyServer.list`), and keeps the terminals — the pages of a
 * Workspace's layout (`model/layoutTree.ts`), one PTY each:
 *
 * - `#{pane_current_command}` — the name of the PTY's *foreground* process
 *   (tmux asks the pty for its foreground process group). At a prompt that is
 *   the shell; while a command runs it is the command. What a prompt runs for
 *   itself (a git status in `PS1`) stays in the shell's own process group and
 *   does not show here.
 * - when it last wrote output — see "Output" below.
 *
 * **The rule, whole:** a terminal is *working* while a live process other than
 * the shell is in its foreground **and** it has written output within the
 * last N seconds (`general.terminal_idle_seconds`, default 5). Everything else
 * is idle: the command exited and the shell is back, or it is still there but
 * has been quiet for N seconds — a `less` left open, a REPL waiting for input,
 * a build stuck on a prompt. Going quiet is treated exactly as finishing (the
 * model raises the unread mark if nobody saw it); output resuming is working
 * again. A full-screen program that keeps redrawing (htop) is working for as
 * long as it is open. N = 0 turns the quiet rule off: any foreground command is
 * working until it exits.
 *
 * - *Not a shell*: the configured shell's name, or any of the common shells —
 *   a shell started inside the shell (`bash` from `zsh`) is still a prompt.
 *   The same comparison the close confirmation uses.
 * - *Live*: a PTY kept after its program exited (`remain-on-exit`) runs
 *   nothing.
 *
 * **Output** is either of two signals moving since the last round:
 *
 * 1. Its screen (`PtyInfo.written`) — its history grew or its cursor moved
 *    (tmux's `#{history_size}`, `#{cursor_x}`, `#{cursor_y}`). Blind to a
 *    redraw that leaves the cursor where it was (a progress bar, htop) and
 *    to scrolling once the history is full.
 * 2. When it last wrote (`PtyInfo.activity`), to the second — what sees the
 *    redraw the first misses.
 *
 * A command starting (the foreground process changing) counts as output, so a
 * silent `sleep 60` is working for N seconds and then quiet. A terminal first
 * seen by this run is dated by its window's activity, not by "now": a `less`
 * that has sat there since yesterday is quiet on DevHub's first round rather
 * than working for N seconds and then raising an unread mark nobody earned.
 *
 * Commands shorter than one round (about a second) may never be seen working,
 * and so never leave an unread mark — which is what a person wants from `ls`.
 */

import type { PtyInfo } from "../pty/ptyServer.js";

/** Shells whose prompt is "nothing running", besides the configured one. */
export const KNOWN_SHELLS: ReadonlySet<string> = new Set([
	"sh",
	"bash",
	"zsh",
	"fish",
	"dash",
	"ksh",
	"mksh",
	"tcsh",
	"csh",
	"nu",
	"xonsh",
	"elvish",
	"pwsh",
	"login",
]);

/** A process name as tmux reports it, without a login shell's `-` or a path. */
export function commandName(command: string): string {
	const trimmed = command.trim().replace(/^-+/u, "");
	return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** Whether a foreground process name is a shell sitting at its prompt. */
export function isShellCommand(
	command: string,
	configuredShell: string | undefined,
): boolean {
	const name = commandName(command);
	// An empty name is tmux not knowing (a pane being created or torn down);
	// not knowing is not a command running.
	if (name.length === 0) return true;
	return name === configuredShell || KNOWN_SHELLS.has(name);
}

/** One terminal's verdict for the model (`model/terminalActivity.ts`). */
export interface PaneVerdict {
	readonly workspaceId: string;
	readonly id: string;
	readonly running: boolean;
}

interface Remembered {
	readonly command: string;
	readonly screen: string;
	readonly activity: number | undefined;
	readonly lastOutputMs: number;
}

/**
 * The output clock for one tmux server's terminals, round to round.
 *
 * One per machine, because a PTY's id is unique on its server. It forgets a
 * terminal the round it stops being listed.
 */
export class PaneActivityTracker {
	#panes = new Map<string, Remembered>();

	/** `ptys`: the machine's terminals (`kind` `terminal`). */
	observe(
		ptys: readonly PtyInfo[],
		nowMs: number,
		idleSeconds: number,
		configuredShell: string | undefined,
	): PaneVerdict[] {
		const idleMs = Math.max(0, idleSeconds) * 1000;
		const panes = new Map<string, Remembered>();
		const verdicts: PaneVerdict[] = [];
		for (const sample of ptys) {
			const activity = secondsOf(sample.activity);
			const before = this.#panes.get(sample.id);
			let lastOutputMs: number;
			if (before === undefined) {
				// First sight: dated by its window, never by "now" (see above).
				lastOutputMs =
					activity === undefined
						? Number.NEGATIVE_INFINITY
						: Math.min(nowMs, activity * 1000);
			} else if (
				before.screen !== sample.written ||
				before.command !== sample.command ||
				(activity !== undefined &&
					before.activity !== undefined &&
					activity > before.activity)
			) {
				lastOutputMs = nowMs;
			} else {
				lastOutputMs = before.lastOutputMs;
			}
			panes.set(sample.id, {
				command: sample.command,
				screen: sample.written,
				activity,
				lastOutputMs,
			});
			const busy =
				sample.exited === undefined &&
				!isShellCommand(sample.command, configuredShell);
			verdicts.push({
				workspaceId: sample.workspaceId,
				id: sample.id,
				running: busy && (idleMs === 0 || nowMs - lastOutputMs < idleMs),
			});
		}
		this.#panes = panes;
		return verdicts;
	}
}

/** Unix seconds, as the server said them; undefined when it said nothing. */
function secondsOf(activity: string | undefined): number | undefined {
	return activity !== undefined && /^\d+$/u.test(activity)
		? Number.parseInt(activity, 10)
		: undefined;
}
