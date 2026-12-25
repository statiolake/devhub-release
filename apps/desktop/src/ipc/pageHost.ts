/**
 * What a page host's pages and main say to each other, each page host by its
 * instance: its Workspace's browser, and what an extension's page in it asks
 * and tells the person. Its group chat is `group.ts`'s.
 */

import type {
	PageDialogType,
	DownloadState,
	BrowserHolder,
} from "../model/browserStates.js";
import type { FindStatus } from "../model/find.js";
import type { BrowserContainer } from "../model/browserContainer.js";
import type { Wording } from "../model/notice.js";
import { call, family, push, state } from "./calls.js";
import {
	flag,
	kinds,
	listOf,
	oneOf,
	optional,
	record,
	type Taken,
	takes,
	text,
	whole,
	wording,
} from "./takes.js";
import {
	quickPickRequest,
	type QuestionAnswerWire,
	type QuickPickRequestWire,
} from "./quickPick.js";

/**
 * One tab of a Workspace's browser, as its page host's strip draws it
 * (`docs/browser.md`).
 */
export interface BrowserTabWire {
	readonly id: number;
	readonly title: string;
	readonly url: string;
	readonly loading: boolean;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
	/** Its container (`model/browserContainer.ts`). */
	readonly container: BrowserContainer;
	/** What the Agent whose container it is in is called; absent: the person's. */
	readonly owner?: string;
	/**
	 * The Agent operating it, by name: its turn acted on it, until the turn
	 * ends (`model/appModel.ts` `touches`). The strip says so on the tab, and
	 * it takes none of the person's input until they take over.
	 */
	readonly actor?: string;
	/** Why its page shows nothing: the pane draws this, with a reload, in the page's place. */
	readonly problem?: BrowserPageProblemWire;
	/**
	 * Kept from the last run and not loaded yet: `url` and `title`
	 * are as they were kept, and the pane says so in the page's place. It
	 * loads once it is shown.
	 */
	readonly unloaded?: true;
	/** Its first page is loading and has not come: its page is not on screen until it has. */
	readonly awaited?: true;
	/** What the find bar found on its page, while it searches it. */
	readonly found?: FindStatus;
}

/**
 * Why a tab's page shows nothing (`docs/browser.md`). Electron draws neither
 * case itself — a failed navigation leaves an empty white document, a
 * renderer that went leaves no picture at all — so the pane says it.
 */
export type BrowserPageProblemWire =
	| {
			/** Its last main-frame navigation failed: DNS, refused, TLS, … */
			readonly kind: "failed";
			readonly url: string;
			/** Chromium's net error: -105 and `ERR_NAME_NOT_RESOLVED`. */
			readonly code: number;
			readonly error: string;
	  }
	| {
			/** Its renderer went: crashed, killed, out of memory. */
			readonly kind: "crashed";
			/** Electron's `render-process-gone` reason: `crashed`, `killed`, `oom`, … */
			readonly reason: string;
	  }
	| {
			/** Its renderer answers nothing it is given: a script that does not end. */
			readonly kind: "hung";
	  };

/** A Workspace's browser, as its page host's toolbar draws it. */
export interface BrowserChromeWire {
	/** Who has it: an Agent, or the person (they took over, or were asked). */
	readonly holder: BrowserHolder;
	/** What it did last, in its words. */
	readonly lastAction?: string;
	/** What an Agent asked the person, and which Agent, by name, while it waits for the hand-back. */
	readonly ask?: { readonly by: string; readonly text: string };
	/** CDP connections open to this browser. */
	readonly connections: number;
	readonly tabs: readonly BrowserTabWire[];
	/** The tab in front, one of `tabs` (`tabInFront`, `model/browserCommands.ts`). */
	readonly activeTab?: number;
	/** The question a page asks, for the person only. */
	readonly prompt?: BrowserPromptWire;
	readonly downloads: readonly {
		readonly id: number;
		readonly name: string;
		readonly state: DownloadState;
		readonly received: number;
		readonly total: number;
		/** Paused while the person is asked whether the site may download. */
		readonly waiting?: true;
	}[];
	/** The person's comments on elements of the pages, waiting to be sent (`docs/browser.md`, "Comments on a page"). */
	readonly comments?: BrowserCommentsWire;
}

/**
 * A question a browser pane draws over its page: what it is about, and its
 * answers, each with its word. The first goes on (an alert's OK is its only
 * one).
 */
export interface BrowserPromptWire {
	readonly id: string;
	readonly rows: readonly QuestionAnswerWire[];
	readonly subject: BrowserPromptSubject;
}

export type BrowserPromptSubject =
	| {
			readonly kind: "permission";
			/** The site; empty for a download whose page is on no site. */
			readonly origin: string;
			/** What it asks for (`model/sitePermissions.ts`): one, or the camera and the microphone together. */
			readonly permissions: readonly string[];
			/** A download's file name. */
			readonly file?: string;
	  }
	| { readonly kind: "external"; readonly url: string }
	| BrowserDialogSubject;

