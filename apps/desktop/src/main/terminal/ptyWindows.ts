/** How a PTY is a tmux window. */

import {
	type AgentId,
	type PtyId,
	readId,
	type WorkspaceId,
} from "../../model/ids.js";
import { OLDER_MARK, type PtyInfo, type PtyOwner } from "../pty/ptyServer.js";
import {
	type ContainerTerminal,
	readContainerTerminal,
} from "./containerTerminal.js";
import type { TerminalJobs } from "./machineProcesses.js";
import {
	PTY_SESSION,
	PTY_SESSION_TARGET,
	PTY_OPTION,
	ptyPanes,
	PTY_DEAD,
	PTY_DIED_MESSAGE,
	PTY_END,
	PTY_FACTS,
	ptyEnd,
	PTY_WRITTEN,
	PTY_BELL_MESSAGE,
} from "../pty/tmux/names.js";
import {
	FIELD_SEPARATOR,
	RECORD_SEPARATOR,
	NOT_ASKED_FOR,
	WRONG_WIDTH,
} from "./command.js";
import {
	CONTEXT_OPTION,
	PTY_CONTEXT,
	WORKSPACE_ID_OPTION,
	GLOBAL_ID,
	ROOT_OPTION,
	AGENT_ID_OPTION,
	markerValue,
	NO_AGENT_MARK,
} from "./tmuxSessions.js";
import { STARTING_SECONDS } from "../../model/paneCommands.js";

/**
 * A PTY window's marks, window options. Their names are never a session's
 * marker's: a format reads an option from the pane, then the window, then the
 * session, so a window without one of them would read the session's as its own.
 */
export const PTY_OWNER_OPTION = "@devhub-pty-owner";
const PTY_WORKSPACE_OPTION = "@devhub-pty-workspace";
export const PTY_KIND_OPTION = "@devhub-pty-kind";
/** The Agent whose it is, by id. */
const PTY_AGENT_OPTION = "@devhub-pty-agent";

/**
 * Where a terminal pane was laid out before it moved into `devhub-pty`
 * (`AdoptedTab`).
 */
export const PTY_FROM_OPTION = "@devhub-pty-from";

/**
 * A terminal's PTY started as the person's shell (no command given, or a pane
 * adopted from before step 3, which was one): the shell they named
 * (`terminal.shell`), or `LOGIN_SHELL`.
 */
export const PTY_SHELL_OPTION = "@devhub-pty-shell";
/** The shell the server gives a pane, its `default-shell`. */
export const LOGIN_SHELL = "1";

/**
 * A terminal's PTY whose shell runs in its Workspace's container, as
 * `containerTerminalText` writes it. Absent: the machine's.
 */
export const PTY_CONTEXT_OPTION = "@devhub-pty-context";

/** Exactly that name, in exactly that session. */
export function ptyWindowTarget(id: PtyId): string {
	return `${PTY_SESSION_TARGET}=${id}`;
}

