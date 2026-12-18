/**
 * What `pane` and `term` need of a Workspace's layout (`docs/decisions/layout.md`),
 * in two halves:
 *
 * - its panes, here (`PaneLayout`): which panes there are, where, in which
 *   tab, what each shows, and the calls that open, split, move, size, zoom
 *   and close them. DevHub's own tree (`model/layoutTree.ts`), kept by
 *   `treeLayout.ts`, which keeps it in agreement with each kind's pages
 *   through that kind's port (`PageKindPort`).
 * - what runs in a terminal's pane, through the one PTY port
 *   (`pty/ptyServer.ts`): typing, keys, a paste, the text, a signal. A
 *   terminal pane's id is its PTY's.
 *
 * The service above both (`paneService.ts`) reads panes, says where they
 * are, decides who may do what, and asks.
 */

import type { AgentStart, Direction } from "../../model/paneCommands.js";
import type {
	FixWord,
	MoveTo,
	PageKind,
	Rendering,
	WorkspaceLayout,
} from "../../model/layoutTree.js";
import type { AdoptedTab } from "../pty/ptyServer.js";
import { Refusal } from "../../model/refusal.js";
import type { SessionRowWire } from "../../ipc/contract.js";

/** What runs in a pane whose page is a program in a terminal. */
export interface PaneProgram {
	/** What runs in front, by name (`vim`, `zsh`). */
	readonly command: string;
	/** Its command line, when the system said. */
	readonly argv: string | undefined;
	readonly title: string;
	readonly cwd: string;
	/** Its terminal, as its machine names it: `self` for a `devhub` run in it. */
	readonly tty: string;
	/** Its program has ended (a pane kept with `--keep`). */
	readonly dead: boolean;
	/** How it ended, when it has: a status, or the signal that ended it. */
	readonly exitStatus: number | undefined;
	readonly exitSignal: string | undefined;
	/**
	 * It started as the person's login shell, and that shell is what runs
	 * in front: nothing else does.
	 */
	readonly shellInFront: boolean;
	/** Its shell runs in the Workspace's container (`PtySpec.context`). */
	readonly container?: true;
}

/**
 * Where a pane's things live (`docs/container-workspaces.md`, "Both
 * shells"): the Workspace's machine (local or its SSH host), or its
 * container, and a folder there. A new terminal opened from a pane starts
 * in the pane's context: a terminal's is its own, an Editor window's
 * where its buffer's file lives, an Agent's where the Agent runs. A kind
 * with no pane of its own (a browser view, an extension's page, the
 * group chat, the board, the file tree) says none: the Workspace's
 * default, its folder on its machine.
 */
export interface PaneContext {
	/** In the Workspace's container; absent: on its machine. */
	readonly container?: true;
	/** A folder there (the container's own path, in a container); absent: the Workspace's. */
	readonly cwd?: string;
}

/** One pane of a Workspace's layout, as `pane` reads it. */
export interface Pane {
	/** DevHub's id for the pane (`r…`); a terminal's is its PTY's. */
	readonly id: string;
	readonly of: PageKind;
	/** What it shows: its own id for a terminal or an Editor window. */
	readonly page: string;
	/** What its tab calls it (`model/pageLabel.ts` for a terminal). */
	readonly label: string;
	/** It draws its page, or is a dimmed placeholder for it. */
	readonly rendering: Rendering;
	/** Its tab, 1 first, in the order the tabs are shown. */
	readonly tab: number;
	/** Its tab is the one on screen. */
	readonly tabActive: boolean;
	/** It has the keyboard in its tab. */
	readonly active: boolean;
	/** It had the keyboard in its tab before the one that has it (`back`). */
	readonly previous?: true;
	/** It fills its tab for now (`pane zoom`). */
	readonly zoomed: boolean;
	/** The pane it is bound to: the two close, move and swap as one. */
	readonly bound?: string;
	/** Its tab is locked: its panes and their arrangement do not change. */
	readonly locked?: true;
	/** Its size is kept whatever becomes of the other panes (`pane fix`). */
	readonly fixed?: true;
	/**
	 * It receives its tab's broadcast: what the person types in any of the
	 * tab's terminals is written to it (`pane broadcast`).
	 */
	readonly broadcast?: true;
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	/** What runs in it, for a pane whose page is a program in a terminal. */
	readonly program?: PaneProgram;
}

