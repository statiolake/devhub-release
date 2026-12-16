/**
 * The PTY server: the one port through which DevHub starts, reads, types
 * into, signals, sizes and ends every program it keeps running in a
 * terminal (`docs/decisions/layout.md`, record 1, step 2). Nothing above it
 * knows what holds the PTYs — today tmux (`tmux/`), which no file outside
 * `tmux/` and the runtime it drives may import or start
 * (`boundary.test.ts`). Callers name a PTY by DevHub's own id for it and
 * never see a session, a socket, a window or a pane.
 *
 * One server per machine: a PTY runs where its Workspace is. Two halves of
 * one port, because two processes use it:
 *
 * - `PtyServer`, the commands (`spawn` … `text`): main's, a tmux client per
 *   call on the machine's socket.
 * - `PtyStream`, the stream (`subscribe`, and input and sizes on the same
 *   channel): the pty host's, where the views and their engines are — one
 *   control client per machine (`tmux/machineStream.ts`) carrying every
 *   PTY's output, so a key reaches its program without a round trip
 *   through main.
 */

import type { PageFacts } from "../../model/pageLabel.js";
import type { LayoutNode } from "../../model/layoutTree.js";
import type {
	AgentSessionCommand,
	CancellationToken,
} from "../terminal/ports.js";
import type { KeyStroke } from "../pane/ports.js";

/** Whose a PTY is: what DevHub's model accounts for it by. */
export type PtyOwner =
	/** A terminal Agent's CLI, viewed as the Agent. */
	| { readonly kind: "agent"; readonly agentId: string }
	/** A GUI Agent's host: its protocol runs over pipes, nothing views it. */
	| { readonly kind: "agent-host"; readonly agentId: string }
	/**
	 * A terminal pane of a Workspace's layout (`model/layoutTree.ts`), a
	 * page of the same id: `pane` / `term`'s (`pane/`).
	 */
	| { readonly kind: "terminal" };

/** A PTY to start. */
export interface PtySpec {
	/** DevHub's id for it (an Agent's PTY has its Agent's id). */
	readonly id: string;
	readonly owner: PtyOwner;
	readonly workspaceId: string;
	/** The Workspace's folder on the PTY's machine: its first directory. */
	readonly root: string;
	/** Absent: the login shell. */
	readonly command?: AgentSessionCommand;
	/** Cells; absent, the server's default (80 × 24) until a view sizes it. */
	readonly size?: PtySize;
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
	 * Where its program's things live when that is not the PTY's machine:
	 * the Workspace's container, for a terminal whose shell runs in it.
	 * Kept with the PTY (`PtyInfo.context`), so a terminal opened from it
	 * starts there too.
	 */
	readonly context?: "container";
}

export interface PtySize {
	readonly cols: number;
	readonly rows: number;
}

/** How a PTY's program ended. */
export interface PtyExit {
	readonly status?: number;
	readonly signal?: string;
}

/**
 * Where a terminal pane was laid out before it was a PTY of this server
 * (a `ws-` session's window, `docs/decisions/layout.md`, step 3): one tab
 * of the terminal it came from, in order, and that tab's tree.
 */
export interface AdoptedTab {
	/** Which terminal it came from: tabs of one group are one Workspace's. */
	readonly group: string;
	/** Its tab's place among the group's, from 0. */
	readonly order: number;
	/** That tab was the one on screen. */
	readonly active: boolean;
	readonly focused: string;
	readonly zoomed?: string;
	readonly root: LayoutNode;
}

/** A PTY as the server has it. */
export interface PtyInfo {
	readonly id: string;
	/** Whose it is, by kind (`PtyOwner`). */
	readonly kind: PtyOwner["kind"];
	readonly workspaceId: string;
	readonly pid: number;
	readonly cols: number;
	readonly rows: number;
	/**
	 * When its program last wrote, to the second; undefined when the server
	 * did not say, which a reader must take as "it may have".
	 */
	readonly activity: string | undefined;
	/** What runs in front, by name (`vim`, `zsh`). */
	readonly command: string;
	/**
	 * A mark of its screen that moves when its program writes (where its
	 * cursor and its history are): with `activity`, what says it is working
	 * (`terminal/paneActivity.ts`). Opaque; only compared.
	 */
	readonly written: string;
	/** The directory of what runs in front. */
	readonly cwd: string;
	/**
	 * Its terminal, as its machine names it (`/dev/pts/3`): what a program
	 * in it has as its controlling terminal, which is how a `devhub` run in
	 * it is known to be there (`self`).
	 */
	readonly tty: string;
	/**
	 * The command line of what runs in front, when the listing asked for it
	 * (`PtyServer.list`'s `argv`) and the system said.
	 */
	readonly argv?: string;
	/** The title its program set; "" none. */
	readonly title: string;
	/** Present once its program has ended (only a PTY kept after exit). */
	readonly exited?: PtyExit;
	/**
	 * A terminal started as the person's login shell: that shell's name
	 * (`zsh`). While it is what runs in front (`command`), nothing else
	 * does, and the pane may close without losing anything.
	 */
	readonly shell?: string;
	/** A terminal pane from before step 3: the tab it was in (`AdoptedTab`). */
	readonly adopted?: AdoptedTab;
	/** Its shell runs in its Workspace's container (`PtySpec.context`). */
	readonly context?: "container";
}

/** A PTY's visible screen as text, and the title its program set. */
export interface PtyText {
	readonly screen: string;
	readonly title: string;
}

/**
 * One look at a machine: every PTY DevHub's server holds there, and the
 * screens asked for, from one moment (a screen is never from a later PTY of
 * the same id). One look is one round trip, which over SSH is what a
 * reconcile round costs.
 */
