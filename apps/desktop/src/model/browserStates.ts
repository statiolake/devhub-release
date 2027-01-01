import type { PageId } from "./ids.js";
import type { BrowserContainer } from "./browserContainer.js";
import type { FindStatus } from "./find.js";

export interface PageAddress {
  readonly url: string;
  readonly title: string;
}

export const pageName = (page: PageAddress): string =>
  page.title === "" ? page.url : page.title;

export type BrowserHolder = "agent" | "person";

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

export type DownloadEnd = Exclude<DownloadState, "progressing">;

/**
 * A page's JavaScript dialog, its ask to stay as it is left (`beforeunload`),
 * or DevHub's own question before a form is sent again (`resend`).
 */
export type PageDialogType =
  | "alert"
  | "confirm"
  | "prompt"
  | "beforeunload"
  | "resend";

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
 * Why a tab's page shows nothing. Electron draws neither case itself — a failed
 * navigation leaves an empty white document, a renderer that went leaves no
 * picture at all — so the pane says it.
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
      readonly kind: "hung";
    };

export interface ShownTab extends PageAddress {
  readonly pageId: PageId;
  /** What a person and an Agent call it by; it keeps it while it is open. */
  readonly number: number;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly container: BrowserContainer;
  readonly owner?: string;
  /** The Agent operating it, by name (`docs/browser.md`, "Operated pages"). */
  readonly actor?: string;
  /** The pane draws this, with a reload, in the page's place. */
  readonly problem?: PageProblem;
  /**
   * Kept from the last run and not loaded yet: `url` and `title` are as they
   * were kept. It loads once it is shown.
   */
  readonly unloaded?: true;
  /** A popup's: no pane shows it. */
  readonly ownWindow?: true;
  /** Its first page is loading and has not come: its page is not on screen until it has. */
  readonly awaited?: true;
  /** Its page makes a sound, or is kept from making any. */
  readonly sound?: "playing" | "muted";
  /** What the find bar found on its page, while it searches it. */
  readonly found?: FindStatus;
}

export interface ShownBrowser {
  readonly tabs: readonly ShownTab[];
  readonly frontId?: PageId;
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
