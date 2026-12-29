/**
 * What was last searched for with a find bar: the words any bar opens with
 * next, whichever page it is over, as a browser's does. They stand in its
 * field, selected, and are searched once the person asks (`FindBar`).
 */

import type { FindOptions } from "../../model/find";

export interface Search extends FindOptions {
  readonly query: string;
}

export const NOTHING_SEARCHED: Search = {
  query: "",
  caseSensitive: false,
  word: false,
};

let last = NOTHING_SEARCHED;

export function lastSearch(): Search {
  return last;
}

export function searchedFor(search: Search): void {
  last = search;
}
