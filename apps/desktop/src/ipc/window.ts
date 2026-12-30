/**
 * The window as main keeps it and its document draws it
 * (`docs/window-and-pages.md`). The document's alone.
 */

import type { NavigationDirection } from "../model/navigationHistory.js";
import type { WorkspaceId } from "../model/ids.js";
import { type PageKind, PAGE_KINDS } from "../model/page.js";
import type {
	ChildIdentity,
	LayoutState,
	WorkspaceTree,
} from "../model/windowLayout.js";
import { browserTab, type BrowserTabRef } from "./browser.js";
import { call, family, nothing, push, send, state } from "./calls.js";
import {
	either,
	finite,
	flag,
	kindsOf,
	listOf,
	oneOf,
	optional,
	record,
	recordOf,
	type Taken,
	takes,
	text,
	whole,
} from "./takes.js";

export interface ChordKeysWire {
	/** As `describeKeys` writes them. */
	readonly keys: string;
	/** The digits that, typed next, select the row of the Sidebar they number: 0 is Scratch. */
	readonly digits: readonly number[];
}

/**
 * A Workspace's page host (`side`) or Editor, as one mount of it in the
 * window's document (`main/shell/regionInstances.ts`). `instance` is the key
 * every request and push of that region carries. A request that names an
 * instance main has ended is refused, so a region that went cannot be mistaken
 * for the one made in its place.
 */
export interface RegionInstanceWire {
	readonly workspaceId: WorkspaceId;
	readonly instance: number;
}

export function treeOf(
	arrangement: WindowArrangementWire | undefined,
	workspaceId: WorkspaceId,
): WorkspaceTree | undefined {
	return arrangement?.trees.find((one) => one.workspaceId === workspaceId);
}

/** What `shell/window/arrangement.tsx` lays out. */
export interface WindowArrangementWire {
	readonly state: LayoutState;
	/**
	 * Every Workspace's layout tree, by its editor key: the one on screen
	 * shown, every other kept, hidden, but those whose pages are discarded
	 * (`WorkspaceTree.discarded`, `main/shell/livePages.ts`).
	 */
	readonly trees: readonly WorkspaceTree[];
	readonly sides: readonly RegionInstanceWire[];
	readonly editors: readonly RegionInstanceWire[];
}

/** Where the document is to put its focus: the region `keyboardChild` answers. */
export interface KeyboardPlacementWire {
	readonly identity: ChildIdentity;
	/**
	 * Said back once the focus is there (`keyboardLanded`); the keys typed until
	 * then wait in main (`main/shell/heldKeys.ts`).
	 */
	readonly sequence: number;
}

/**
 * A placement as main says it. `times`: how often it has placed the keyboard,
 * since the same one said again puts back a focus the document lost.
 */
export interface KeyboardPlacedWire extends KeyboardPlacementWire {
	readonly times: number;
}

/**
 * The region that holds the document's focus: the kind of its `ChildIdentity`,
 * and of a page what it is a page of.
 */
export type FocusedRegionWire =
	| {
			readonly [K in Exclude<ChildIdentity["kind"], "page">]: {
				readonly kind: K;
			};
	  }[Exclude<ChildIdentity["kind"], "page">]
	| {
			readonly kind: "page";
			readonly pageKind: PageKind;
			/** The focus is in a terminal (an Agent's may be a conversation). */
			readonly terminal: boolean;
	  };

/**
 * Where the document's focus went, each time it moves from one region to
 * another. One the person moved it to — a click, a Tab — is also where they put
 * the keyboard: out of the Sidebar, when it is in the content. One the document
 * made, placing the keyboard where main said (`placed`), is not: told after
 * main's answer had moved on, it would take the keyboard back to where it was.
 */
export interface ContentFocusWire {
	readonly region: FocusedRegionWire;
	readonly placed: boolean;
}

/** Of `find_in_page` and its two others. */
export type FindAct = "open" | "next" | "previous";

/**
 * What finds on the page with the keyboard: nothing, the find bar (open or
 * not), or the page itself by keys of its own (an Editor's window, its `/`, `n`
 * and `N`: `own`, those of each act now, in Vim's notation). With `none`, the
 * command's key is the page's.
 */

const findHere = either(
	"what can be found here",
	oneOf("none", "closed", "open"),
	record({
		own: recordOf<Readonly<Record<FindAct, readonly string[]>>>({
			open: listOf(text),
			next: listOf(text),
			previous: listOf(text),
		}),
	}),
);
export type FindHere = Taken<typeof findHere>;