export interface PtyWindow
	extends Omit<PtyInfo, "front" | "adopted" | "shell"> {
	/** tmux's pane id (`%N`): a target for a command, never shown. */
	readonly pane: string;
	/** Which DevHub's (`DevhubOwner`); undefined: from before that was marked. */
	readonly devhub: string | undefined;
	/** When the listing asked and `ps` said. */
	readonly jobs?: TerminalJobs;
	/** `PTY_FROM_OPTION`, as written. */
	readonly from?: string;
	readonly shell?: string;
	/**
	 * Absent though `context` says it has one: the window does not say, and what
	 * it runs is its `docker exec`.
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
	`#{${PTY_AGENT_OPTION}}`,
	"#{pane_pid}",
	"#{window_width}",
	"#{window_height}",
	"#{window_activity}",
	PTY_DEAD,
	...PTY_END,
	PTY_FACTS.command,
	PTY_FACTS.cwd,
	`#{${PTY_FROM_OPTION}}`,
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

export function setWindowOption(
	target: string,
	option: string,
	value: string,
): string[] {
	return ["set-option", "-w", "-t", target, option, value];
}

/**
 * Commands to follow the one that made the window in the same queue. No `devhub`
 * is a window from before that was marked, moved as it was found.
 */
export function ptyWindowMarks(
	target: string,
	marks: Pick<PtyWindow, "id" | "devhub" | "workspaceId" | "owner">,
): string[] {
	return [
		[PTY_OPTION, marks.id],
		...(marks.devhub === undefined ? [] : [[PTY_OWNER_OPTION, marks.devhub]]),
		[PTY_WORKSPACE_OPTION, marks.workspaceId ?? ""],
		[PTY_KIND_OPTION, marks.owner.kind],
		...(marks.owner.kind === "terminal"
			? []
			: [[PTY_AGENT_OPTION, marks.owner.agentId]]),
		["allow-rename", "off"],
		["automatic-rename", "off"],
	]
		.flatMap(([option, value]) => [
			";",
			...setWindowOption(target, option ?? "", value ?? ""),
		])
		.concat([
			// Says a kept PTY's end the moment it comes (`machineStream.ts` reads it
			// as `%message`). `pane-died` is a window's hook: a session's `set-hook`
			// sets it on one window only.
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
 * A window that stays when its program ends (`failed`: unless it ended with 0).
 * tmux writes nothing under its screen, which stays what the program wrote
 * (`term run` reads it as the output).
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
 * The session's own options, set by the queue that makes it. `alert-bell` says
 * a bell, which `machineStream.ts` reads as `%message`. `session-renamed` gives
 * it its name back at once, whichever client renamed it and whether or not a
 * DevHub runs: by its name it is found, and made where there is none.
 */
export function ptySessionSetup(home: string): string[] {
	const options: [string, string][] = [
		[CONTEXT_OPTION, PTY_CONTEXT],
		[WORKSPACE_ID_OPTION, GLOBAL_ID],
		[ROOT_OPTION, home],
		[AGENT_ID_OPTION, NO_AGENT_MARK],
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
		";",
		"set-hook",
		"-t",
		PTY_SESSION_TARGET,
		"session-renamed",
		`rename-session ${PTY_SESSION}`,
	];
}

/** Marked again as it is taken in (`olderSessions.ts`). */
export interface OlderMark
	extends Pick<PtyWindow, "pane" | "devhub" | "workspaceId"> {
	readonly mark: string;
}

export interface PtyListing {
	readonly windows: readonly PtyWindow[];
	/** Those an earlier DevHub marked with an id of another form. */
	readonly older: readonly OlderMark[];
	/** Of each record that did not read, which rule it broke. */
	readonly unread: readonly string[];
}

/** Beside `WRONG_WIDTH`: which rule a record broke. */
const NO_AGENT = "an Agent's PTY that names no Agent";

/**
 * An earlier DevHub marked an Agent's PTY with the Agent's id itself, and wrote
 * no `PTY_AGENT_OPTION`.
 */
function ownerSaid(
	kind: string | undefined,
	agent: string | undefined,
	mark: string,
): PtyOwner | undefined {
	if (kind === "terminal") return { kind };
	const agentId = readId<AgentId>(markerValue(agent) ?? mark);
	return agentId === undefined
		? undefined
		: { kind: kind === "agent-host" ? kind : "agent", agentId };
}

/**
 * Each record is read for itself: one that does not read is left out and named
 * in `unread`, and never keeps the others from being listed.
 */
export function ptyWindowsFrom(records: readonly string[]): PtyListing {
	const windows: PtyWindow[] = [];
	const older: OlderMark[] = [];
	const unread: string[] = [];
	for (const record of records) {
		const fields = record.split(FIELD_SEPARATOR);
		if (fields[0] !== PTY_WINDOW_RECORD) {
			unread.push(NOT_ASKED_FOR);
			continue;
		}
		if (fields.length < PTY_WINDOW_FIELDS.length) {
			unread.push(WRONG_WIDTH);
			continue;
		}
		const mark = fields[1] ?? "";
		const window = {
			pane: fields[2] ?? "",
			devhub: markerValue(fields[3]),
			workspaceId: readId<WorkspaceId>(fields[4]),
		};
		const id = readId<PtyId>(mark);
		if (id === undefined) {
			if (OLDER_MARK.test(mark) && fields[5] === "terminal")
				older.push({ ...window, mark });
			// Not one DevHub made: nothing here acts on it.
			continue;
		}
		const owner = ownerSaid(fields[5], fields[6], mark);
		if (owner === undefined) {
			unread.push(NO_AGENT);
			continue;
		}
		const dead = fields[11] === "1";
		const pid = Number(fields[7]);
		const from = markerValue(fields[16]);
		const shell = markerValue(fields[17]);
		const container = readContainerTerminal(fields[20] ?? "");
		windows.push({
			id,
			...window,
			owner,
			...(!dead && pid > 0 ? { pid } : {}),
			cols: Number(fields[8]) || 0,
			rows: Number(fields[9]) || 0,
			activity: markerValue(fields[10]),
			...(dead ? { exited: ptyEnd(fields[12], fields[13]) } : {}),
			command: fields[14] ?? "",
			cwd: fields[15] ?? "",
			...(from === undefined ? {} : { from }),
			...(shell === undefined ? {} : { shell }),
			tty: fields[18] ?? "",
			written: fields[19] ?? "",
			...(markerValue(fields[20]) === undefined
				? {}
				: { context: "container" as const, container }),
			title: fields.slice(21).join(FIELD_SEPARATOR),
		});
	}
	return {
		windows: ptyPanes(windows, ({ pane }) => Number(pane.slice(1))),
		older,
		unread,
	};
}
