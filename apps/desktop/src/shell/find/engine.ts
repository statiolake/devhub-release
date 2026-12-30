/**
 * What the one find bar (`FindBar.tsx`) asks of whatever searches a page's
 * text: the drawn document (`conversation/documentFind.ts`), a terminal's
 * history (`terminal/control/find.ts`), a browser tab's page
 * (`pageHost/browserFind.ts`).
 */

import type { FindOptions, FindStatus } from "../../model/find";

export interface FindEngine {
  /**
   * Search for `query` anew. The match nearest above where the person reads
   * becomes current and is brought into view; an empty query finds nothing.
   */
  setQuery(query: string, options: FindOptions): void;
  /** Make the next match (1) or the previous (-1) current, around the ends. */
  step(delta: 1 | -1): void;
  status(): FindStatus;
  /** What is searched was drawn again: taken in before it is painted. */
  refresh?(): void;
  /** The bar closed: nothing is marked any more. */
  dispose(): void;
}

export interface FindHears {
  /** The search's status may have changed. */
  readonly changed: () => void;
  /**
   * The current match was brought on screen, here (in the window): what is
   * drawn over the page keeps clear of it. A page the bar is not over never
   * says it.
   */
  readonly shown: (at: DOMRect) => void;
}

export type StartFind = (hears: FindHears) => FindEngine | undefined;
