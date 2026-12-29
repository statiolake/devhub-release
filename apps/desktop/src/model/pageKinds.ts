/**
 * What a pane can show: a page, by its kind (`docs/decisions/layout.md`,
 * record 2). What differs by kind is a table here: whether a page is owned by
 * its pane (`OWNED`), whether its panes are views (`VIEWS`), and which place
 * of the keys it is (`KEY_PLACE`).
 */

import { browserTabWritten, type BrowserTabId } from "./browserTabId.js";
import type { KeyRegion } from "./keybindings.js";
import { agentIdWritten, type WorkspaceId, type AgentId } from "./ids.js";
import { pageIdWritten, type PageId } from "./pageId.js";

/** What can be a page, by kind. */
export const PAGE_KINDS = [
  "terminal",
  "agent",
  "editor",
  "browser",
  "page",
  "group",
  "board",
] as const;

export type PageKind = (typeof PAGE_KINDS)[number];

/** What a page of each kind is known by in its kind: its own id there. */
interface PageNames {
  readonly terminal: PageId;
  readonly agent: AgentId;
  /** The Editor window's number. */
  readonly editor: number;
  readonly browser: BrowserTabId;
  readonly page: string;
  readonly group: string;
  readonly board: string;
}

export type PageName<K extends PageKind = PageKind> = PageNames[K];

/** A page by its kind and its id there. */
export type KindPage<K extends PageKind = PageKind> = {
  [P in K]: { readonly of: P; readonly page: PageNames[P] };
}[K];

/**
 * What a row about a page is drawn with: its kind's glyph, or the file
 * tree's own, an Editor window that shows no file.
 */
export type PageLook = PageKind | "fileTree";

/** What the pane layer calls and draws a Workspace's panes as, by the pane's or the page's id. */
export interface PaneLabels {
  /** But of those the app model names itself (`PageKindPort.nameOf`). */
  readonly labels: ReadonlyMap<PageId, string>;
  /** Of those drawn as other than their kind. */
  readonly looks: ReadonlyMap<PageId, PageLook>;
}

/** A kind of page, as a refusal names it. */
const KIND_WORDS: Readonly<Record<PageKind, string>> = {
  terminal: "ターミナル",
  agent: "エージェント",
  editor: "エディタ",
  browser: "ブラウザ",
  page: "ページ",
  group: "グループ",
  board: "ボード",
};

/** A kind of page in words (`ターミナル`); one DevHub does not know, as it came. */
export function pageKindWords(of: PageKind): string {
  return (KIND_WORDS as Readonly<Record<string, string>>)[of] ?? of;
}

/**
 * Whether a kind's page is owned by its pane: closing the pane ends
 * it, and it is never shown twice. Shared: it lives in its Workspace,
 * closing its last pane leaves it alive, and closing the thing removes
 * every pane of it.
 */
export const OWNED: Readonly<Record<PageKind, boolean>> = {
  terminal: true,
  agent: true,
  editor: true,
  browser: false,
  page: false,
  group: false,
  board: false,
};

/**
 * Whether a kind's pane is a view: a page of its own that holds the
 * Workspace's shared pages of its kind in a strip inside it and shows one
 * of them (a browser view and its web tabs), the leaf's `page` saying
 * which. Which one it shows is the view's own content, as a browser's tab
 * is: a view shows another (`retarget`) — the strip pressed, a page
 * brought forward in it, the one it showed closed — and stays the same
 * pane. No other pane ever shows another page: a page mounted in a pane
 * is never replaced (`docs/decisions/layout.md`, "A pane's page is never
 * replaced"); what is shown anew gets a pane of its own.
 */
export const VIEWS: Readonly<Record<PageKind, boolean>> = {
  terminal: false,
  agent: false,
  editor: false,
  browser: true,
  page: false,
  group: false,
  board: false,
};

/**
 * The place of the key table (`model/keybindings.ts`) a key typed in a page
 * is looked up in, beside `global`; one typed in a terminal is `terminal`'s
 * whatever it is drawn in (an Agent's).
 *
 * - `agents`: where the person works with Agents. A group's chat is typed to
 *   them as a conversation is, and the board is the Orchestrator's screen,
 *   which is that place before its Workspace is open too.
 * - `pageHost`: a browser's page has a place of its own (`browser`); this is
 *   its pane's chrome.
 * - none: an extension's page. Its keys are the extension's, and of DevHub's
 *   only those of `global` reach it.
 */
export const KEY_PLACE: Readonly<
  Record<PageKind, Exclude<KeyRegion, "browser" | "preview"> | undefined>
