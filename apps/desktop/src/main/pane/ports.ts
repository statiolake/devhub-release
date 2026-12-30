/**
 * What `pane` and `term` need of a Workspace's layout
 * (`docs/panes.md`): its panes (`PaneLayout`, DevHub's own tree) and
 * the kinds of page they show (`PageKindPort`). What runs in a terminal's pane
 * is reached through `pty/ptyServer.ts`.
 */

import type { ProgramEnded } from "../../model/endedWords.js";
import type {
	AgentId,
	PageId,
	PaneId,
	SplitId,
	TabId,
	WorkspaceId,
} from "../../model/ids.js";
import type { GridSize } from "../../model/geometry.js";
import type { QuickPickRowWire } from "../../ipc/quickPick.js";
import type { PageFacts } from "../../model/pageLabel.js";
import type {
	LayoutDirection,
	PaneSize,
	PaneResize,
	PaneCells,
} from "../../model/layoutPlaces.js";
import type {
	IntoTab,
	MoveTo,
	PanePlace,
	TabPlace,
} from "../../model/layoutTree.js";
import {
	isPageOf,
	PAGE_KIND,
	type Page,
	type PageFace,
	type PageGlyph,
	type PageKind,
	type PageOf,
} from "../../model/page.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import type { SwitchWord } from "../../model/layoutShape.js";
import type { WorkspacePages } from "../../model/workspacePages.js";
import type { AgentStart, PageWanted } from "../../model/paneCommands.js";
import {
	closeLines,
	type Closes,
	endLine,
	namelessWords,
} from "../../model/closing.js";
import { Refusal } from "../../model/refusal.js";
import type { LossWords, ClosingAgent } from "../../model/ongoingWork.js";
import type { AdoptedTab, PtyFront } from "../pty/ptyServer.js";
import type { NewEditorWindow } from "../../ipc/editor.js";

export interface PaneProgram extends PageFacts, Pick<PtyFront, "stopped"> {
	readonly argv: string | undefined;
	/** As its machine names it: `self` for a `devhub` run in it. */
	readonly tty: string;
	readonly ended?: ProgramEnded;
	/** The program a close would end, by name (`PtyFront.running`). */
	readonly running: string | undefined;
	/** Its shell runs in the Workspace's container (`PtySpec.context`). */
	readonly container?: true;
}

/**
 * Where a pane's things live (`docs/container-workspaces.md`, "Both shells"): a
 * new terminal opened from a pane starts there.
 */
export interface PaneContext {
	/** Absent: on the Workspace's machine. */
	readonly container?: true;
	/** The container's own path, in a container; absent: the Workspace's. */
	readonly cwd?: string;
}

export interface Pane extends PaneCells {
	/** What it shows. */
	readonly page: Page;
	/** What its tab calls it. */
	readonly label: string;
	/** `PageEntry.glyph`. */
	readonly glyph?: PageGlyph;
	/** `PageEntry.number`. */
	readonly number?: number;
	/** The pane that draws its page, where it is a dimmed placeholder for it. */
	readonly drawnAt?: PaneId;
	/** Its tab's among the Workspace's, from 0. */
	readonly tabPlace: number;
	/** Its tab is the one on screen. */
	readonly tabActive: boolean;
	/** In its tab. */
	readonly active: boolean;
	/** Before the one that has it (`back`). */
	readonly previous?: true;
	/** `pane zoom`. */
	readonly zoomed: boolean;
	readonly boundTo?: PaneId;
	/** `docs/panes.md`, "A locked tab, bound panes". */
	readonly locked?: true;
	/** `pane fix`. */
	readonly fixed?: true;
	/**
	 * What the person types in any of its tab's terminals is written to it (`pane
	 * broadcast`).
	 */
	readonly broadcast?: true;
	/** Of a pane whose page is a program in a terminal. */
	readonly program?: PaneProgram;
}

/** A `container` is refused, in words, where the Workspace has none. */
export interface NewTerminal
	extends PaneContext,
		Pick<
			Extract<PageWanted, { readonly kind: "terminal" }>,
			"command" | "keep"
		> {
	/** Never logged. */
	readonly env?: Readonly<Record<string, string>>;
	/** Its tab's label until its program sets a title (an extension's `title`). */
	readonly title?: string;
}