/**
 * A page's JavaScript dialog (`alert`, `confirm`, `prompt`) or its ask to
 * stay as it is left (`beforeunload`), as the pane's question
 * (`main/browser/pageDialogs.ts`): never a native box. Answered here by the
 * person, or by the Agent whose page it is, whichever comes first.
 */
export interface BrowserDialogSubject {
	readonly kind: "dialog";
	readonly dialogType: PageDialogType;
	/** The site that asks. */
	readonly origin: string;
	/** The page's words (empty for `beforeunload` and `resend`). */
	readonly message: string;
	/** A prompt's field at first. */
	readonly defaultText?: string;
	/** The Agent whose page it is, by name: it may answer it too. */
	readonly agent?: string;
}

/** The comments drawer under the toolbar. */
export interface BrowserCommentsWire {
	/** Picking an element in the tab in front: hover highlights, a click adds a comment, Esc stops. */
	readonly picking: boolean;
	/** Picking one element for this extension (`browser.pickElement`), by its name: not a comment of the drawer's. */
	readonly for?: string;
	readonly items: readonly BrowserCommentWire[];
	/** The Agent Send delivers to, by name; absent when the Workspace has none. */
	readonly to?: string;
	/** What the last thing done to the comments came to. */
	readonly note?: {
		readonly tone: "done" | "error";
		readonly text: string;
	};
}

/** One comment in the drawer: its number is its pin's. */
export interface BrowserCommentWire {
	readonly id: string;
	readonly n: number;
	readonly url: string;
	readonly title: string;
	readonly tag: string;
	readonly text: string;
	readonly selector: string;
	readonly comment: string;
	/**
	 * `here`: on the page in front and drawn there (its pin is where it is);
	 * `undrawn`: in that page, and not drawn; `gone`: the page no longer has
	 * it; `unreachable`: the iframe it was picked in now holds a page the
	 * debugger does not see, another site's; `elsewhere`: on another page.
	 */
	readonly where: "here" | "undrawn" | "gone" | "unreachable" | "elsewhere";
}

/** What a Workspace's browser panes draw: its browser's chrome (`BrowserPage`). */
export interface PageHostWire {
	readonly workspaceId: string;
	readonly browser: BrowserChromeWire;
}

/**
 * Something the person did in a page host's page that acts on what was
 * pressed (a tab, a prompt, a comment) or answers what is in front of it
 * (the Agent's driving). A browser pane's acts on its page — Back, reload,
 * a new tab, … — are commands (`BrowserCommandId`), which its buttons run
 * as its keys do.
 */
const hostAction = kinds("kind", {
	navigate: { url: text },
	"select-tab": { id: whole },
	"close-tab": { id: whole },
	"move-tab": { id: whole, index: whole },
	"take-over": {},
	/** `words`: what the Agent is told with it, if anything. */
	"hand-back": { words: optional(text) },
	decline: { words: text },
	/** `word`: of the row pressed. `text`: what the person typed in a page's prompt dialog. */
	"answer-prompt": { id: text, word: text, text: optional(text) },
	"show-download": { id: whole },
	"focus-page": {},
	/** The find bar over a tab's page; an empty query ends it. */
	find: { id: whole, query: text, caseSensitive: flag },
	"find-step": { id: whole, delta: oneOf(1, -1) },
	"comment-edit": { id: text, text },
	"comment-remove": { id: text },
	/** Send every comment to the Agent, with the words as the drawer has them now. */
	"comment-send": { texts: listOf(record({ id: text, text })) },
});
export type PageHostAction = Taken<typeof hostAction>;

/** A page DevHub already holds, offered while an address is typed. */
export interface KnownAddressWire {
	readonly url: string;
	/** `""` when it is not known. */
	readonly title: string;
	/** Another tab is on it, a tab went through it (its Back and Forward), or a tab on it was closed. */
	readonly from: "open" | "trail" | "closed";
}

/** What a page host's browser panes draw, and what the person did on them. */
export const PAGE_HOST_CALLS = family(
	"pageHost",
	{
		onPageHost: state<PageHostWire>(),
		act: call<(action: PageHostAction) => void>({
			heard: takes(["action", hostAction]),
		}),
		/** The pages a tab's address offers while one is typed, the likeliest first. */
		getKnownAddresses: call<(tab: number) => readonly KnownAddressWire[]>({
			heard: takes(["tab", whole]),
		}),
		/** `Cmd+L` from the page: put the keys in the address. */
		onFocusAddress: push<undefined>(),
	},
	"pageHost",
);

/** What an extension's page in a page host asks and tells the person. */
export const PAGE_HOST_PAGE_CALLS = family(
	"pageHostPage",
	{
		/**
		 * Its question in the quick pick (a row's menu, `g?`): the row's index,
		 * the text typed, or -1 when cancelled.
		 */
		askPage: call<(request: QuickPickRequestWire) => number | string>({
			heard: takes(["request", quickPickRequest]),
		}),
		/**
		 * What a view of it tells the person (a search that went round, a
		 * change refused in a read-only view): a notice, as everything DevHub
		 * says is.
		 */
		tellPage: call<(said: Wording) => void>({
			heard: takes(["said", wording]),
		}),
	},
	"pageHost",
);
