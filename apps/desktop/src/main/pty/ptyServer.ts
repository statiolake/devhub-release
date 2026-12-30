/**
 * The PTY server: the one port through which DevHub starts, reads, types into,
 * signals, sizes and ends every program it keeps running in a terminal
 * (`docs/terminal-mode.md`). Nothing above it knows what
 * holds the PTYs, today tmux (`tmux/`): callers name a PTY by DevHub's own id
 * for it and never see a session, a socket, a window or a pane.
 *
 * One server per machine: a PTY runs where its Workspace is. Two halves of one
 * port, because two processes use it: `PtyServer`, the commands, is main's;
 * `PtyStream` is the pty host's, where the views and their engines are, so a
 * key reaches its program without a round trip through main.
 */

import type { ProgramEnded } from "../../model/endedWords.js";
import type { AgentId, PtyId, WorkspaceId } from "../../model/ids.js";
import type { GridSize } from "../../model/geometry.js";
import type { PageFacts } from "../../model/pageLabel.js";
import type { LayoutTab } from "../../model/layoutShape.js";
import type { PageOf } from "../../model/page.js";
import type {
	AgentSessionCommand,
	CancellationToken,
} from "../terminal/ports.js";
import type { ContainerTerminal } from "../terminal/containerTerminal.js";
import type { Key } from "../../model/vimKeys.js";
import type { TextRange, PaneSignal } from "../../model/paneCommands.js";

/** As DevHub named a terminal before its ids were UUIDs. */
export const OLDER_MARK = /^r[0-9a-z]+$/u;

export type PtyOwner =
	/** A terminal Agent's CLI, viewed as the Agent. */
	| { readonly kind: "agent"; readonly agentId: AgentId }
	/** A GUI Agent's host: its protocol runs over pipes, nothing views it. */
	| { readonly kind: "agent-host"; readonly agentId: AgentId }
	/** A terminal's: a page of its Workspace shows it. */
	| { readonly kind: "terminal" };

export interface PtySpec {
	readonly id: PtyId;
	/** An Agent has one at a time. */
	readonly owner: PtyOwner;
	readonly workspaceId: WorkspaceId;
	/** On the PTY's machine: its first directory. */
	readonly root: string;
	/** Absent: the login shell. */
	readonly command?: AgentSessionCommand;
	/** Variables for the login shell, where there is no `command` (which has its own). */
	readonly env?: Readonly<Record<string, string>>;
	/** Cells; absent, the server's default (80 × 24) until a view sizes it. */
	readonly size?: GridSize;
	/**
	 * Keep it after its program ends, its screen and how it ended readable
	 * (`PtyInfo.exited`) until it is killed. Without, it goes with its
	 * program, which is an Agent's row going the moment its CLI does.
	 */
	readonly keepAfterExit: boolean;
	/**
	 * Its title until its program sets one (an extension's command, the
	 * container's terminal); absent, none: an Agent's empty title is one
	 * that has not spoken.
	 */
	readonly title?: string;
	/**
	 * The Workspace's container, for a terminal whose shell runs in it. Kept with
	 * the PTY, so what runs in it can be asked, and a terminal opened from it
	 * starts there too.
	 */
	readonly context?: ContainerTerminal;
}

export interface PtyWatch {
	readonly snapshot: PtySnapshot;
	dispose(): void;
}

/**
 * Where a terminal pane was laid out before it was a PTY of this server (a
 * `ws-` session's window, `docs/terminal-mode.md`): one tab of the
 * terminal it came from.
 */
export interface AdoptedTab {
	readonly tab: LayoutTab;
	/** Those `tab` holds. */
	readonly pages: readonly PageOf<"terminal">[];
	/** Which terminal it came from: tabs of one group are one Workspace's. */
	readonly group: string;
	/** Its tab's place among the group's, from 0. */
	readonly order: number;
	/** The one on screen. */
	readonly active: boolean;
}

/** In its container, where it is one's. */
export interface PtyFront {
	/** When the system said. */
	readonly argv?: string;
	/**
	 * What a close would end (`terminal/paneActivity.ts`, `programRunning`).
	 * Absent: nothing, a shell at its prompt or an ended program.
	 */
	readonly running?: string;
	/**
	 * The command line of `running`, when that is a job Ctrl-Z stopped behind
	 * the prompt and not what is in front.
	 */
	readonly stopped?: string;
}