/** Until its program says a title, also once it has ended. Empty: the shell. */
export const givenTitle = (terminal: NewTerminal): string =>
	terminal.title ?? terminal.command.join(" ");

/** What a new page is made of, by its kind. */
export type NewPageStart =
	| { readonly kind: "terminal"; readonly terminal: NewTerminal }
	/** Its profile and what goes with it. */
	| { readonly kind: "agent"; readonly agent: AgentStart }
	/** Its buffer and the window it is split from. */
	| { readonly kind: "editor"; readonly editor: NewEditorWindow }
	/** `url` absent: a blank one. */
	| { readonly kind: "browser"; readonly url?: string };

export type StartOf<K extends PageKind> = Extract<
	NewPageStart,
	{ readonly kind: K }
>;

/** `existing`: a page that lives in the Workspace, shown here too. */
export type PaneWhat =
	| { readonly kind: "new"; readonly start: NewPageStart }
	| { readonly kind: "existing"; readonly page: Page };

/** A page, and what its kind says of it now. */
export interface PageEntry<K extends PageKind = PageKind> {
	readonly page: PageOf<K>;
	/** What a pane showing it is called. */
	readonly label: string;
	/** Of one drawn as other than its kind (the file tree). */
	readonly glyph?: PageGlyph;
	/** What a person calls it by among its kind's (an Editor window, a web tab). */
	readonly number?: number;
	/** What tells it from another of that label (a web page's address). */
	readonly detail?: string;
	readonly program?: PaneProgram;
	/** A terminal an earlier DevHub laid out: the tab it was in. */
	readonly adopted?: AdoptedTab;
}

export const entryFace = ({ page, label, glyph }: PageEntry): PageFace => ({
	label,
	glyph: glyph ?? page.content.kind,
});

export interface MakeRequest<K extends PageKind> {
	readonly start: StartOf<K>;
	/** The pane's. */
	readonly size: GridSize;
}

/** How a kind's new page and its pane come to be. */
export type Making<K extends PageKind> =
	/**
	 * Its pane is laid out at once, what draws the page waits for it
	 * (`TreeLayout.made`), and the pane leaves again if the making fails, so that
	 * a key that makes a pane is answered in the next frame, not after the
	 * backend's round trips (`docs/pane-motion.md`, "The card first").
	 */
	| {
			readonly kind: "laid-first";
			page(): PageOf<K>;
			/** What the page will be called; undefined: not known before it is there. */
			called(workspaceId: WorkspaceId, start: StartOf<K>): string | undefined;
			make(
				workspaceId: WorkspaceId,
				page: PageOf<K>,
				request: MakeRequest<K>,
			): Promise<void>;
	  }
	| {
			readonly kind: "made-first";
			make(
				workspaceId: WorkspaceId,
				request: MakeRequest<K>,
			): Promise<PageOf<K>>;
	  }
	/** The app model lays the page out as it makes it. */
	| {
			readonly kind: "by-model";
			make(
				workspaceId: WorkspaceId,
				start: StartOf<K>,
				place: PanePlace,
			): Promise<PageId>;
	  };

/**
 * One thing a kind can make on demand, a row of the picker (`--choose`), with
 * everything its creation needs, so that choosing it makes it at once.
 */
export interface Variant
	extends Partial<
		Pick<
			QuickPickRowWire,
			"label" | "english" | "detail" | "session" | "unavailable"
		>
	> {
	readonly start: NewPageStart;
	/** Where it is not its kind's glyph. */
	readonly glyph?: PageGlyph;
	/** Its word among its kind's; absent: the kind's plain new one. */
	readonly word?: string;
	/**
	 * Choosing it goes to what is open already rather than making it again (a
	 * session an open Agent is on). Asked as it is chosen: true when it went, and
	 * nothing is to be made.
	 */
	readonly goes?: () => boolean;
}