export interface PtyListing {
	readonly ptys: readonly PtyInfo[];
	readonly screens: ReadonlyMap<string, PtyText>;
}

/**
 * The server's own processes on its machine, and this DevHub's PTYs: what
 * the Task Manager attributes every process by (`diagnostics/taskTree.ts`).
 */
export interface PtyProcesses {
	/** The server; undefined when none runs. */
	readonly server: number | undefined;
	/** Its clients: DevHub's machine streams, an older build's views. */
	readonly clients: readonly number[];
	readonly ptys: readonly PtyInfo[];
}

/** A mouse event, in cells of the PTY (0-based). */
export interface PtyMouse {
	readonly action: "press" | "release" | "move" | "wheel-up" | "wheel-down";
	/** 0 left, 1 middle, 2 right; ignored for a move with none held and the wheel. */
	readonly button: 0 | 1 | 2;
	readonly x: number;
	readonly y: number;
	readonly shift?: boolean;
	readonly alt?: boolean;
	readonly ctrl?: boolean;
}

/**
 * What is written to a PTY, said by what it is rather than as bytes: the
 * server is the terminal its program talks to and knows its modes (whether
 * it asked for bracketed paste, which mouse reports it reads), so it is
 * the server that encodes. Text is typed as it reads (no key in it is
 * interpreted); keys by name (`<CR>`, `<C-c>`); a paste bracketed when the
 * program asked for it; a mouse event as the program asked to be told; bytes
 * exactly.
 */
export type PtyInput =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "keys"; readonly keys: readonly KeyStroke[] }
	| { readonly kind: "paste"; readonly text: string }
	| { readonly kind: "mouse"; readonly event: PtyMouse }
	| { readonly kind: "bytes"; readonly bytes: Uint8Array };

/**
 * A PTY's whole state as bytes a fresh engine is fed to show it exactly: its
 * history, its screen, the cursor and the modes its program set.
 */
export interface PtySnapshot {
	readonly cols: number;
	readonly rows: number;
	readonly vt: Uint8Array;
	readonly alternate: boolean;
	/** Lines of history in `vt`, above the screen. */
	readonly history: number;
	/** Its title, program in front and folder, read with the screen. */
	readonly facts: PageFacts;
}

export type PtySignal = "INT" | "TERM" | "HUP" | "KILL";

export interface PtyServer {
	/** False on a machine with no server: nothing can run there. */
	readonly available: boolean;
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
	 * Every PTY of this DevHub's on the machine, and the screens asked for.
	 * A terminal's command line in front (`PtyInfo.argv`) only with `argv`:
	 * reading it runs processes on the machine, and only what a pane says it
	 * runs needs it.
	 */
	list(
		screensOf?: readonly string[],
		cancel?: CancellationToken,
		argv?: boolean,
	): Promise<PtyListing>;
	/** The server's processes and every PTY of this DevHub's, in one look. */
	processes(cancel?: CancellationToken): Promise<PtyProcesses>;
	resize(id: string, size: PtySize, cancel?: CancellationToken): Promise<void>;
	input(id: string, input: PtyInput, cancel?: CancellationToken): Promise<void>;
	/** To its foreground process group. */
	signal(
		id: string,
		signal: PtySignal,
		cancel?: CancellationToken,
	): Promise<void>;
	/**
	 * End it, and what its program started. One already gone is not a
	 * failure; one by that id that is not this DevHub's throws.
	 */
	kill(id: string, cancel?: CancellationToken): Promise<void>;
	snapshot(id: string, cancel?: CancellationToken): Promise<PtySnapshot>;
	/**
	 * Its text, wrapped lines joined: the screen, the last `lines`, or all
	 * it has; `styled` keeps the escape sequences that draw its colours.
	 */
	text(
		id: string,
		range: "screen" | "all" | { readonly lines: number },
		styled?: boolean,
		cancel?: CancellationToken,
	): Promise<PtyText>;
}

export type PtyEvent =
	| { readonly kind: "output"; readonly id: string; readonly bytes: Uint8Array }
	| { readonly kind: "exited"; readonly id: string; readonly exit: PtyExit }
	/** Its title, the program in front or its folder changed: all three, now. */
	| {
			readonly kind: "changed";
			readonly id: string;
			readonly facts: PageFacts;
	  }
	| { readonly kind: "bell"; readonly id: string }
	/**
	 * It wrote: its window's activity or its screen's place moved. Said at
	 * most once a second (tmux reads a subscription once a second).
	 */
	| { readonly kind: "wrote"; readonly id: string }
	/** A PTY the stream had not seen is there (a window was added). */
	| { readonly kind: "placed"; readonly id: string }
	| { readonly kind: "clipboard"; readonly text: string }
	/**
	 * Output for it was dropped (it wrote faster than it was read): take a
	 * snapshot, nothing after this event joins what came before it.
	 */
	| { readonly kind: "resync"; readonly id: string };

/**
 * The stream half: one machine's PTYs as they run, in the pty host. A
 * view watches one PTY: `watch` answers with its snapshot and then its
 * events, with nothing lost or doubled between the two.
 */
export interface PtyStream {
	watch(
		id: string,
		on: (event: PtyEvent) => void,
	): Promise<{ readonly snapshot: PtySnapshot; dispose(): void }>;
	/** Every PTY's exits, titles, bells and clipboard (no output). */
	subscribe(on: (event: PtyEvent) => void): { dispose(): void };
	input(id: string, input: PtyInput): void;
	/** Settles once the PTY has its new size (and its program was told). */
	resize(id: string, size: PtySize): Promise<void>;
}