export function isTerminal(pty: Pick<PtyInfo, "owner">): boolean {
	return pty.owner.kind === "terminal";
}

export function isTerminalOf(
	pty: Pick<PtyInfo, "owner" | "workspaceId">,
	workspaceId: WorkspaceId,
): boolean {
	return isTerminal(pty) && pty.workspaceId === workspaceId;
}

/** The Agent whose it is, if one's. */
export function agentOfPty({
	owner,
}: Pick<PtyInfo, "owner">): AgentId | undefined {
	return owner.kind === "terminal" ? undefined : owner.agentId;
}

export function hasEnded(pty: Pick<PtyInfo, "exited">): boolean {
	return pty.exited !== undefined;
}

export interface PtyInfo extends PageFacts, GridSize {
	readonly id: PtyId;
	readonly owner: PtyOwner;
	/** Undefined: what the server wrote of it names none. */
	readonly workspaceId: WorkspaceId | undefined;
	/** The process its program runs as; absent once that has ended (one kept after it), or where the server names none. */
	readonly pid?: number;
	/**
	 * When its program last wrote, to the second; undefined when the server
	 * did not say, which a reader must take as "it may have".
	 */
	readonly activity: string | undefined;
	/**
	 * A mark of its screen that moves when its program writes (where its
	 * cursor and its history are): with `activity`, what says it is working
	 * (`terminal/paneActivity.ts`). Opaque; only compared.
	 */
	readonly written: string;
	/**
	 * Its terminal, as its machine names it (`/dev/pts/3`): what a program
	 * in it has as its controlling terminal, which is how a `devhub` run in
	 * it is known to be there (`self`).
	 */
	readonly tty: string;
	/** A terminal's, when the listing asked for it (`PtyServer.list`). */
	readonly front?: PtyFront;
	/** Present once its program has ended (one kept after it, or a terminal's that ended at once). */
	readonly exited?: ProgramEnded;
	/** Of a terminal started as the person's shell: that shell's name (`zsh`). */
	readonly shell?: string;
	/** Of a terminal pane from before step 3. */
	readonly adopted?: AdoptedTab;
	/** Its shell runs in its Workspace's container. */
	readonly context?: "container";
}

export interface PtyText {
	readonly screen: string;
	readonly title: string;
}

/**
 * What a program that looks at the server has in its argv, `processes` among
 * them: how a Task Manager reading knows it for one of DevHub's own that has
 * gone by the time it is drawn (`shell/taskManagerReading.ts`).
 */
export const SERVER_LOOK_RECORD = "server-look";

/**
 * What the Task Manager attributes every process by
 * (`diagnostics/taskTree.ts`).
 */
export interface PtyProcesses {
	/** The server; undefined when none runs. */
	readonly server: number | undefined;
	/** Its clients: DevHub's machine streams, an older build's views. */
	readonly clients: readonly number[];
	readonly ptys: readonly PtyInfo[];
}

/**
 * What is written to a PTY, said by what it is rather than as bytes: the
 * server is the terminal its program talks to and knows its modes (how it
 * reads its cursor keys, whether it asked for bracketed paste), so it is
 * the server that encodes. Text is typed as it reads (no key in it is
 * interpreted); keys by name (`<CR>`, `<C-c>`); a paste bracketed when the
 * program asked for it; bytes exactly (a mouse report, which the view
 * writes by its engine's modes: `ptyHost/mouseReport.ts`).
 */
export type PtyInput =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "keys"; readonly keys: readonly Key[] }
	| { readonly kind: "paste"; readonly text: string }
	| { readonly kind: "bytes"; readonly bytes: Uint8Array };

/**
 * A PTY's whole state as bytes a fresh engine is fed to show it exactly: its
 * history, its screen, the cursor and the modes its program set.
 */
