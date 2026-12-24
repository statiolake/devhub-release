/**
 * How a PTY is a tmux window: the options that mark it, the session every
 * one of them is in, and what a listing of them says.
 */

import type { PtyInfo, PtySpec } from "../pty/ptyServer.js";
import {
	type ContainerTerminal,
	readContainerTerminal,
} from "./containerTerminal.js";
import type { TerminalJobs } from "./machineProcesses.js";
import {
	PTY_SESSION_TARGET,
	PTY_OPTION,
	PTY_DEAD,
	PTY_DIED_MESSAGE,
	PTY_END,
	PTY_FACTS,
	ptyEnd,
	PTY_WRITTEN,
	PTY_BELL_MESSAGE,
} from "../pty/tmux/names.js";
import { FIELD_SEPARATOR, RECORD_SEPARATOR, shapeFailure } from "./command.js";
import {
	CONTEXT_OPTION,
	PTY_CONTEXT,
	WORKSPACE_ID_OPTION,
	GLOBAL_ID,
	ROOT_OPTION,
	AGENT_ID_OPTION,
	NO_AGENT,
} from "./tmuxSessions.js";
import { STARTING_SECONDS } from "../../model/paneCommands.js";
import { isCanonicalUuid } from "../../model/ids.js";
import { isPageId } from "../../model/pageId.js";

/**
 * A PTY window's marks, window options: DevHub's id for it, the DevHub that
 * made it, its Workspace, and what it is. Their own names, never a
 * session's: a format reads an option from the pane, then the window, then
 * the session, so a window without one of the session's markers would read
 * the session's as its own.
 */
export const PTY_OWNER_OPTION = "@devhub-pty-owner";
const PTY_WORKSPACE_OPTION = "@devhub-pty-workspace";
export const PTY_KIND_OPTION = "@devhub-pty-kind";

/**
 * Where a terminal pane was laid out before it moved into `devhub-pty`
 * (`olderSessions.ts`): its tab and that tab's tree, for the layout to
 * take it back as it was (`AdoptedTab`, `readAdoptedTab`).
 */
export const PTY_FROM_OPTION = "@devhub-pty-from";

/**
 * A terminal's PTY started as the person's shell (no command given, or a pane
 * adopted from before step 3, which was one): the shell they named
 * (`terminal.shell`), or `LOGIN_SHELL`. It is what runs in front while
 * nothing else does (`PtyInfo.shell`).
 */
export const PTY_SHELL_OPTION = "@devhub-pty-shell";
/** `PTY_SHELL_OPTION` for the shell the server gives a pane, its `default-shell`. */
export const LOGIN_SHELL = "1";

/**
 * A terminal's PTY whose shell runs in its Workspace's container
 * (`PtySpec.context`, as `containerTerminalText` writes it): written when it
 * is made, and all a DevHub started later has to ask that container by.
 * Absent: the machine's.
 */
export const PTY_CONTEXT_OPTION = "@devhub-pty-context";

/**
 * The kinds of PTY: an Agent's CLI or GUI host, each a window of
 * `devhub-pty`; or a Workspace terminal's pane, which until DevHub lays its
 * terminals out itself (`docs/decisions/layout.md`, step 3) is a pane of
 * the Workspace's own session, marked where it is (`ptyMarkTerminal`).
 */
export type PtyWindowKind = "agent" | "agent-host" | "terminal";

/**
 * DevHub's ids: an Agent's uuid, or a terminal's page id (`r…`, what
 * `pane list` shows); either is a window name and a target word as it is.
 */
export function isPtyWindowId(id: string): boolean {
	return isCanonicalUuid(id) || isPageId(id);
}

/** A PTY window as a target: exactly that name, in exactly that session. */
export function ptyWindowTarget(id: string): string {
	return `${PTY_SESSION_TARGET}=${id}`;
}

/** A PTY to start (`PtySpec`), as its window is marked: whose it is by kind alone. */
export type PtyWindowSpec = Omit<PtySpec, "owner"> & {
	readonly kind: PtyWindowKind;
};