/** What runs in a new terminal. */
export interface NewTerminal {
	/** The command and its arguments; empty: the login shell. */
	readonly command: readonly string[];
	readonly cwd?: string;
	/**
	 * The login shell runs in the Workspace's container, at `cwd` there
	 * (`PaneContext`); refused, in words, where the Workspace has none.
	 */
	readonly container?: true;
	/** Variables for the command (a container's, an extension's); never logged. */
	readonly env?: Readonly<Record<string, string>>;
	readonly keep: boolean;
	/** Its tab's label until its program sets a title (an extension's `title`). */
	readonly title?: string;
}

/**
 * What a new pane shows: a new page its kind makes (a terminal's
 * program, when it is a terminal), or one of the Workspace's pages of
 * a kind not owned by its pane, shown here too.
 */
export type PaneWhat =
	| {
			readonly kind: "new";
			readonly of: PageKind;
			readonly terminal?: NewTerminal;
			/** A new Agent's start: its profile and what goes with it. */
			readonly agent?: AgentStart;
			/** A new Editor window's buffer and the window it is split from. */
			readonly editor?: NewEditorWindow;
			/** A new browser tab's address; absent: a blank one. */
			readonly browser?: NewBrowserTab;
	  }
	| {
			readonly kind: "existing";
			readonly of: PageKind;
			readonly page: string;
	  };

/** A page of a kind, as its port reads it. */
export interface PageEntry {
	readonly id: string;
	/** What a pane showing it is called. */
	readonly label: string;
	/** What runs in it, for a program in a terminal. */
	readonly program?: PaneProgram;
	/** A terminal from before step 3: the tab it was in. */
	readonly adopted?: AdoptedTab;
}

/**
 * A new Editor window: the buffer it shows (its number) and the window it
 * is split from, whose cursors it takes; each absent, the Editor's own
 * default (the window split from's buffer, else a new empty one).
 */
export interface NewEditorWindow {
	/** `"new"`: a new empty buffer (`:tabnew`); `"files"`: the file tree's. */
	readonly buffer?: number | "new" | "files";
	readonly from?: string;
	/** A file, by its path on the Workspace's machine: its buffer, the cursor at `line` and `column`. */
	readonly file?: EditorFileAt;
}

/** A file and where in it. */
export interface EditorFileAt {
	readonly path: string;
	readonly line?: number;
	readonly column?: number;
}

/** A new browser tab: where it starts. */
export interface NewBrowserTab {
	readonly url: string;
}

/** A new page of a kind, for a pane of `size` cells. */
export interface MakeRequest {
	/**
	 * The pane's id: the page's own, for a kind whose page is its
	 * pane (a terminal's PTY, an Editor window).
	 */
	readonly pane: string;
	readonly size: { readonly cols: number; readonly rows: number };
	readonly terminal?: NewTerminal;
	readonly agent?: AgentStart;
	readonly editor?: NewEditorWindow;
	readonly browser?: NewBrowserTab;
}

/**
 * One thing a kind can make on demand, a row of the picker (`--choose`):
 * everything its creation needs, so choosing it makes it at once (an
 * Agent of one profile, an Editor window on one buffer). Its row is
 * answered from the CLI by `new:<kind>`, or `new:<kind>:<id>` when the
 * kind has several (`variantWord`).
 */
