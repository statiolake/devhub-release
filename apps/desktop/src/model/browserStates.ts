/** What a Workspace's browser is in, as main has it and a page draws it. */

import type { BrowserTabId } from "./browserTabId.js";
import type { BrowserContainer } from "./browserContainer.js";
import type { FindStatus } from "./find.js";

/** A web page, as a list says it. */
export interface PageAddress {
  readonly url: string;
  readonly title: string;
}

/** What a web page is called: its title, or its address while it has none. */
export const pageName = (page: PageAddress): string =>
  page.title === "" ? page.url : page.title;

/** Who has it: an Agent, or the person (they took over, or were asked). */
export type BrowserHolder = "agent" | "person";

/** Who has a Workspace's browser, and what the Agent does with it. */
export interface BrowserHold {
  readonly holder: BrowserHolder;
  /** What the Agent did last, in its words: `clicked button "Sign in"`. */
  readonly lastAction?: string;
  /** CDP connections open for the Agent. */
  readonly connections: number;
}

/** How a download stands, in Chromium's words. */
export type DownloadState =
  | "progressing"
  | "completed"
  | "cancelled"
  | "interrupted";

/** How one that is over ended. */
export type DownloadEnd = Exclude<DownloadState, "progressing">;

/**
 * A page's JavaScript dialog, its ask to stay as it is left (`beforeunload`),
 * or DevHub's own question before a form is sent again (`resend`): the page
 * the person reloads is the answer to one.
 */
export type PageDialogType =
  | "alert"
  | "confirm"
  | "prompt"
  | "beforeunload"
  | "resend";

/** What a page's dialog asks: main holds it, and the pane's question draws it. */
export interface PageDialogAsk {
  readonly type: PageDialogType;
  /** The page's words (none for `beforeunload` and `resend`). */
  readonly message: string;
  /** What a `prompt`'s field holds at first. */
  readonly defaultText?: string;
  /** The site that asks: the origin of the frame that opened it, else its address. */
  readonly site: string;
}

/**
 * Why a tab's page shows nothing (`docs/browser.md`). Electron draws neither
 * case itself — a failed navigation leaves an empty white document, a
 * renderer that went leaves no picture at all — so the pane says it.
 */
export type PageProblem =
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

/**
 * One tab of a Workspace's browser, as its page host's strip draws it
 * (`docs/browser.md`).
 */
export interface ShownTab extends PageAddress {
  readonly id: BrowserTabId;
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
  readonly problem?: PageProblem;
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

/** What of a Workspace's browser its commands go by (`browserCommands.ts`). */
export interface ShownBrowser {
  readonly tabs: readonly ShownTab[];
  /** The tab in front, one of `tabs` (`tabInFront`). */
  readonly activeTab?: BrowserTabId;
  /** Whether an element of the tab in front is being picked. */
  readonly comments?: { readonly picking: boolean };
}

/** Electron's words for a renderer that went, and `closed`, as a phrase. */
const PAGE_GONE: Readonly<Record<string, string>> = {
  closed: "閉じた",
  "clean-exit": "終了した",
  "abnormal-exit": "異常終了した",
  crashed: "クラッシュした",
  killed: "強制終了された",
  oom: "メモリ不足で終了した",
  "launch-failed": "起動できなかった",
  "integrity-failure": "コードの整合性チェックに失敗して終了した",
  "memory-eviction": "メモリを空けるために終了された",
};

/**
 * How a page went, for a sentence that ends with it: `閉じた`,
 * `クラッシュした`; a reason DevHub has no words for is named as it came.
 */
export function pageGoneWords(reason: string): string {
  return PAGE_GONE[reason] ?? `なくなった (${reason})`;
}
