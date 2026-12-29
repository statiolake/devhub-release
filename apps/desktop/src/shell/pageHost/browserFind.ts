/**
 * The find bar's search of a browser tab's page (`find/FindBar.tsx`):
 * Chromium's, in main (`main/browser/pageFind.ts`), whose answers come with
 * the pane's chrome.
 */

import type { BrowserTabId } from "../../model/browserTabId";
import type { PageHostAction } from "../../ipc/pageHost";
import {
  NOTHING_FOUND,
  type FindOptions,
  type FindStatus,
} from "../../model/find";
import type { FindEngine } from "../find/engine";

export class BrowserFind implements FindEngine {
  readonly #tab: BrowserTabId;
  readonly #act: (action: PageHostAction) => void;
  readonly #changed: () => void;
  #query = "";
  #found: FindStatus | undefined;

  constructor(
    tab: BrowserTabId,
    act: (action: PageHostAction) => void,
    changed: () => void,
  ) {
    this.#tab = tab;
    this.#act = act;
    this.#changed = changed;
  }

  setQuery(query: string, { caseSensitive }: FindOptions): void {
    if (query === "" && this.#query === "") return;
    this.#query = query;
    this.#act({ kind: "find", id: this.#tab, query, caseSensitive });
  }

  step(delta: 1 | -1): void {
    this.#act({ kind: "find-step", id: this.#tab, delta });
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
    this.setQuery("", { caseSensitive: false, word: false });
  }
}