export interface Variant {
	readonly of: PageKind;
	/** Which of the kind's variants; absent: the kind's plain new one. */
	readonly id?: string;
	/** The row's text; absent: 新しい and the kind's name. */
	readonly label?: string;
	/** `label` in English (`PaneQuestionRow.english`); goes with it. */
	readonly english?: string;
	/** The row's second line: what else it says (`QuickPickRowWire.detail`). */
	readonly detail?: string;
	/** The earlier session the row goes on with, for its preview. */
	readonly session?: SessionRowWire;
	/**
	 * Why the row cannot be chosen (a source that could not be read): it is
	 * shown, saying so, and answers nothing.
	 */
	readonly unavailable?: string;
	readonly what: PaneWhat & { readonly kind: "new" };
}

/** The word that answers a variant's row, for the picker and the CLI alike. */
export function variantWord(variant: Variant): string {
	return variant.id === undefined
		? `new:${variant.of}`
		: `new:${variant.of}:${variant.id}`;
}

/**
 * One kind of page, to the layout: its pages in a Workspace, how a
 * new one is made, and whether one may end. Whether its pages are owned
 * by their panes, and whether its panes are views, is the kind's (`OWNED`,
 * `VIEWS`, `model/layoutTree.ts`).
 */
export interface PageKindPort {
	/**
	 * Its page is its pane (`MakeRequest.pane`) and what draws it waits
	 * for it to be made (`TreeLayout.made`): the pane is laid out at once,
	 * before its page is made, and leaves again if the making fails. A
	 * key that makes a pane is answered in the next frame, not after the
	 * backend's round trips (`docs/pane-motion.md`, "The card first").
	 */
	readonly paneIsPage?: true;
	readonly of: PageKind;
	/** Every page of the kind in the Workspace now. */
	pages(workspaceId: string): Promise<readonly PageEntry[]>;
	/** Make a new one for a pane: its id. Absent: the kind makes none on demand. */
	readonly make?: (
		workspaceId: string,
		request: MakeRequest,
	) => Promise<string>;
	/**
	 * Another like `page`, for a new pane (`--same`,
	 * `docs/keybindings.md` "Three ways to open"): what the kind makes
	 * there; `tab`: the pane is a tab of its own. Absent, for a kind not
	 * owned by its pane: the same page, shown there too.
	 */
	readonly same?: (
		workspaceId: string,
		page: PageEntry,
		tab: boolean,
	) => PaneWhat;
	/**
	 * Where `page`'s things live (`PaneContext`); absent, or undefined:
	 * the Workspace's default.
	 */
	readonly context?: (
		workspaceId: string,
		page: PageEntry,
	) => PaneContext | undefined;
	/**
	 * What it can make on demand, each a row of the picker; absent, for a
	 * kind that makes one: its plain new one.
	 */
	readonly variants?: (workspaceId: string) => readonly Variant[];
	/**
	 * What the kind can make by going on with something from before (an
	 * Agent's earlier sessions in the Workspace's folder), newest first: rows
	 * of the same picker, after the new ones. Read when the picker is asked
	 * for; rejects with the reason when it cannot be read.
	 */
	readonly resumable?: (workspaceId: string) => Promise<readonly Variant[]>;
	/**
	 * Why ending it would lose something the person has not been told
	 * about, in a sentence; undefined: it may end. `closing`: every page
	 * of the kind that ends with it (a close is all or none, so what they
	 * share is lost only when every one of them ends). A page owned by
	 * its pane ends when its pane closes.
	 */
	refusal(
		workspaceId: string,
		page: PageEntry,
		closing: readonly string[],
	): EndLoss | undefined;
	/** End it: its pane closed. */
	end(workspaceId: string, page: string): Promise<void>;
}

/**
 * What ending a page would lose, said to each reader: `said`, the CLI's
 * clause (English, which `--force` answers); `shown`, the person's in the
 * window (Japanese, a noun phrase of what is lost: the close's question
 * lists it).
 */
export interface EndLoss {
	readonly said: string;
	readonly shown: string;
}

/** A pane whose page may not end unasked, and what it would lose. */
export interface EndRefusal {
	readonly pane: string;
	readonly label: string;
	readonly reason: EndLoss;
}

