/**
 * What a page host's pages and main say to each other, each page host by its
 * instance: its Workspace's browser, and what an extension's page in it asks
 * and tells the person. Its group chat is `group.ts`'s.
 */

import type { PageId, WorkspaceId } from "../model/ids.js";
import type {
	PageAddress,
	PageDialogAsk,
	DownloadState,
	ShownBrowser,
	BrowserHold,
} from "../model/browserStates.js";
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
	page,
} from "./takes.js";
import {
	quickPickRequest,
	type QuestionAnswerWire,
	type PickAnswer,
	type QuickPickRequestWire,
} from "./quickPick.js";
import type { PickedElement } from "../../../../packages/extension-api/devhub.js";

export const NO_COMMENTS_TO = "送信先が決まりません。";

export interface BrowserDownloadWire {
	readonly id: number;
	readonly name: string;
	readonly state: DownloadState;
	readonly received: number;
	readonly total: number;
	/** Paused while the person is asked whether the site may download (`DOWNLOAD_PERMISSION`): nothing is saved until they allow it. */
	readonly waiting?: true;
}

export interface BrowserChromeWire extends ShownBrowser, BrowserHold {
	/** While the Agent waits for the hand-back; `by`: its name. */
	readonly ask?: { readonly by: string; readonly text: string };
	/** For the person only. */
	readonly prompt?: BrowserPromptWire;
	readonly downloads: readonly BrowserDownloadWire[];
	/** Waiting to be sent (`docs/browser.md`, "Comments on a page"). */
	readonly comments?: BrowserCommentsWire;
}

/**
 * Drawn over the page. The first answer goes on (an alert's OK is its only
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
 * A page's JavaScript dialog or its ask to stay as it is left, as the pane's
 * question (`main/browser/pageDialogs.ts`). Answered here by the person, or by
 * the Agent whose page it is, whichever comes first.
 */
export interface BrowserDialogSubject extends PageDialogAsk {
	readonly kind: "dialog";
	/** The Agent whose page it is, by name. */
	readonly agent?: string;
}

export const CHOOSE_COMMENTS_TO =
	"会話のできるエージェントを始めるか、送る相手を一度選んでください";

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
export interface BrowserCommentWire
	extends Pick<PickedElement, "url" | "title" | "tag" | "text" | "selector"> {
	readonly id: string;
	readonly n: number;
	readonly comment: string;
	/**
	 * `here`: on the page in front and drawn there (its pin is where it is);
	 * `undrawn`: in that page, and not drawn; `gone`: the page no longer has
	 * it; `unreachable`: the iframe it was picked in now holds a page the
	 * debugger does not see, another site's; `elsewhere`: on another page.
	 */
	readonly where: "here" | "undrawn" | "gone" | "unreachable" | "elsewhere";
}

export interface PageHostWire {
	readonly workspaceId: WorkspaceId;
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
	"select-tab": { pageId: page },
	"close-tab": { pageId: page },
	"toggle-mute": { pageId: page },
	"move-tab": { pageId: page, index: whole },
	"take-over": {},
	/** `words`: what the Agent is told with it, if anything. */
	"hand-back": { words: optional(text) },
	decline: { words: text },
	/** `word`: of the row pressed. `text`: what the person typed in a page's prompt dialog. */
	"answer-prompt": { id: text, word: text, text: optional(text) },
	"show-download": { id: whole },
	"focus-page": {},
	/** An empty query ends it. */
	find: { pageId: page, query: text, caseSensitive: flag },
	"find-step": { pageId: page, delta: oneOf(1, -1) },
	"comment-edit": { id: text, text },
	"comment-remove": { id: text },
	/** Send every comment to the Agent, with the words as the drawer has them now. */
	"comment-send": { texts: listOf(record({ id: text, text })) },
});
export type PageHostAction = Taken<typeof hostAction>;

export interface KnownAddressWire extends PageAddress {
	/** Another tab is on it, a tab went through it (its Back and Forward), or a tab on it was closed. */
	readonly from: "open" | "trail" | "closed";
}

export const PAGE_HOST_CALLS = family(
	"pageHost",
	{
		onPageHost: state<PageHostWire>(),
		act: call<(action: PageHostAction) => void>({
			heard: takes(["action", hostAction]),
		}),
		/** The pages a tab's address offers while one is typed, the likeliest first. */
		getKnownAddresses: call<(pageId: PageId) => readonly KnownAddressWire[]>({
			heard: takes(["pageId", page]),
		}),
		/** `browser_focus_address` from the page: put the keys in the address. */
		onFocusAddress: push<undefined>(),
	},
	"pageHost",
);

export const PAGE_HOST_PAGE_CALLS = family(
	"pageHostPage",
	{
		/** A row's menu's, or `g?`'s: answered as `askEditor` is (`ipc/editor.ts`). */
		askPage: call<(request: QuickPickRequestWire) => PickAnswer>({
			heard: takes(["request", quickPickRequest]),
		}),
		/** A search that went round, a change refused in a read-only view. */
		tellPage: call<(said: Wording) => void>({
			heard: takes(["said", wording]),
		}),
	},
	"pageHost",
);