/**
 * Back or Forward asked by the mouse's side buttons over the document
 * (`shell/historyButtons.ts`).
 */
export interface HistoryAskWire {
	readonly direction: NavigationDirection;
	/** Under the pointer; over no region (a popover, a notice), `shell`. */
	readonly region: FocusedRegionWire;
	/** Of the browser pane under the pointer. */
	readonly tab: BrowserTabRef | undefined;
}

/**
 * How a landed placement held, checked once the focus has settled
 * (`shell/window/keyboard.ts`). `missed`: the document said it landed, yet the
 * focus is not in the placed region's input (the pane looks placed, its cursor
 * hollow, the keys go elsewhere): the person's to know, never placed again
 * behind their back. `held`: a check held after a miss.
 */
export type KeyboardCheckWire =
	| { readonly kind: "held" }
	| {
			readonly kind: "missed";
			/** The placement's (`regionKey`). */
			readonly region: string;
			readonly sequence: number;
			/** Where the focus is instead: the element, and its region. */
			readonly active: string;
			/** Whether the window's document has the focus at all. */
			readonly documentFocused: boolean;
			/** The region's drawn input (`data-focus-home`), if it has one. */
			readonly home: string | undefined;
			/** Milliseconds from the placement landing to the check. */
			readonly afterMs: number;
	  };

/**
 * Everything main said to the document in one turn, as `[channel, args]` in
 * order (`main/shell/documentOutbox.ts`). It is the envelope and nothing a page
 * hears, so it is in no family.
 */
export const DOCUMENT_BATCH_CHANNEL = "devhub:document-batch";

const focusedRegion = kindsOf<FocusedRegionWire, "kind">("kind", {
	shell: {},
	sidebar: {},
	agents: {},
	tree: {},
	editor: {},
	picker: {},
	page: { pageKind: oneOf(...PAGE_KINDS), terminal: flag },
});
const contentFocus = recordOf<ContentFocusWire>({
	region: focusedRegion,
	placed: flag,
});
const historyAsk = recordOf<HistoryAskWire>({
	direction: oneOf("back", "forward"),
	region: focusedRegion,
	tab: optional(browserTab),
});
const keyboardCheck = kindsOf<KeyboardCheckWire, "kind">("kind", {
	held: {},
	missed: {
		region: text,
		sequence: whole,
		active: text,
		documentFocused: flag,
		home: optional(text),
		afterMs: finite,
	},
});

export const WINDOW_CALLS = family(
	"window",
	{
		/**
		 * Answered once everything the document asks for is there. It asks for
		 * nothing before.
		 */
		started: call<() => void>({ heard: nothing }),
		/**
		 * What the window is called (`main/shell/shellTitle.ts`), for a title bar of
		 * DevHub's own.
		 */
		onWindowTitle: state<string>(),
		onWindowArrangement: state<WindowArrangementWire>(),
		onPlaceKeyboard: state<KeyboardPlacedWire>(),
		contentFocused: send<(focus: ContentFocusWire) => void>({
			heard: takes(["focus", contentFocus]),
		}),
		walkHistory: send<(ask: HistoryAskWire) => void>({
			heard: takes(["ask", historyAsk]),
		}),
		keyboardLanded: send<(sequence: number) => void>({
			heard: takes(["sequence", whole]),
		}),
		/**
		 * An input method's composition began or ended in the document: main hears of
		 * no key of one.
		 */
		compositionChanged: send<(composing: boolean) => void>({
			heard: takes(["composing", flag]),
		}),
		keyboardChecked: send<(check: KeyboardCheckWire) => void>({
			heard: takes(["check", keyboardCheck]),
		}),
		/**
		 * Escape in the Sidebar: the keyboard goes back to whatever is on screen.
		 * Main's to say where that is (`ShellWindow.focusSurface`), so it is asked
		 * rather than a `blur()` done there.
		 */
		focusSurface: call<() => void>({ heard: nothing }),
		onFocusSidebar: push<undefined>(),
		/** `undefined` once the sequence ends. */
		onChordKeys: push<ChordKeysWire | undefined>(),
		onFindInPage: push<FindAct>(),
		/** Each time it changes. */
		findHere: send<(here: FindHere) => void>({
			heard: takes(["here", findHere]),
		}),
		onFocusQuestion: push<undefined>(),
		/** Whether a question waits where the keyboard is, each time it changes. */
		questionHere: send<(there: boolean) => void>({
			heard: takes(["there", flag]),
		}),
		onFocusStatusBar: push<undefined>(),
		onResumePicker: push<undefined>(),
	},
	"window",
);