/** Each refusal's loss, one line each, as the window shows it. */
export function endLosses(refusals: readonly EndRefusal[]): string {
	return refusals
		.map((one) => `「${one.label}」: ${one.reason.shown}`)
		.join("\n");
}

/**
 * A close refused, whole: nothing was closed (`PaneLayout.close`). Only a
 * close asked for on another's behalf (the CLI, an Agent, an extension)
 * ends here; the person's own in the window is asked about instead
 * (`PaneService.closePanes`).
 */
export class EndRefused extends Refusal {
	constructor(readonly refusals: readonly EndRefusal[]) {
		super(
			`nothing was closed: ${refusals
				.map((one) => `${one.pane} (${one.label}): ${one.reason.said}`)
				.join(
					"; ",
				)}. --force closes ${refusals.length === 1 ? "it" : "them"} anyway.`,
			`閉じると失われるものがあるため、閉じませんでした。\n${endLosses(refusals)}`,
		);
	}
}

/**
 * What a new pane shows, said again from its pane of origin as read just
 * before its page is made (`PaneLayout.split`, `newTab`): `what` was
 * worked out from the tree as known (`PaneLayout.known`), so the pane
 * could be laid out at once, and a page's facts there may be old (the
 * folder a shell has since changed to). `panes` are those of the origin's
 * kind, the one reading a new page waits for (the split pane; a new tab's
 * focused one). The kind is `what`'s.
 */
export type FreshWhat = (panes: readonly Pane[]) => PaneWhat;

export type PaneSize =
	| { readonly cells: number }
	| { readonly percent: number };