/** One PTY window as a listing reads it. */
export interface PtyWindow
	extends Omit<PtyInfo, "front" | "adopted" | "shell"> {
	/** tmux's pane id (`%N`): a target for a command, never shown. */
	readonly pane: string;
	/** Undefined: from before owners. */
	readonly owner: string | undefined;
	/** What it runs, for a terminal's PTY when the listing asked and `ps` said. */
	readonly jobs?: TerminalJobs;
	/** Where it was laid out before step 3 (`PTY_FROM_OPTION`), as written. */
	readonly from?: string;
	/** The person's shell, for a PTY started as it (`PTY_SHELL_OPTION`). */
	readonly shell?: string;
	/**
	 * What its container is asked by, where `context` says it has one. Absent
	 * there: the window does not say, and what it runs is its `docker exec`.
	 */
	readonly container?: ContainerTerminal;
}

const PTY_WINDOW_RECORD = "pty";

const PTY_WINDOW_FIELDS = [
	PTY_WINDOW_RECORD,
	`#{${PTY_OPTION}}`,
	"#{pane_id}",
	`#{${PTY_OWNER_OPTION}}`,
	`#{${PTY_WORKSPACE_OPTION}}`,
	`#{${PTY_KIND_OPTION}}`,
	"#{pane_pid}",
	"#{window_width}",
	"#{window_height}",
	"#{window_activity}",
	PTY_DEAD,
	...PTY_END,
	PTY_FACTS.command,
	PTY_FACTS.cwd,
	`#{${PTY_FROM_OPTION}}`,
	// The person's shell, for a PTY started as it: the login shell is the
	// server's own `default-shell`, which tmux gives the pane as SHELL.
	`#{?#{==:#{${PTY_SHELL_OPTION}},${LOGIN_SHELL}},#{default-shell},#{${PTY_SHELL_OPTION}}}`,
	"#{pane_tty}",
	PTY_WRITTEN,
	`#{${PTY_CONTEXT_OPTION}}`,
	// Last: the one a program writes.
	PTY_FACTS.title,
];

export const PTY_WINDOW_FORMAT =
	PTY_WINDOW_FIELDS.join(FIELD_SEPARATOR) + RECORD_SEPARATOR;

/** Every pane that carries DevHub's id for it: a window's, or its own. */
export const PTY_MARKED_FILTER = `#{!=:#{${PTY_OPTION}},}`;

/** The tmux command that sets one option of a window. */
export function setWindowOption(
	target: string,
	option: string,
	value: string,
): string[] {
	return ["set-option", "-w", "-t", target, option, value];
}

/**
 * The marks a PTY window is given, as commands to follow the one that made
 * it in the same queue. No owner (`undefined`) is a window from before
 * owners, moved as it was found.
 */
export function ptyWindowMarks(
	target: string,
	marks: {
		readonly id: string;
		readonly owner: string | undefined;
		readonly workspaceId: string;
		readonly kind: PtyWindowKind;
	},
): string[] {
	return [
		[PTY_OPTION, marks.id],
		...(marks.owner === undefined ? [] : [[PTY_OWNER_OPTION, marks.owner]]),
		[PTY_WORKSPACE_OPTION, marks.workspaceId],
		[PTY_KIND_OPTION, marks.kind],
		["allow-rename", "off"],
		["automatic-rename", "off"],
	]
		.flatMap(([option, value]) => [
			";",
			...setWindowOption(target, option ?? "", value ?? ""),
		])
		.concat([
			// The hook that says a kept PTY's end the moment it comes
			// (`machineStream.ts` reads it as `%message`): `pane-died` is a
			// window's hook, so each window is given it (a session's
			// `set-hook` sets it on one window only).
			";",
			"set-hook",
			"-w",
			"-t",
			target,
			"pane-died",
			`display-message "${PTY_DIED_MESSAGE} #{${PTY_OPTION}} ${PTY_END.join(" ")}"`,
		]);
}

/**
 * A window that stays when its program ends (`failed`: unless it ended with
 * 0). tmux writes nothing under its screen, which stays what the program
 * wrote (`term run` reads it as the output): how it ended is read from the
 * PTY, and drawn by each view (`pty/tmux/restore.ts`).
 */
export function remainOnExit(
	target: string,
	when: "on" | "failed" = "on",
): string[] {
	return [
		";",
		...setWindowOption(target, "remain-on-exit", when),
		...[";", "set-option", "-p", "-t", target],
		...["remain-on-exit-format", ""],
	];
}

