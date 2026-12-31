/**
 * The find bar's search of a browser tab's page (`find/FindBar.tsx`):
 * Chromium's, in main (`main/browser/pageFind.ts`), whose answers come with
 * the pane's chrome.
 */

import type { PageId } from "../../model/ids";
import {
  NOTHING_FOUND,
  type FindOptions,
  type FindStatus,
  NOTHING_SEARCHED,
} from "../../model/find";
import type { FindEngine } from "../find/engine";
import type { BrowserPaneProps } from "./BrowserPage";

export class BrowserFind implements FindEngine {
  readonly #tab: PageId;
  readonly #act: BrowserPaneProps["act"];
  readonly #changed: () => void;
  #query = "";
  #found: FindStatus | undefined;

  constructor(
    tabId: PageId,
    act: BrowserPaneProps["act"],
    changed: () => void,
  ) {
    this.#tab = tabId;
    this.#act = act;
    this.#changed = changed;
  }

  setQuery(query: string, { caseSensitive }: FindOptions): void {
    if (query === "" && this.#query === "") return;
    this.#query = query;
    this.#act({ kind: "find", pageId: this.#tab, query, caseSensitive });
  }

  step(delta: 1 | -1): void {
    this.#act({ kind: "find-step", pageId: this.#tab, delta });
  }

  /** What main says it found on the page. */
  found(found: FindStatus | undefined): void {
    this.#found = found;
    this.#changed();
  }

  status(): FindStatus {
    if (this.#query === "") return NOTHING_FOUND;
    return this.#found ?? { ...NOTHING_FOUND, complete: false };
  }

  dispose(): void {
    this.setQuery(NOTHING_SEARCHED.query, NOTHING_SEARCHED);
  }
}