/** A Workspace's layout: its tabs and panes, and every call on them. */
export interface PaneLayout {
	/**
	 * Every pane of the Workspace, every tab's; undefined when it has no
	 * layout (nothing was ever shown, or its last pane closed).
	 */
	list(workspaceId: string): Promise<readonly Pane[] | undefined>;
	/**
	 * The panes as the tree has them now, with what the last reading said
	 * of their pages, and no round trip to a backend: what a request that
	 * only arranges panes reads. A page's facts (its program, its folder)
	 * may be as old as that reading. Undefined before the Workspace's first
	 * reading (`list` then), and when it has no layout.
	 */
	known(workspaceId: string): readonly Pane[] | undefined;
	/** The kinds a new page can be made of, for a pane. */
	makeable(): readonly PageKind[];
	/** Everything that can be made on demand, a row each (`PageKindPort.variants`). */
	variants(workspaceId: string): readonly Variant[];
	/** Everything that can be gone on with, a row each (`PageKindPort.resumable`). */
	resumable(workspaceId: string): Promise<readonly Variant[]>;
	/** The Workspace's pages that a pane may show again (not owned by one). */
	showable(workspaceId: string): Promise<
		readonly {
			readonly of: PageKind;
			readonly page: string;
			readonly label: string;
		}[]
	>;
	/** Another like what `pane` shows, for a new pane (`PageKindPort.same`). */
	same(workspaceId: string, pane: Pane, tab: boolean): PaneWhat;
	/** Where `pane`'s things live (`PageKindPort.context`): a new terminal's start. */
	context(workspaceId: string, pane: Pane): PaneContext;
	/** A pane beside `of`, showing `what`; its id. */
	split(
		workspaceId: string,
		of: string,
		direction: Direction,
		options: {
			readonly size?: PaneSize;
			readonly focus: boolean;
			readonly what: PaneWhat;
			readonly fresh?: FreshWhat;
			/** The new pane and `of` are bound: one unit. */
			readonly bound?: boolean;
		},
	): Promise<string>;
	/** A new tab, showing `what`; its pane's id. */
	newTab(
		workspaceId: string,
		options: {
			readonly focus: boolean;
			readonly what: PaneWhat;
			readonly fresh?: FreshWhat;
		},
	): Promise<string>;
	/** Show a tab: by pane (1 first), or the next or previous one. */
	selectTab(workspaceId: string, tab: number | "next" | "prev"): Promise<void>;
	/** Move the tab on screen to pane `to`, or one pane on or back (round). */
	moveTab(workspaceId: string, to: number | "next" | "prev"): Promise<void>;
	/** Name the tab on screen; empty: its focused pane's label again. */
	renameTab(workspaceId: string, name: string): Promise<void>;
	/**
	 * Turn tab `tab`'s broadcast (1 first; absent: the tab on screen) on
	 * or off, or to the other of what it is; answers whether it is on now.
	 */
	broadcast(
		workspaceId: string,
		tab: number | undefined,
		to: "on" | "off" | "toggle",
	): Promise<boolean>;
	/**
	 * Show the pane's tab and give it the keyboard; a dimmed placeholder
	 * takes its page's rendering back.
	 */
	focus(workspaceId: string, pane: string): Promise<void>;
	/** The keyboard to the pane beside the active one. */
	go(workspaceId: string, direction: Direction): Promise<void>;
	move(workspaceId: string, pane: string, to: MoveTo): Promise<void>;
	/**
	 * All of tab `tab` (1 first) into another: beside a pane, on that side
	 * of it, or along that whole side of the tab on screen.
	 */
	joinTab(
		workspaceId: string,
		tab: number,
		side: Direction,
		of: string | undefined,
	): Promise<void>;
	/** Exchange two panes, each taking the other's spot. */
	swap(workspaceId: string, pane: string, other: string): Promise<void>;
	/** Rotate the split that holds the pane, each child one pane on (or back). */
	rotate(workspaceId: string, pane: string, reverse: boolean): Promise<void>;
	resize(
		workspaceId: string,
		pane: string,
		size: { readonly width?: PaneSize; readonly height?: PaneSize },
	): Promise<void>;
	/** Make the panes of the tab on screen equal (a fixed pane keeps its size). */
	equalize(workspaceId: string): Promise<void>;
	/**
	 * Fix the pane's size, or free it (`model/layoutTree.ts` `fixSize`):
	 * whether it is fixed now.
	 */
	fix(workspaceId: string, pane: string, to: FixWord): Promise<boolean>;
	/** Fill the tab with the pane, or put it back. */
	zoom(workspaceId: string, pane: string): Promise<void>;
	/**
	 * Close panes, all or none: each owned page's kind may refuse to
	 * end it (`PageKindPort.refusal`), and then nothing closes and every
	 * refusal is said (`EndRefused`), unless `force`.
	 */
	close(
		workspaceId: string,
		panes: readonly string[],
		force: boolean,
		/**
		 * Only what each shows ends: what it was opened over is shown again
		 * (a pane with nothing under closes).
		 */
		top?: boolean,
		/** Each alone though bound: its partner stays, an ordinary pane. */
		alone?: boolean,
	): Promise<void>;
	/**
	 * Something new over a pane: shown in its pane, what the pane showed
	 * kept under it until the new thing ends. Its id.
	 */
	push(workspaceId: string, onto: string, what: PaneWhat): Promise<string>;
	/**
	 * What the pane shows becomes an ordinary pane to its right, with the
	 * keyboard; the pane shows what that was opened over. Refused for a
	 * pane over nothing.
	 */
	detach(workspaceId: string, pane: string): Promise<void>;
	/**
	 * A view shows another of the Workspace's pages of its kind (a
	 * browser view, another web tab), and draws it. Refused for a kind
	 * whose page its pane owns.
	 */
	retarget(workspaceId: string, pane: string, page: string): Promise<void>;
	/**
	 * The pane that holds the page of a kind `is` says yes to: the one
	 * showing it, or the one it is under.
	 */
	holder(
		workspaceId: string,
		of: PageKind,
		is: (page: PageEntry) => boolean,
	): Promise<string | undefined>;
	/** The layout as it is in the app model (`undefined`: none). */
	current(workspaceId: string): WorkspaceLayout | undefined;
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