/** The word that answers its row, for the picker and the CLI alike. */
export function variantWord({ start, word }: Variant): string {
	const { typed } = PAGE_KIND[start.kind];
	return word === undefined ? `new:${typed}` : `new:${typed}:${word}`;
}

/** One kind of page, to the layout. */
export interface PageKindPort<K extends PageKind = PageKind> {
	readonly kind: K;
	/** Absent: the kind makes none on demand. */
	readonly making?: Making<K>;
	/**
	 * Every one in the Workspace now. `known`: those the Workspace has, each to be
	 * answered as it is; one it has not yet comes as a new page.
	 */
	pages(
		workspaceId: WorkspaceId,
		known: readonly PageOf<K>[],
	): Promise<readonly PageEntry<K>[]>;
	/**
	 * Where the app model holds its pages' names (an Agent's): asked each time,
	 * so that a name changed there is changed here. Absent: `PageEntry.label`.
	 */
	nameOf?(page: PageOf<K>): string | undefined;
	/**
	 * Make `page` again, it having gone while DevHub was not running (the machine
	 * restarted). Rejects, with the reason, when it cannot be. Absent: such a
	 * pane leaves.
	 */
	again?(
		workspaceId: WorkspaceId,
		page: PageOf<K>,
		size: GridSize,
	): Promise<void>;
	/**
	 * What another like `page` is, for a new pane (`--same`,
	 * `docs/keybindings.md` "Three ways to open"); `tab`: a tab of its own.
	 * Absent, for a kind that lives in its Workspace: the same page, shown there
	 * too.
	 */
	same?(workspaceId: WorkspaceId, page: PageEntry<K>, tab: boolean): PaneWhat;
	/** Absent, or undefined: the Workspace's default. */
	context?(
		workspaceId: WorkspaceId,
		page: PageEntry<K>,
	): PaneContext | undefined;
	/** Absent, for a kind that makes one: its plain new one. */
	variants?(workspaceId: WorkspaceId): Promise<readonly Variant[]>;
	/**
	 * What it can make by going on with something from before (an Agent's earlier
	 * sessions), newest first: rows of the same picker, after the new ones.
	 * Rejects with the reason when it cannot be read.
	 */
	resumable?(workspaceId: WorkspaceId): Promise<readonly Variant[]>;
	/**
	 * What ending it would lose that the person has not been told about;
	 * undefined: it may end. `closing`: every page of the kind that ends with it,
	 * since what they share is lost only when every one of them ends. Absent: its
	 * end never loses anything.
	 */
	refusal?(
		workspaceId: WorkspaceId,
		page: PageEntry<K>,
		closing: readonly PageOf<K>[],
	): EndLoss | undefined;
	/**
	 * Close it, asking the person first by the kind's own question, which its
	 * other faces ask too (an Agent's row). Absent: the pane's question asks.
	 */
	askEnd?(page: PageOf<K>): void;
	/**
	 * What opening `page` again needs, once the person has closed its pane
	 * (`model/recentlyClosed.ts`); undefined: there is nothing to open again (an
	 * unnamed buffer), or another record holds it (an Agent's own).
	 */
	closed?(
		workspaceId: WorkspaceId,
		page: PageEntry<K>,
	): ClosedPageRecord | undefined;
	/**
	 * End it: its pane closed. Unless `forced`, what has come up since nothing
	 * refused it is not lost with it. Absent, for a kind that lives in its
	 * Workspace: the page is there still.
	 */
	end?(
		workspaceId: WorkspaceId,
		page: PageOf<K>,
		forced: boolean,
	): Promise<void>;
}

export type AnyPageKindPort = {
	readonly [K in PageKind]: PageKindPort<K>;
}[PageKind];

/**
 * What ending a page would lose. `said`: the CLI's clause (English), which
 * `--force` answers; `shown`: the person's in the window, a Japanese noun
 * phrase.
 */
export interface EndLoss extends LossWords {
	/**
	 * It is changes not saved, lost for good; anything else is at work and stops.
	 * `save` absent: there is no file to write them to.
	 */
	readonly unsaved?: { readonly save?: () => Promise<void> };
	/** Its work stops, and what comes back is said (`agentsComeBack`). */
	readonly agent?: ClosingAgent;
}

