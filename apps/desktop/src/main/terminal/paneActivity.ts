/**
 * Whether a Workspace's terminal is working, from what tmux says about its PTY.
 *
 * **The rule, whole:** a terminal is _working_ while a program runs in it
 * (`programRunning`) **and** it has written output within the last N seconds
 * (`general.terminal_idle_seconds`). Everything else is idle: the command
 * exited, or it is still there but quiet, as a `less` left open, a REPL waiting
 * for input or a build stuck on a prompt. Going quiet is treated exactly as
 * finishing (the model raises the unread mark if nobody saw it). N = 0 turns
 * the quiet rule off.
 *
 * **Output** is any of three things moving since the last round:
 *
 * - Its screen (`PtyInfo.written`): its history grew or its cursor moved. Blind
 *   to a redraw that leaves the cursor where it was (a progress bar, htop) and
 *   to scrolling once the history is full.
 * - When it last wrote (`PtyInfo.activity`), to the second, which sees the
 *   redraw the first misses.
 * - What runs in front, so a silent `sleep 60` is working for N seconds and
 *   then quiet. What a prompt runs for itself (a git status in `PS1`) stays in
 *   the shell's own process group and does not show.
 *
 * A command shorter than one round (about a second) may never be seen working,
 * and so never leaves an unread mark, which is what a person wants from `ls`.
 */

import type { PtyId, WorkspaceId } from "../../model/ids.js";
import {
	type PtyFront,
	type PtyInfo,
	hasEnded,
	isTerminal,
} from "../pty/ptyServer.js";
import type { TerminalJobs } from "./machineProcesses.js";
import { baseName } from "../../model/pathNames.js";
import type { TerminalPaneObservation } from "../../model/terminalActivity.js";

/** Besides the terminal's own. */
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

/** Without a login shell's `-` or a path. */
export function commandName(command: string): string {
	return baseName(command.trim().replace(/^-+/u, ""));
}

export function commandNameOfLine(argv: string): string {
	return commandName(argv.trim().split(/\s+/u, 1)[0]!);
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
 * The script a shell was given, by name, or for a command given it (`-c`) the
 * shell's own name; undefined for one at its prompt.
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
 * The program that runs in terminal `pty`, by name, which a close would end
 * (`docs/window-and-pages.md`, "What runs in a terminal"); undefined when
 * nothing would be lost.
 */
export function programRunning(
	pty: Pick<PtyInfo, "command" | "exited" | "shell">,
	jobs: TerminalJobs | undefined,
): Pick<PtyFront, "running" | "stopped"> {
	if (hasEnded(pty)) return {};
	const isShell = (name: string) =>
		KNOWN_SHELLS.has(name) || name === pty.shell;
	const programOf = (line = "") => {
		const name = commandNameOfLine(line);
		// The system does not know (a pane being created or torn down): not a
		// program running.
		if (name === "") return undefined;
		return isShell(name)
			? shellRuns(name, line.trim().split(/\s+/u).slice(1))
			: name;
	};
	const name = commandName(pty.command);
	const front = name !== "" && !isShell(name) ? name : programOf(jobs?.argv);
	if (front !== undefined) return { running: front };
	const waiting = programOf(jobs?.stopped);
	return waiting === undefined
		? {}
		: { running: waiting, stopped: jobs?.stopped };
}

/** `pty` with what runs in front of it (`PtyInfo.front`), for a terminal. */
export function withFront(
	pty: PtyInfo,
	jobs: TerminalJobs | undefined,
): PtyInfo {
	if (!isTerminal(pty)) return pty;
	return {
		...pty,
		front: {
			...(jobs === undefined ? {} : { argv: jobs.argv }),
			...programRunning(pty, jobs),
		},
	};
}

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
 * The output clock for the terminals of one tmux server, on which alone a PTY's
 * id is unique. It forgets a terminal the round it stops being listed.
 */
export class PaneActivityTracker {
	#panes = new Map<PtyId, Remembered>();

	observe(
		ptys: readonly PtyInfo[],
		nowMs: number,
		idleSeconds: number,
	): PaneVerdict[] {
		const idleMs = Math.max(0, idleSeconds) * 1000;
		const panes = new Map<PtyId, Remembered>();
		const verdicts: PaneVerdict[] = [];
		for (const sample of ptys) {
			const activity = secondsOf(sample.activity);
			const program = sample.front?.running;
			const before = this.#panes.get(sample.id);
			let lastOutputMs: number;
			if (before === undefined) {
				// Dated by its window, never by "now": a `less` that has sat there
				// since yesterday is quiet at once, rather than working for N seconds
				// and then raising an unread mark nobody earned.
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
				ptyId: sample.id,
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

function secondsOf(activity: string | undefined): number | undefined {
	return activity !== undefined && /^\d+$/u.test(activity)
		? Number.parseInt(activity, 10)
		: undefined;
}
