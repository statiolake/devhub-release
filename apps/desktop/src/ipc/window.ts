/**
 * The window as main keeps it and its document draws it
 * (`docs/window-and-pages.md`): what it is called, what it holds, where the
 * keyboard is and what the document says of its focus. The document's alone.
 */

import type { NavigationDirection } from "../model/navigationHistory.js";
import type { WorkspaceId } from "../model/ids.js";
import { type PageKind, PAGE_KINDS } from "../model/pageKinds.js";
import type { WorkspaceLayout } from "../model/layoutShape.js";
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

/** The keys typed of a sequence that waits for its next one. */
export interface ChordKeysWire {
	/** As `describeKeys` writes them. */
	readonly keys: string;
	/** The digits that, typed next, select the row of the Sidebar they number: 0 is Scratch. */
	readonly digits: readonly number[];
}

/**
 * A Workspace's region whose page main keeps state for — its page host
 * (`side`) or its Editor — as one mount of it in the window's document.
 *
 * `instance` is the key every request and push of that region carries, in
 * place of the page that asked (`event.sender`), which is the window's one
 * document for all of them now. Main makes one when it decides the region
 * exists and ends it when it decides it goes, or when the document starts
 * over (`main/shell/regionInstances.ts`): a request that names an instance
 * main has ended is refused, so a region that went cannot be mistaken for
 * the one made in its place.
 */
export interface RegionInstanceWire {
	readonly workspaceId: WorkspaceId;
	readonly instance: number;
}

/** A Workspace's tree as the arrangement says it. */
export function treeOf(
	arrangement: WindowArrangementWire | undefined,
	workspaceId: WorkspaceId,
): WorkspaceLayout | undefined {
	return arrangement?.trees.find((one) => one.workspaceId === workspaceId)
		?.layout;
}

/**
 * What the window holds, as main says it (`onWindowArrangement`): the
 * arrangement (`LayoutState`) and the regions it is made of. The document
 * lays each region out itself from these and its own size
 * (`model/windowLayout.ts`, `windowRegions`); main lays nothing out.
 */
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

/**
 * Where main put the keyboard (`onPlaceKeyboard`): the region `keyboardChild`
 * answers, for the document to put its focus in.
 */
export interface KeyboardPlacementWire {
	readonly identity: ChildIdentity;
	/**
	 * Which placement this is: the document says it back once its focus is
	 * there (`keyboardLanded`), and the keys typed until then wait in main
	 * (`main/shell/heldKeys.ts`).
	 */
	readonly sequence: number;
}

/**
 * A placement as main says it. Main says the same one again to put back a
 * focus the document lost (the window's own focus coming back), so how many
 * times it has placed the keyboard is part of it.
 */
export interface KeyboardPlacedWire extends KeyboardPlacementWire {
	readonly times: number;
}

/**
 * The region of the document that holds its focus (`contentFocused`): the
 * kind of its `ChildIdentity`, and of a page what it is a page of. Which
 * place of the keys it is, main says (`documentRegionOf`).
 */
export type FocusedRegionWire =
	| {
			readonly [K in Exclude<ChildIdentity["kind"], "page">]: {
				readonly kind: K;
			};
	  }[Exclude<ChildIdentity["kind"], "page">]
	| {
			readonly kind: "page";
			readonly of: PageKind;
			/** The focus is in a terminal (an Agent's may be a conversation). */
			readonly terminal: boolean;
	  };

/**
 * Where the document's focus went (`contentFocused`), each time it moves
 * from one region to another: main reads the keys' surface from it
 * (`main/shell/keySurface.ts`). One the person moved it to — a click, a
 * Tab — is also where they put the keyboard: out of the Sidebar, when it is
 * in the content. One the document made, placing the keyboard where main
 * said (`placed`), is not: told after main's answer had moved on, it would
 * take the keyboard back to where it was.
 */
export interface ContentFocusWire {
	readonly region: FocusedRegionWire;
	readonly placed: boolean;
}

/** What a find command asks of the page with the keyboard (`find_in_page`, …). */
export type FindAct = "open" | "next" | "previous";

/**
 * What finds on the page with the keyboard: nothing, the find bar (open or
 * not), or the page itself by keys of its own (an Editor's window, its `/`,
 * `n` and `N`: `own`, those of each act now, in Vim's notation). With
 * nothing to do here, the command's key is the page's.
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
 * (`walkHistory`, `shell/historyButtons.ts`): main says whose history that is
 * (`KeyboardPlace.history`).
 */