export interface EndRefusal {
	readonly paneId: PaneId;
	readonly label: string;
	readonly reason: EndLoss;
}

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
 * Nothing was closed. The person's own close in the window is asked about
 * instead (`PaneService.closePanes`).
 */
export class EndRefused extends Refusal {
	constructor(readonly refusals: readonly EndRefusal[]) {
		super(
			`nothing was closed: ${refusals
				.map((one) => `${one.paneId} (${one.label}): ${one.reason.said}`)
				.join(
					"; ",
				)}. --force closes ${refusals.length === 1 ? "it" : "them"} anyway.`,
			`閉じませんでした。\n${closeLines(closesOf(refusals))}`,
		);
	}
}

/**
 * What a new pane shows, said again from its pane of origin as read just before
 * its page is made. `what` was worked out from the tree as known
 * (`PaneLayout.known`), so that the pane could be laid out at once, and a
 * page's facts there may be old (the folder a shell has since changed to).
 * `panes` are those of the origin's kind, the one reading a new page waits for.
 * The kind is `what`'s.
 */
export type FreshWhat = (panes: readonly Pane[]) => PaneWhat;

/**
 * Told a new pane's page once the tree holds it and, for a terminal, before its
 * program starts: who opened it is recorded before that program can ask
 * anything of DevHub.
 */
export type LaidOut = (page: Page) => void;

/** By the kinds (`PageKinds`), each through its port's member of the name. */
export interface NewPageKinds {
	variants(workspaceId: WorkspaceId): Promise<readonly Variant[]>;
	resumable(workspaceId: WorkspaceId): Promise<readonly Variant[]>;
	/** Those that live in the Workspace. */
	showable(workspaceId: WorkspaceId): Promise<readonly PageEntry[]>;
	/** Every one of the kind the Workspace has now. */
	pages(
		workspaceId: WorkspaceId,
		kind: PageKind,
	): Promise<readonly PageEntry[]>;
	same(workspaceId: WorkspaceId, pane: Pane, tab: boolean): PaneWhat;
	/** False: its page has no question of its own, or loses nothing. */
	askEnd(workspaceId: WorkspaceId, pane: Pane): boolean;
	closed(workspaceId: WorkspaceId, pane: Pane): ClosedPageRecord | undefined;
	context(workspaceId: WorkspaceId, pane: Pane): PaneContext;
}

export interface NewPaneOptions {
	readonly focus: boolean;
	readonly what: PaneWhat;
	readonly fresh?: FreshWhat;
	readonly laid?: LaidOut;
}

export interface SplitOptions extends NewPaneOptions {
	readonly size?: PaneSize;
	/** One unit. */
	readonly bound?: boolean;
}

export interface NewTabOptions extends NewPaneOptions {
	/** Among the tabs, from 0; absent: the last. */
	readonly at?: number;
}