/**
 * A terminal whose program ends at once (a command that is not there, a
 * shell its own settings end) stays, with what it wrote and how it ended: a
 * pane that opens and is gone says neither. One that ends later goes with
 * its program. tmux keeps both by itself, whether or not a DevHub is there:
 * the window is made to stay, and is no longer once it has started, which
 * leaves one that has ended by then where it is.
 *
 * A `shell`, a terminal opened with no program of its own, that ends with 0
 * goes however soon: the person ended it (Ctrl-D right after opening).
 *
 * `-b`, so the making does not wait for it. By the window's own id, taken
 * now, and quietly (`-q`): the window may be gone by then.
 */
export function keptWhileStarting(target: string, shell: boolean): string[] {
	return [
		...remainOnExit(target, shell ? "failed" : "on"),
		...[";", "run-shell", "-b", "-t", target],
		...["-d", String(STARTING_SECONDS), "-C"],
		"set-option -wuq -t #{window_id} remain-on-exit",
	];
}

/**
 * The session's own options, set by the queue that makes it: its marker
 * tuple (the server's, as Scratch's), `window-size manual` (a window is the
 * size DevHub gives it), no status line (nothing draws tmux's), and the hook
 * that says a bell (`machineStream.ts` reads it as `%message`); a window's
 * end is its own hook (`ptyWindowMarks`).
 */
export function ptySessionSetup(home: string): string[] {
	const options: [string, string][] = [
		[CONTEXT_OPTION, PTY_CONTEXT],
		[WORKSPACE_ID_OPTION, GLOBAL_ID],
		[ROOT_OPTION, home],
		[AGENT_ID_OPTION, NO_AGENT],
		["window-size", "manual"],
		["status", "off"],
	];
	return [
		...options.flatMap(([option, value]) => [
			";",
			"set-option",
			"-t",
			PTY_SESSION_TARGET,
			option,
			value,
		]),
		";",
		"set-hook",
		"-t",
		PTY_SESSION_TARGET,
		"alert-bell",
		`display-message "${PTY_BELL_MESSAGE} #{${PTY_OPTION}}"`,
	];
}

export function ptyWindowsFrom(records: readonly string[]): PtyWindow[] {
	const windows: PtyWindow[] = [];
	for (const record of records) {
		const fields = record.split(FIELD_SEPARATOR);
		if (fields[0] !== PTY_WINDOW_RECORD) {
			throw shapeFailure("a record from a listing DevHub did not ask for");
		}
		if (fields.length < PTY_WINDOW_FIELDS.length) {
			throw shapeFailure("a record of the wrong width");
		}
		const id = fields[1] ?? "";
		// A window with no id of DevHub's is not one DevHub made: nothing
		// here acts on it (the sweep says it).
		if (!isPtyWindowId(id)) continue;
		const kind =
			fields[5] === "agent-host" || fields[5] === "terminal"
				? fields[5]
				: "agent";
		const dead = fields[10] === "1";
		const container = readContainerTerminal(fields[19] ?? "");
		windows.push({
			id,
			pane: fields[2] ?? "",
			owner:
				fields[3] === undefined || fields[3] === "" ? undefined : fields[3],
			workspaceId: fields[4] ?? "",
			kind,
			pid: Number(fields[6]) || 0,
			cols: Number(fields[7]) || 0,
			rows: Number(fields[8]) || 0,
			activity: fields[9] === "" ? undefined : fields[9],
			...(dead ? { exited: ptyEnd(fields[11], fields[12]) } : {}),
			command: fields[13] ?? "",
			cwd: fields[14] ?? "",
			...(fields[15] === undefined || fields[15] === ""
				? {}
				: { from: fields[15] }),
			...(fields[16] === undefined || fields[16] === ""
				? {}
				: { shell: fields[16] }),
			tty: fields[17] ?? "",
			written: fields[18] ?? "",
			...(fields[19] === undefined || fields[19] === ""
				? {}
				: { context: "container" as const, container }),
			title: fields.slice(20).join(FIELD_SEPARATOR),
		});
	}
	const ids = new Set<string>();
	for (const window of windows) {
		if (ids.has(window.id))
			throw shapeFailure(`two PTY windows carrying one id (${window.id})`);
		ids.add(window.id);
	}
	return windows;
}