export interface HistoryAskWire {
	readonly direction: NavigationDirection;
	/** What the pointer was over; over no region (a popover, a notice), `shell`. */
	readonly region: FocusedRegionWire;
	/** The tab of the browser pane it was over. */
	readonly tab: BrowserTabRef | undefined;
}

/**
 * How a landed placement held, checked once the focus has settled
 * (`keyboardChecked`, `shell/window/keyboard.ts`). `missed`: the document
 * said it landed, yet the focus is not in the placed region's input
 * (the pane looks placed, its cursor hollow, the keys go elsewhere): the
 * person's to know, never placed again behind their back. `held`: a check
 * held after a miss.
 */
export type KeyboardCheckWire =
	| { readonly kind: "held" }
	| {
			readonly kind: "missed";
			/** The placement's region (`regionKey`) and sequence. */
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
 * order (`main/shell/documentOutbox.ts`): the preload hands each to its
 * channel's listeners, in one task. It is the envelope and nothing a page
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
	page: { of: oneOf(...PAGE_KINDS), terminal: flag },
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
		 * Answered once everything the document asks for is there. It asks
		 * for nothing before (`shell/main.tsx`).
		 */
		started: call<() => void>({ heard: nothing }),
		/**
		 * What the window is called.
		 *
		 * The name is composed in main (`shellTitle.ts`) out of the model and what
		 * the workbench on screen calls itself, and it is *the* name — the one the
		 * OS shows in Mission Control and the window menu. When DevHub draws its
		 * own title bar the page has to letter that same string, and being told it
		 * is the only way to do that without a second composition that could say
		 * something different from the window it is written on.
		 */
		onWindowTitle: state<string>(),
		/** What the window holds. */
		onWindowArrangement: state<WindowArrangementWire>(),
		/** Main placed the keyboard: the document puts its focus in that region. */
		onPlaceKeyboard: state<KeyboardPlacedWire>(),
		/** The document's focus moved to another region. */
		contentFocused: send<(focus: ContentFocusWire) => void>({
			heard: takes(["focus", contentFocus]),
		}),
		/** A side button of the mouse released over the document. */
		walkHistory: send<(ask: HistoryAskWire) => void>({
			heard: takes(["ask", historyAsk]),
		}),
		/** The focus is where placement `sequence` put it. */
		keyboardLanded: send<(sequence: number) => void>({
			heard: takes(["sequence", whole]),
		}),
		/**
		 * An input method's composition began or ended in the document: main
		 * hears of no key of one (`Modals.compositionChanged`).
		 */
		compositionChanged: send<(composing: boolean) => void>({
			heard: takes(["composing", flag]),
		}),
		/** How a landed placement held, checked once settled. */
		keyboardChecked: send<(check: KeyboardCheckWire) => void>({
			heard: takes(["check", keyboardCheck]),
		}),
		/**
		 * Hand the keyboard back to whatever is on screen.
		 *
		 * Escape in the Sidebar. It is a request to main rather than a `blur()`
		 * there, because where the keyboard goes is the window's single answer
		 * (`ShellWindow.focusSurface`), and asking it is the only way not to write
		 * a second one.
		 */
		focusSurface: call<() => void>({ heard: nothing }),
		/** `focus_sidebar`: the keys go on the Sidebar's selected row, which its page alone knows. */
		onFocusSidebar: push<undefined>(),
		/**
		 * The keys typed of a sequence that waits for its next one (`⌘Q`), as
		 * `describeKeys` writes them; `undefined` once it ends. The title bar
		 * shows them, and each row of the Sidebar a digit now selects wears it
		 * in place of its folder mark.
		 */
		onChordKeys: push<ChordKeysWire | undefined>(),
		/** A find command, for the page with the keyboard (`shell/find/finds.ts`). */
		onFindInPage: push<FindAct>(),
		/** What finding there is where the keyboard is, each time it changes. */
		findHere: send<(here: FindHere) => void>({
			heard: takes(["here", findHere]),
		}),
		/** `focus_question`, for what waits where the keyboard is (`shell/window/questionHere.ts`). */
		onFocusQuestion: push<undefined>(),
		/** Whether a question waits where the keyboard is, each time it changes. */
		questionHere: send<(there: boolean) => void>({
			heard: takes(["there", flag]),
		}),
		/** `focus_status_bar`: the keys go on the window's status bar. */
		onFocusStatusBar: push<undefined>(),
		/** `resume_picker`: the last picker closed opens as it was. */
		onResumePicker: push<undefined>(),
	},
	"window",
);