> = {
  terminal: "terminal",
  agent: "agents",
  editor: "editor",
  browser: "pageHost",
  page: undefined,
  group: "agents",
  board: "agents",
};

/**
 * A page in a pane: the id it is held by, its kind, and the page itself
 * when that is not this id (an Agent's id, a browser tab's, an extension's
 * page's; absent for a terminal, whose PTY has its id, and an Editor window,
 * which is its id).
 */
export type PageRef<K extends PageKind = PageKind> = {
  [P in K]: {
    readonly id: PageId;
    readonly of: P;
    readonly page?: PageNames[P];
  };
}[K];

/** A page as its Workspace knows it: whose, of which kind, and the page's own id in that kind. */
export type PlacedPage<K extends PageKind = PageKind> = KindPage<K> & {
  readonly workspaceId: WorkspaceId;
};

/**
 * Page `page` of kind `of` as one value, and as a pane's entry `id`: the two
 * came from one page, which is where their agreeing is known.
 */
export function kindPage(of: PageKind, page: PageName): KindPage {
  return { of, page } as KindPage;
}
export function pageRef(id: PageId, of: PageKind, page?: PageName): PageRef {
  return (
    page === undefined || page === id ? { id, of } : { id, of, page }
  ) as PageRef;
}

/** The page a pane's entry holds: the one it names, else its own id. */
export function pageHeld(page: PageRef): PageName {
  return page.page ?? page.id;
}

/**
 * A page's id as it is written outside: a kept layout's `page`, `pane list
 * --json`'s, and a selector typed at the command line (`editor:3`). Read back
 * by `pageWritten`.
 */
export function pageText(page: PageName): string {
  return String(page);
}

/** The page of kind `of` written as `text`; undefined: no page of it is written so. */
export function pageWritten(of: PageKind, text: string): KindPage | undefined {
  const page = ((): PageName | undefined => {
    switch (of) {
      case "terminal":
        return pageIdWritten(text);
      case "agent":
        return agentIdWritten(text);
      case "editor":
        return /^[0-9]+$/u.test(text) ? Number(text) : undefined;
      case "browser":
        return browserTabWritten(text);
      case "page":
      case "group":
      case "board":
        return text;
    }
  })();
  return page === undefined ? undefined : kindPage(of, page);
}

/** The pane a page is held in that is its pane (a terminal, an Editor window): the page has the pane's id. */
export function paneOfPage(page: PageName): PageId {
  const pane = pageIdWritten(page);
  if (pane === undefined)
    throw new Error(`DevHub bug: ${JSON.stringify(page)} is no pane's id`);
  return pane;
}

/** The Agent whose page it is: such a page is held by its Agent's id. Undefined: another kind's. */
export function agentOnPage(ref: PageRef | KindPage): AgentId | undefined {
  if (ref.of !== "agent") return undefined;
  return agentIdWritten("id" in ref ? pageHeld(ref) : ref.page);
}

/** The one of `agents` whose page it is, with what is said of it there; undefined: none of theirs. */
export function agentOfPage<A extends { readonly id: AgentId }>(
  ref: PageRef | KindPage,
  agents: readonly A[],
): A | undefined {
  const id = agentOnPage(ref);
  return id === undefined ? undefined : agents.find((one) => one.id === id);
}

/**
 * Which page of a Workspace it is, as one string: its kind and what it is held
 * by. Two panes with one key show the same page. How it is spelled is known
 * here alone; no kind has a `:` in its name, so two pages never share one.
 */
export function pageOfKind(of: PageKind, page: PageName): string {
  return `${of}:${String(page)}`;
}

/** The page a pane's entry holds, by that key. */
export function pageOfRef(ref: PageRef): string {
  return pageOfKind(ref.of, pageHeld(ref));
}

/** Whether two are the same page of the same kind. */
export function sameKindPage(one: KindPage, other: KindPage): boolean {
  return one.of === other.of && one.page === other.page;
}

/** Whether a pane's entry holds page `page` of a kind. */
export function holdsPage(ref: PageRef, of: PageKind, page: PageName): boolean {
  return ref.of === of && pageHeld(ref) === page;
}

/**
 * The same over every Workspace's pages: the key what a page says of itself
 * (its status items, its marks) is kept by, and its region (`regionKey`).
 */
export function pageKey(
  workspaceId: WorkspaceId,
  of: PageKind,
  page: PageName,
): string {
  return `page:${workspaceId}:${pageOfKind(of, page)}`;
}
