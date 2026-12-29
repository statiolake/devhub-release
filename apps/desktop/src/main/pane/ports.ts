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

import { type AgentId } from "../../model/ids.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { QuickPickRowWire } from "../../ipc/quickPick.js";
import type { PageFacts } from "../../model/pageLabel.js";
import type { PageId } from "../../model/pageId.js";
import type {
	LayoutDirection,
	CellRect,
	PaneSize,
} from "../../model/layoutPlaces.js";
import type { MoveTo, PanePlace } from "../../model/layoutTree.js";
import type { PageKind, PageLook, PlacedPage } from "../../model/pageKinds.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import type { Rendering } from "../../model/layoutRenderings.js";
import type {
	SwitchWord,
	TabStep,
	WorkspaceLayout,
} from "../../model/layoutShape.js";
import type { AgentStart } from "../../model/paneCommands.js";
import {
	closeLines,
	type Closes,
	endLine,
	namelessWords,
} from "../../model/closing.js";
import { Refusal } from "../../model/refusal.js";
import type { ClosingAgent } from "../../model/ongoingWork.js";
import type { AdoptedTab, PtySize, PtyFront } from "../pty/ptyServer.js";
import type { NewEditorWindow } from "../../ipc/editor.js";

/** What runs in a pane whose page is a program in a terminal. */
export interface PaneProgram extends PageFacts, Pick<PtyFront, "stopped"> {
	/** Its command line, when the system said. */
	readonly argv: string | undefined;
	/** Its terminal, as its machine names it: `self` for a `devhub` run in it. */
	readonly tty: string;
	/** Its program has ended (a pane kept with `--keep`). */
	readonly dead: boolean;
	/** How it ended, when it has: a status, or the signal that ended it. */
	readonly exitStatus: number | undefined;
	readonly exitSignal: string | undefined;
	/** The program a close would end, by name (`PtyFront.running`). */
	readonly running: string | undefined;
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
export interface Pane extends CellRect, Pick<PlacedPage, "of" | "page"> {
	/** DevHub's id for the pane (`r…`); a terminal's is its PTY's. */
	readonly id: PageId;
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
	readonly bound?: PageId;
	/** Its tab is locked: its panes and their arrangement do not change. */
	readonly locked?: true;
	/** Its size is kept whatever becomes of the other panes (`pane fix`). */
	readonly fixed?: true;
	/**
	 * It receives its tab's broadcast: what the person types in any of the
	 * tab's terminals is written to it (`pane broadcast`).
	 */
	readonly broadcast?: true;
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
	/** Variables for the command or the login shell (a container's, an Agent's CLI's); never logged. */
	readonly env?: Readonly<Record<string, string>>;
	readonly keep: boolean;
	/** Its tab's label until its program sets a title (an extension's `title`). */
	readonly title?: string;
}

/**
 * What a new terminal is called until its program says a title, also once it
 * has ended: its own title, else the program it was given; empty: the shell.
 */
export const givenTitle = (terminal: NewTerminal): string =>
	terminal.title ?? terminal.command.join(" ");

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
	| ({ readonly kind: "existing" } & Pick<PlacedPage, "of" | "page">);

/** A page of a kind, as its port reads it. */
export interface PageEntry {
	readonly id: string;
	/** What a pane showing it is called. */
	readonly label: string;
	/** What tells it from another of that label (a web page's address); absent: the label says all. */
	readonly detail?: string;
	/** What runs in it, for a program in a terminal. */
	readonly program?: PaneProgram;
	/** A terminal from before step 3: the tab it was in. */
	readonly adopted?: AdoptedTab;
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
	readonly pane: PageId;
	readonly size: PtySize;
	/** Where the pane goes, for a kind whose panes the model lays out. */
	readonly place: PanePlace;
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
export interface Variant
	extends Partial<
		Pick<
			QuickPickRowWire,
			"label" | "english" | "detail" | "session" | "unavailable"
		>
	> {
	readonly of: PageKind;
	/** Its row's glyph, where it is not the kind's. */
	readonly look?: PageLook;
	/** Which of the kind's variants; absent: the kind's plain new one. */
	readonly id?: string;
	/**
	 * Choosing it goes to what is open already rather than making it again
	 * (a session an open Agent is on), asked as it is chosen: true when it
	 * went, and nothing is to be made.
	 */
	readonly goes?: () => boolean;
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
 * `VIEWS`, `model/pageKinds.ts`).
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
	/**
	 * The app model lays its panes out itself, a new page's with the page
	 * (`MakeRequest.place`), and none of its pages is ever without one that
	 * should have it (an Agent's, `model/agentSeats.ts`): its panes are not
	 * made to agree with its pages here.
	 */
	readonly modelLays?: true;
	readonly of: PageKind;
	/** Every page of the kind in the Workspace now. */
	pages(workspaceId: WorkspaceId): Promise<readonly PageEntry[]>;
	/**
	 * What a page is called now, where the app model holds its name (an
	 * Agent's): asked each time, so a name changed there is changed here.
	 * Absent: a page is called what its reading said (`PageEntry.label`).
	 */
	readonly nameOf?: (
		workspaceId: WorkspaceId,
		page: string,
	) => string | undefined;
	/** The glyph of a page that is drawn as other than its kind (the file tree). */
	readonly lookOf?: (
		workspaceId: WorkspaceId,
		page: string,
	) => PageLook | undefined;
	/**
	 * What the new page `what` asks for will be called, for a kind whose pane
	 * is laid out before its page is made (`paneIsPage`): its tab comes with
	 * its name. Undefined: not known before it is there.
	 */
	readonly called?: (
		workspaceId: WorkspaceId,
		what: PaneWhat,
	) => string | undefined;
	/** Make a new one for a pane: its id. Absent: the kind makes none on demand. */
	readonly make?: (
		workspaceId: WorkspaceId,
		request: MakeRequest,
	) => Promise<string>;
	/**
	 * Make `pane`'s page again under its id, the one it had having gone while
	 * DevHub was not running (the machine restarted): rejects, with the
	 * reason, when it cannot be. Absent: such a pane leaves.
	 */
	readonly again?: (
		workspaceId: WorkspaceId,
		pane: PageId,
		size: PtySize,
	) => Promise<void>;
	/**
	 * Another like `page`, for a new pane (`--same`,
	 * `docs/keybindings.md` "Three ways to open"): what the kind makes
	 * there; `tab`: the pane is a tab of its own. Absent, for a kind not
	 * owned by its pane: the same page, shown there too.
	 */
	readonly same?: (
		workspaceId: WorkspaceId,
		page: PageEntry,
		tab: boolean,
	) => PaneWhat;
	/**
	 * Where `page`'s things live (`PaneContext`); absent, or undefined:
	 * the Workspace's default.
	 */
	readonly context?: (
		workspaceId: WorkspaceId,
		page: PageEntry,
	) => PaneContext | undefined;
	/**
	 * What it can make on demand, each a row of the picker; absent, for a
	 * kind that makes one: its plain new one.
	 */
	readonly variants?: (workspaceId: WorkspaceId) => Promise<readonly Variant[]>;
	/**
	 * What the kind can make by going on with something from before (an
	 * Agent's earlier sessions in the Workspace's folder), newest first: rows
	 * of the same picker, after the new ones. Read when the picker is asked
	 * for; rejects with the reason when it cannot be read.
	 */
	readonly resumable?: (
		workspaceId: WorkspaceId,
	) => Promise<readonly Variant[]>;
	/**
	 * Why ending it would lose something the person has not been told
	 * about, in a sentence; undefined: it may end. `closing`: every page
	 * of the kind that ends with it (a close is all or none, so what they
	 * share is lost only when every one of them ends). A page owned by
	 * its pane ends when its pane closes.
	 */
	refusal(
		workspaceId: WorkspaceId,
		page: PageEntry,
		closing: readonly string[],
	): EndLoss | undefined;
	/**
	 * Close it, asking the person first by the kind's own question, which its
	 * other faces ask too (an Agent's row): where a close of their own would
	 * lose what this page alone holds. Absent: the pane's question asks.
	 */
	readonly askEnd?: (page: string) => void;
	/**
	 * What opening `page` again needs, once the person has closed its pane
	 * (`model/recentlyClosed.ts`); undefined: there is nothing to open again
	 * (an unnamed buffer), or another record holds it (an Agent's own).
	 */
	readonly closed?: (
		workspaceId: WorkspaceId,
		page: PageEntry,
	) => ClosedPageRecord | undefined;
	/** End it: its pane closed. */
	end(workspaceId: WorkspaceId, page: string): Promise<void>;
}

/**
 * What ending a page would lose, said to each reader: `said`, the CLI's
 * clause (English, which `--force` answers); `shown`, the person's in the
 * window (Japanese, a noun phrase of what is lost or stops: the close's
 * question lists it).
 */
export interface EndLoss {
	readonly said: string;
	readonly shown: string;
	/**
	 * It is changes not saved, lost for good; anything else is at work and
	 * stops. `save` keeps them, so that the page ends losing nothing; absent:
	 * there is no file to write them to.
	 */
	readonly unsaved?: { readonly save?: () => Promise<void> };
	/** The Agent it is of: its work stops, and what comes back is said (`agentsComeBack`). */
	readonly agent?: ClosingAgent;
}

/** A pane whose page may not end unasked, and what it would lose. */
export interface EndRefusal {
	readonly pane: PageId;
	readonly label: string;
	readonly reason: EndLoss;
}

/** All that closing them does (`model/closing.ts`). */
export function closesOf(refusals: readonly EndRefusal[]): Closes {
	const unsaved = refusals.filter(({ reason }) => reason.unsaved !== undefined);
	const lines = (of: readonly EndRefusal[]) =>
		of.map(({ label, reason }) => endLine({ label, shown: reason.shown }));
	const nameless = unsaved.find(
		({ reason }) => reason.unsaved?.save === undefined,
	);
	return {
		lost: lines(unsaved),
		stops: lines(refusals.filter((one) => !unsaved.includes(one))),
		agents: refusals.flatMap(({ reason }) => reason.agent ?? []),
		...(unsaved.length === 0
			? {}
			: { unsaved: nameless === undefined ? "savable" : "unsavable" }),
		...(nameless === undefined ? {} : { says: namelessWords(nameless.label) }),
	};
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
			`閉じませんでした。\n${closeLines(closesOf(refusals))}`,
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

/**
 * Told a new pane's id once the tree holds it and, for a terminal, before
 * its program starts: what is recorded of it (who opened it) is there for
 * whatever that program asks of DevHub.
 */
export type LaidOut = (pane: PageId) => void;

/** A page a pane may show again. */
export interface ShowablePage extends Pick<PlacedPage, "of" | "page"> {
	readonly label: string;
	readonly detail?: string;
}

/** What a new pane can show, as the kinds say (`PageKinds`). */
export interface NewPageKinds {
	/** What a page is drawn as (`PageKindPort.lookOf`): its kind, unless it says otherwise. */
	lookOf(workspaceId: WorkspaceId, of: PageKind, page: string): PageLook;
	/** The kinds a new page can be made of, for a pane. */
	makeable(): readonly PageKind[];
	/** Everything that can be made on demand, a row each (`PageKindPort.variants`). */
	variants(workspaceId: WorkspaceId): Promise<readonly Variant[]>;
	/** Everything that can be gone on with, a row each (`PageKindPort.resumable`). */
	resumable(workspaceId: WorkspaceId): Promise<readonly Variant[]>;
	/** The Workspace's pages that a pane may show again (not owned by one). */
	showable(workspaceId: WorkspaceId): Promise<readonly ShowablePage[]>;
	/** Another like what `pane` shows, for a new pane (`PageKindPort.same`). */
	same(workspaceId: WorkspaceId, pane: Pane, tab: boolean): PaneWhat;
	/**
	 * `pane`'s close asked about by its page's own question
	 * (`PageKindPort.askEnd`); false: it has none, or loses nothing.
	 */
	askEnd(workspaceId: WorkspaceId, pane: Pane): boolean;
	/** What opening `pane`'s page again needs (`PageKindPort.closed`). */
	closed(workspaceId: WorkspaceId, pane: Pane): ClosedPageRecord | undefined;
	/** Where `pane`'s things live (`PageKindPort.context`): a new terminal's start. */
	context(workspaceId: WorkspaceId, pane: Pane): PaneContext;
}

/** What a new pane shows, in a split or a tab, and whether it takes the keyboard. */
export interface NewPaneOptions {
	readonly focus: boolean;
	readonly what: PaneWhat;
	readonly fresh?: FreshWhat;
	readonly laid?: LaidOut;
}

/** How a pane is made beside another. */
export interface SplitOptions extends NewPaneOptions {
	readonly size?: PaneSize;
	/** The new pane and `of` are bound: one unit. */
	readonly bound?: boolean;
}

/** How a tab is made. */
export interface NewTabOptions extends NewPaneOptions {
	/** Its index among the tabs, from 0; absent: the last. */
	readonly at?: number;
}

/** A Workspace's layout: its tabs and panes, and every call on them. */
export interface PaneLayout {
	/**
	 * Every pane of the Workspace, every tab's; undefined when it has no
	 * layout (nothing was ever shown, or its last pane closed).
	 */
	list(workspaceId: WorkspaceId): Promise<readonly Pane[] | undefined>;
	/**
	 * The panes as the tree has them now, with what the last reading said
	 * of their pages, and no round trip to a backend: what a request that
	 * only arranges panes reads. A page's facts (its program, its folder)
	 * may be as old as that reading, and none is known before the first.
	 * Undefined when it has no layout.
	 */
	known(workspaceId: WorkspaceId): readonly Pane[] | undefined;
	/**
	 * The id of every page the Workspace's tree holds now, the one each pane
	 * shows and the ones it covers (`held`, `model/layoutShape.ts`): what a
	 * record kept by a pane's id is kept for. A terminal under an Editor
	 * window is no pane of `list`, and shows again under its own id. None
	 * when the Workspace has no layout.
	 */
	held(workspaceId: WorkspaceId): readonly PageId[];
	/** What a new pane can show, by the kinds. */
	readonly kinds: NewPageKinds;
	/** A pane beside `of`, showing `what`; its id. */
	split(
		workspaceId: WorkspaceId,
		of: PageId,
		direction: LayoutDirection,
		options: SplitOptions,
	): Promise<PageId>;
	/** A new tab, showing `what`; its pane's id. */
	newTab(workspaceId: WorkspaceId, options: NewTabOptions): Promise<PageId>;
	/** Show a tab: by pane (1 first), or the next or previous one. */
	selectTab(workspaceId: WorkspaceId, tab: number | TabStep): Promise<void>;
	/** Move the tab on screen to pane `to`, or one pane on or back (round). */
	moveTab(workspaceId: WorkspaceId, to: number | TabStep): Promise<void>;
	/** Name the tab on screen; empty: its focused pane's label again. */
	renameTab(workspaceId: WorkspaceId, name: string): Promise<void>;
	/**
	 * Turn tab `tab`'s broadcast (1 first; absent: the tab on screen) on
	 * or off, or to the other of what it is; answers whether it is on now.
	 */
	broadcast(
		workspaceId: WorkspaceId,
		tab: number | undefined,
		to: SwitchWord,
	): Promise<boolean>;
	/**
	 * Show the pane's tab and give it the keyboard; a dimmed placeholder
	 * takes its page's rendering back.
	 */
	focus(workspaceId: WorkspaceId, pane: PageId): Promise<void>;
	/** The keyboard to the pane beside the active one. */
	go(workspaceId: WorkspaceId, direction: LayoutDirection): Promise<void>;
	move(workspaceId: WorkspaceId, pane: PageId, to: MoveTo): Promise<void>;
	/**
	 * All of tab `tab` (1 first) into another: beside a pane, on that side
	 * of it, or along that whole side of the tab on screen.
	 */
	joinTab(
		workspaceId: WorkspaceId,
		tab: number,
		side: LayoutDirection,
		of: PageId | undefined,
	): Promise<void>;
	/** Exchange two panes, each taking the other's spot. */
	swap(workspaceId: WorkspaceId, pane: PageId, other: PageId): Promise<void>;
	/** Rotate the split that holds the pane, each child one pane on (or back). */
	rotate(
		workspaceId: WorkspaceId,
		pane: PageId,
		reverse: boolean,
	): Promise<void>;
	resize(
		workspaceId: WorkspaceId,
		pane: PageId,
		size: { readonly width?: PaneSize; readonly height?: PaneSize },
	): Promise<void>;
	/** Make the panes of the tab on screen equal (a fixed pane keeps its size). */
	equalize(workspaceId: WorkspaceId): Promise<void>;
	/**
	 * Fix the pane's size, or free it (`model/layoutTree.ts` `fixSize`):
	 * whether it is fixed now.
	 */
	fix(workspaceId: WorkspaceId, pane: PageId, to: SwitchWord): Promise<boolean>;
	/** Fill the tab with the pane, or put it back. */
	zoom(workspaceId: WorkspaceId, pane: PageId): Promise<void>;
	/**
	 * Close panes, all or none: each owned page's kind may refuse to
	 * end it (`PageKindPort.refusal`), and then nothing closes and every
	 * refusal is said (`EndRefused`), unless `force`.
	 */
	close(
		workspaceId: WorkspaceId,
		panes: readonly PageId[],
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
	push(workspaceId: WorkspaceId, onto: string, what: PaneWhat): Promise<PageId>;
	/**
	 * What the pane shows becomes an ordinary pane to its right, with the
	 * keyboard; the pane shows what that was opened over. Refused for a
	 * pane over nothing.
	 */
	detach(workspaceId: WorkspaceId, pane: PageId): Promise<void>;
	/**
	 * A view shows another of the Workspace's pages of its kind (a
	 * browser view, another web tab), and draws it. Refused for a kind
	 * whose page its pane owns.
	 */
	retarget(workspaceId: WorkspaceId, pane: PageId, page: string): Promise<void>;
	/**
	 * The pane that holds the page of a kind `is` says yes to: the one
	 * showing it, or the one it is under.
	 */
	holder(
		workspaceId: WorkspaceId,
		of: PageKind,
		is: (page: PageEntry) => boolean,
	): Promise<PageId | undefined>;
	/** The layout as it is in the app model (`undefined`: none). */
	current(workspaceId: WorkspaceId): WorkspaceLayout | undefined;
}

/** The pane that holds Agent `agentId`'s conversation. */
export const paneOfAgent = (
	layout: Pick<PaneLayout, "holder">,
	workspaceId: WorkspaceId,
	agentId: AgentId,
): Promise<PageId | undefined> =>
	layout.holder(workspaceId, "agent", (page) => page.id === agentId);

/** Whether `pane` has the keyboard on screen. */
export const isFocused = (pane: Pane): boolean => pane.tabActive && pane.active;

/** The panes of `tab`; absent: of the tab on screen. */
export const panesOfTab = (
	panes: readonly Pane[],
	tab?: number,
): readonly Pane[] =>
	panes.filter((one) => (tab === undefined ? one.tabActive : one.tab === tab));