export interface PaneLayout {
	/**
	 * Every tab's. Undefined when it has no layout (nothing was ever shown, or
	 * its last pane closed).
	 */
	list(workspaceId: WorkspaceId): Promise<readonly Pane[] | undefined>;
	/**
	 * The panes as the tree has them now, with what the last reading said of
	 * their pages, and no round trip to a backend: what a request that only
	 * arranges panes reads. A page's facts (its program, its folder) may be as
	 * old as that reading, and none is known before the first.
	 */
	known(workspaceId: WorkspaceId): readonly Pane[] | undefined;
	/**
	 * Every page its tree holds now, shown or covered. A terminal under an Editor
	 * window is no pane's page in `list`, and shows again.
	 */
	held(workspaceId: WorkspaceId): readonly PageId[];
	readonly kinds: NewPageKinds;
	split(
		workspaceId: WorkspaceId,
		besideId: PaneId,
		direction: LayoutDirection,
		options: SplitOptions,
	): Promise<PaneId>;
	newTab(workspaceId: WorkspaceId, options: NewTabOptions): Promise<PaneId>;
	selectTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>;
	/** The tab on screen. */
	moveTab(workspaceId: WorkspaceId, to: TabPlace): Promise<void>;
	/** Empty: its focused pane's label again. */
	renameTab(workspaceId: WorkspaceId, name: string): Promise<void>;
	/** Whether it is on now. */
	broadcast(
		workspaceId: WorkspaceId,
		tabId: TabId,
		to: SwitchWord,
	): Promise<boolean>;
	/**
	 * Show the pane's tab and give it the keyboard; a dimmed placeholder takes
	 * its page's rendering back.
	 */
	focus(workspaceId: WorkspaceId, paneId: PaneId): Promise<void>;
	go(workspaceId: WorkspaceId, direction: LayoutDirection): Promise<void>;
	move(workspaceId: WorkspaceId, paneId: PaneId, to: MoveTo): Promise<void>;
	/** All of tab `tabId` into another. */
	joinTab(workspaceId: WorkspaceId, tabId: TabId, to: IntoTab): Promise<void>;
	swap(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		otherId: PaneId,
	): Promise<void>;
	/** The split that holds the pane, each child one place on (or back). */
	rotate(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		reverse: boolean,
	): Promise<void>;
	resize(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		size: PaneResize,
	): Promise<void>;
	/** Its children's shares, in their order. */
	divide(
		workspaceId: WorkspaceId,
		splitId: SplitId,
		sizes: readonly number[],
	): Promise<void>;
	/** Of the tab on screen; a fixed pane keeps its size. */
	equalize(workspaceId: WorkspaceId): Promise<void>;
	/** Whether it is fixed now. */
	fix(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		to: SwitchWord,
	): Promise<boolean>;
	/** Fill the tab with the pane, or put it back. */
	zoom(workspaceId: WorkspaceId, paneId: PaneId): Promise<void>;
	/**
	 * All or none: where a kind refuses to end one (`PageKindPort.refusal`),
	 * nothing closes and every refusal is said (`EndRefused`), unless `force`.
	 */
	close(
		workspaceId: WorkspaceId,
		paneIds: readonly PaneId[],
		force: boolean,
		/**
		 * Only what each shows ends, and what it was opened over is shown again; a
		 * pane with nothing under closes.
		 */
		top?: boolean,
		/** Though bound. */
		alone?: boolean,
	): Promise<void>;
	/** What the pane showed is kept under it until the new thing ends. Its id. */
	push(
		workspaceId: WorkspaceId,
		ontoId: PaneId,
		what: PaneWhat,
	): Promise<PaneId>;
	/**
	 * What the pane shows becomes an ordinary pane to its right, with the
	 * keyboard. Refused for a pane over nothing.
	 */
	detach(workspaceId: WorkspaceId, paneId: PaneId): Promise<void>;
	/**
	 * It shows another page of its strip (`PAGE_KIND`), and draws it. Refused for
	 * a pane without one.
	 */
	turnTo(
		workspaceId: WorkspaceId,
		paneId: PaneId,
		pageId: PageId,
	): Promise<void>;
	/** The pane that shows the page `is` says yes to, or that it is under. */
	holder(
		workspaceId: WorkspaceId,
		kind: PageKind,
		is: (page: PageEntry) => boolean,
	): Promise<PaneId | undefined>;
	pages(workspaceId: WorkspaceId): WorkspacePages;
}

/** Shown there, or covered. */
export const paneOfAgent = (
	layout: Pick<PaneLayout, "holder">,
	workspaceId: WorkspaceId,
	agentId: AgentId,
): Promise<PaneId | undefined> =>
	layout.holder(
		workspaceId,
		"agent",
		({ page }) => isPageOf(page, "agent") && page.content.agentId === agentId,
	);

export const isFocused = (pane: Pane): boolean => pane.tabActive && pane.active;

export const panesOnScreen = (panes: readonly Pane[]): readonly Pane[] =>
	panes.filter((one) => one.tabActive);

export const panesWith = (
	panes: readonly Pane[],
	tabId: TabId,
): readonly Pane[] => panes.filter((one) => one.tabId === tabId);
