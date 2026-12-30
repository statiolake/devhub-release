/**
 * A page: something a person can look at, in whatever pane or in none
 * (`docs/domain.md`, "Pages and panes"). What follows from a page's kind is one
 * table here (`PAGE_KIND`).
 */

import type { Brand } from "./brand.js";
import { type AgentId, type PageId, type PtyId } from "./ids.js";
import type { KeyRegion } from "./keybindings.js";

/** An extension, by its repository. */
export type ExtensionKey = Brand<string, "ExtensionKey">;

/** What the settings say, by extension. */
export const byExtension = <T>(
  extensions: Readonly<Record<string, T>>,
): readonly (readonly [ExtensionKey, T])[] =>
  Object.entries(extensions) as [ExtensionKey, T][];

export type PageContent =
  | { readonly kind: "terminal"; readonly ptyId: PtyId }
  | { readonly kind: "agent"; readonly agentId: AgentId }
  /** Whoever leads (`AppModel.leader`); with nobody leading it offers Start. */
  | { readonly kind: "leader" }
  | { readonly kind: "editor" }
  | { readonly kind: "browser" }
  | { readonly kind: "extension"; readonly extension: ExtensionKey }
  | { readonly kind: "group" }
  | { readonly kind: "board" };

export type PageKind = PageContent["kind"];

export interface Page {
  readonly id: PageId;
  readonly content: PageContent;
}

/** A page known to be of a kind. */
export type PageOf<K extends PageKind> = Page & {
  readonly content: Extract<PageContent, { readonly kind: K }>;
};

interface PageKindFacts {
  /** As a sentence names it. */
  readonly word: string;
  /** As a command line has it; undefined: none asks for one. */
  readonly typed: string | undefined;
  /**
   * `pane`: it is shown in one pane and ends with it. `workspace`: it lives in
   * its Workspace, in as many panes as it is shown in and in none.
   */
  readonly livesIn: "pane" | "workspace";
  /**
   * Its pane has a strip of the Workspace's pages of the kind, and shows
   * another of them when one is chosen. A pane of any other kind of page keeps
   * the page it was made for.
   */
  readonly inStrip: boolean;
  /**
   * The place of the key table (`keybindings.ts`) a key typed in it is looked
   * up in, beside `global`; undefined: none.
   */
  readonly keyPlace: Exclude<KeyRegion, "browser" | "preview"> | undefined;
}

export const PAGE_KIND: Readonly<Record<PageKind, PageKindFacts>> = {
  terminal: {
    word: "ターミナル",
    typed: "terminal",
    livesIn: "pane",
    inStrip: false,
    keyPlace: "terminal",
  },
  agent: {
    word: "エージェント",
    typed: "agent",
    livesIn: "pane",
    inStrip: false,
    keyPlace: "agents",
  },
  editor: {
    word: "エディタ",
    typed: "editor",
    livesIn: "pane",
    inStrip: false,
    keyPlace: "editor",
  },
  browser: {
    word: "ブラウザ",
    typed: "browser",
    livesIn: "workspace",
    inStrip: true,
    // Its page has a place of its own (`browser`): this is its pane's chrome.
    keyPlace: "pageHost",
  },
  extension: {
    word: "ページ",
    typed: "page",
    livesIn: "workspace",
    inStrip: false,
    keyPlace: undefined,
  },
  group: {
    word: "グループ",
    typed: "group",
    livesIn: "workspace",
    inStrip: false,
    keyPlace: "agents",
  },
  board: {
    word: "ボード",
    typed: "board",
    livesIn: "workspace",
    inStrip: false,
    keyPlace: "agents",
  },
  leader: {
    word: "オーケストレーター",
    typed: undefined,
    livesIn: "pane",
    inStrip: false,
    keyPlace: "agents",
  },
};

export const PAGE_KINDS = Object.keys(PAGE_KIND) as readonly PageKind[];

/** `fileTree`: an Editor window that shows no file. */
export type PageGlyph = PageKind | "fileTree";

/** What a row about a page is drawn with. */
export interface PageFace {
  readonly label: string;
  readonly glyph: PageGlyph;
}

export function isPageOf<K extends PageKind>(
  page: Page,
  kind: K,
): page is PageOf<K> {
  return page.content.kind === kind;
}