export interface PtySnapshot extends GridSize {
	readonly vt: Uint8Array;
	readonly alternate: boolean;
	/** Lines of history in `vt`, above the screen: all the PTY has. */
	readonly history: number;
	/** The most it keeps: what an engine fed from here keeps. */
	readonly historyLimit: number;
	/** Read with the screen. */
	readonly facts: PageFacts;
}

export interface PtyServer {
	/**
	 * Start one; resolves once it runs. A start that throws left nothing
	 * running: the PTY was made whole, or not at all. One of that id already
	 * there is a conflict, never adopted.
	 */
	spawn(spec: PtySpec, cancel?: CancellationToken): Promise<void>;
	/**
	 * Run its command again in the same PTY (Restart Session): it stays
	 * listed throughout, under the same id.
	 */
	respawn(spec: PtySpec, cancel?: CancellationToken): Promise<void>;
	/**
	 * Every PTY of this DevHub's on the machine, from one moment. One look is
	 * one round trip, which over SSH is what a reconcile round costs.
	 * What runs in front of a terminal (`PtyInfo.front`) only with `front`:
	 * reading it runs processes on the machine, and only what a pane says it
	 * runs and what a close would end need it.
	 */
	list(
		cancel?: CancellationToken,
		front?: boolean,
	): Promise<readonly PtyInfo[]>;
	processes(cancel?: CancellationToken): Promise<PtyProcesses>;
	resize(id: PtyId, size: GridSize, cancel?: CancellationToken): Promise<void>;
	input(id: PtyId, input: PtyInput, cancel?: CancellationToken): Promise<void>;
	/** To its foreground process group. */
	signal(
		id: PtyId,
		signal: PaneSignal,
		cancel?: CancellationToken,
	): Promise<void>;
	/**
	 * End it, and what its program started. One already gone is not a
	 * failure; one by that id that is not this DevHub's throws.
	 */
	kill(id: PtyId, cancel?: CancellationToken): Promise<void>;
	snapshot(id: PtyId, cancel?: CancellationToken): Promise<PtySnapshot>;
	/**
	 * Its text, wrapped lines joined: the screen, the last `lines`, or all
	 * it has; `styled` keeps the escape sequences that draw its colours.
	 */
	text(
		id: PtyId,
		range: TextRange,
		styled?: boolean,
		cancel?: CancellationToken,
	): Promise<PtyText>;
}

export type PtyEvent =
	| { readonly kind: "output"; readonly id: PtyId; readonly bytes: Uint8Array }
	| { readonly kind: "exited"; readonly id: PtyId; readonly exit: ProgramEnded }
	/** Its title, the program in front or its folder changed: all three, now. */
	| {
			readonly kind: "changed";
			readonly id: PtyId;
			readonly facts: PageFacts;
	  }
	| { readonly kind: "bell"; readonly id: PtyId }
	/**
	 * It wrote: its window's activity or its screen's place moved. Said at
	 * most once a second (tmux reads a subscription once a second).
	 */
	| { readonly kind: "wrote"; readonly id: PtyId }
	/** A PTY the stream had not seen is there (a window was added). */
	| { readonly kind: "placed"; readonly id: PtyId }
	| { readonly kind: "clipboard"; readonly text: string }
	/**
	 * Output for it was dropped (it wrote faster than it was read): take a
	 * snapshot, nothing after this event joins what came before it.
	 */
	| { readonly kind: "resync"; readonly id: PtyId };

/**
 * The stream half: one machine's PTYs as they run, in the pty host. A
 * view watches one PTY: `watch` answers with its snapshot and then its
 * events, with nothing lost or doubled between the two.
 */
export interface PtyStream {
	watch(id: PtyId, on: (event: PtyEvent) => void): Promise<PtyWatch>;
	/** Every PTY's exits, titles, bells and clipboard (no output). */
	subscribe(on: (event: PtyEvent) => void): { dispose(): void };
	/**
	 * Written in the order it is called. Settles once the machine took it,
	 * and rejects with why it did not; what is typed to a PTY that ended has
	 * nobody to reach, and settles.
	 */
	input(id: PtyId, input: PtyInput): Promise<void>;
	/** Settles once the PTY has its new size (and its program was told). */
	resize(id: PtyId, size: GridSize): Promise<void>;
}
