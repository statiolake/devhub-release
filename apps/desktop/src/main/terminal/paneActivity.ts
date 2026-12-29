/**
 * Whether a Workspace's terminal is working, from what tmux says about its PTY.
 *
 * Every round reads the machine's PTYs in the one PTY listing
 * (`PtyServer.list`), and keeps the terminals — the pages of a
 * Workspace's layout (`model/layoutTree.ts`), one PTY each:
 *
 * - what runs in front (`PtyInfo.front`) — the PTY's *foreground* process, by
 *   name and command line. At a prompt that is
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
 * - *Other than the shell*: `programRunning`, the rule every close asks.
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
 * A program starting (what runs in front changing) counts as output, so a
 * silent `sleep 60` is working for N seconds and then quiet. A terminal first
 * seen by this run is dated by its window's activity, not by "now": a `less`
 * that has sat there since yesterday is quiet on DevHub's first round rather
 * than working for N seconds and then raising an unread mark nobody earned.
 *
 * Commands shorter than one round (about a second) may never be seen working,
 * and so never leave an unread mark — which is what a person wants from `ls`.
 */

import type { PageId } from "../../model/pageId.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { PtyInfo, TerminalPty } from "../pty/ptyServer.js";
import type { TerminalJobs } from "./machineProcesses.js";
import { baseName } from "../../model/pathNames.js";
import type { TerminalPaneObservation } from "../../model/terminalActivity.js";

/** Shells whose prompt is "nothing running", besides the terminal's own. */
export const KNOWN_SHELLS: ReadonlySet<string> = new Set([
	"sh",
	"ash",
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
	return baseName(command.trim().replace(/^-+/u, ""));
}

/** Shell options that take the next word as their value (`-o vi`). */
const VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-o",
	"+o",
	"-O",
	"+O",
	"--rcfile",
	"--init-file",
]);

/**
 * What a shell with these arguments runs: the script it was given, by name,
 * or for a command given it (`-c`) the shell's own name; undefined for one at
 * its prompt.
 */
function shellRuns(shell: string, words: readonly string[]) {
	for (let at = 0; at < words.length; at += 1) {
		const word = words[at] ?? "";
		if (VALUE_OPTIONS.has(word)) at += 1;
		else if (/^-[A-Za-z]*c[A-Za-z]*$/u.test(word)) return shell;
		else if (!/^[-+]/u.test(word)) return commandName(word);
	}
	return undefined;
}

/**
 * The program that runs in terminal `pty`, by name: the one rule for what a
 * close would end, whichever close asks (a pane's by hand, a Workspace's,
 * DevHub's own closers). However quiet it is, it is there. Undefined: nothing
 * would be lost, the program has ended or a shell is at its prompt. Which
 * shell does not matter, nor what started it: the terminal's own, one inside
 * another, a container's. A shell running a script or a command (`argv`, the
 * command line in front) is that script, not a prompt. Behind a prompt a job
 * Ctrl-Z stopped is one too (a suspended `vim` holds what was typed in it),
 * said as `stopped`; one that runs on in the background is not: a prompt's own
 * helpers do.
 */
export function programRunning(
	pty: Pick<PtyInfo, "command" | "exited" | "shell">,
	jobs: TerminalJobs | undefined,
): { readonly running?: string; readonly stopped?: string } {
	if (pty.exited !== undefined) return {};
	const isShell = (name: string) =>
		KNOWN_SHELLS.has(name) || name === pty.shell;
	const programOf = (line = "") => {
		const [file = "", ...words] = line.trim().split(/\s+/u);
		const name = commandName(file);
		// An empty name is the system not knowing (a pane being created or
		// torn down); not knowing is not a program running.
		if (name === "") return undefined;
		return isShell(name) ? shellRuns(name, words) : name;
	};
	const name = commandName(pty.command);
	const front = name !== "" && !isShell(name) ? name : programOf(jobs?.argv);
	if (front !== undefined) return { running: front };
	const waiting = programOf(jobs?.stopped);
	return waiting === undefined
		? {}
		: { running: waiting, stopped: jobs?.stopped };
}

/** One terminal's verdict for the model (`model/terminalActivity.ts`). */
export interface PaneVerdict extends TerminalPaneObservation {
	readonly workspaceId: WorkspaceId | undefined;
}

interface Remembered {
	readonly program: string | undefined;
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
	#panes = new Map<PageId, Remembered>();

	/** `ptys`: the machine's terminals, listed with what runs in front. */
	observe(
		ptys: readonly TerminalPty[],
		nowMs: number,
		idleSeconds: number,
	): PaneVerdict[] {
		const idleMs = Math.max(0, idleSeconds) * 1000;
		const panes = new Map<PageId, Remembered>();
		const verdicts: PaneVerdict[] = [];
		for (const sample of ptys) {
			const activity = secondsOf(sample.activity);
			const program = sample.front?.running;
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
				before.program !== program ||
				(activity !== undefined &&
					before.activity !== undefined &&
					activity > before.activity)
			) {
				lastOutputMs = nowMs;
			} else {
				lastOutputMs = before.lastOutputMs;
			}
			panes.set(sample.id, {
				program,
				screen: sample.written,
				activity,
				lastOutputMs,
			});
			verdicts.push({
				workspaceId: sample.workspaceId,
				id: sample.id,
				running:
					program !== undefined &&
					sample.front?.stopped === undefined &&
					(idleMs === 0 || nowMs - lastOutputMs < idleMs),
				...(program === undefined ? {} : { program }),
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
