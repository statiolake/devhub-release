/**
 * What `pane` and `term` need of a Workspace's terminal (`docs/decisions/layout.md`),
 * in two halves:
 *
 * - its programs, through the one PTY port (`pty/ptyServer.ts`): typing,
 *   keys, a paste, the text, a signal, ending one. A pane's id (`id`) is
 *   its PTY's.
 * - its layout, here (`TerminalLayout`): which panes there are, where, in
 *   which tab, and the calls that split, move, size and zoom them. DevHub's
 *   own tree (`model/layoutTree.ts`), kept by `treeLayout.ts`.
 *
 * The service above both (`paneService.ts`) reads panes, says where they
 * are, decides who may do what, and asks.
 */

import type { Direction } from "../../model/paneCommands.js";

/** One pane of a Workspace's terminal, as the backend reads it. */
export interface TerminalPane {
	/**
	 * DevHub's id for it (`r…`), its PTY's: minted, and the pane marked as
	 * a PTY, the first time the pane is read.
	 */
	readonly id: string;
	/** Its tab, 1 first, in the order the tabs are shown. */
	readonly tab: number;
	/** Its tab is the one on screen. */
	readonly tabActive: boolean;
	/** It has the keyboard in its tab. */
	readonly active: boolean;
	/** It fills its tab for now (`pane zoom`). */
	readonly zoomed: boolean;
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	/** What runs in front, by name (`vim`, `zsh`). */
	readonly command: string;
	/** Its command line, when the system said. */
	readonly argv: string | undefined;
	readonly title: string;
	readonly cwd: string;
	/** Its program has ended (a pane kept with `--keep`). */
	readonly dead: boolean;
	/** How it ended, when it has: a status, or the signal that ended it. */
	readonly exitStatus: number | undefined;
	readonly exitSignal: string | undefined;
}

/** What runs in a new pane. */
export interface NewTerminal {
	/** The command and its arguments; empty: the login shell. */
	readonly command: readonly string[];
	readonly cwd?: string;
	readonly keep: boolean;
}

export type PaneSize =
	| { readonly cells: number }
	| { readonly percent: number };

/** A Workspace terminal's layout: its tabs and panes, and every call on them. */
export interface TerminalLayout {
	/**
	 * Every pane of the Workspace's terminal, every tab's; undefined when it
	 * has no terminal (none was ever shown, or its last pane closed).
	 */
	list(workspaceId: string): Promise<readonly TerminalPane[] | undefined>;
	/** A pane beside `of`, running `terminal`; its id. */
	split(
		workspaceId: string,
		of: string,
		direction: Direction,
		options: {
			readonly size?: PaneSize;
			readonly focus: boolean;
			readonly terminal: NewTerminal;
		},
	): Promise<string>;
	/** A new tab in the Workspace's terminal; its pane's id. */
	newTab(
		workspaceId: string,
		options: { readonly focus: boolean; readonly terminal: NewTerminal },
	): Promise<string>;
	/** Show a tab: by place (1 first), or the next or previous one. */
	selectTab(workspaceId: string, tab: number | "next" | "prev"): Promise<void>;
	/** Move the tab on screen to place `to`. */
	moveTab(workspaceId: string, to: number): Promise<void>;
	/** Show the pane's tab and give it the keyboard. */
	focus(workspaceId: string, pane: string): Promise<void>;
	/** The keyboard to the pane beside the active one. */
	go(workspaceId: string, direction: Direction): Promise<void>;
	move(
		workspaceId: string,
		pane: string,
		to: Direction | "new-tab" | { readonly tab: number },
	): Promise<void>;
	resize(
		workspaceId: string,
		pane: string,
		size: { readonly width?: PaneSize; readonly height?: PaneSize },
	): Promise<void>;
	/** Make the panes of the tab on screen equal. */
	equalize(workspaceId: string): Promise<void>;
	/** Fill the tab with the pane, or put it back. */
	zoom(workspaceId: string, pane: string): Promise<void>;
	/** The pane's PTY was ended: it leaves the layout. */
	closed(workspaceId: string, pane: string): Promise<void>;
}

/**
 * One key, read from Vim's notation: a character, or a named key, with
 * modifiers. What a backend presses for it is the backend's.
 */
export interface KeyStroke {
	/** As given: `<C-c>`, `x`. */
	readonly spelled: string;
	readonly ctrl: boolean;
	readonly alt: boolean;
	readonly shift: boolean;
	/** A named key (`CR`, `Up`, `F5`, `Space`), or a character. */
	readonly key: { readonly name: string } | { readonly char: string };
}
