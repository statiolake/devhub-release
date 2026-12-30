/** What was last searched for with a find bar, whichever page it was over. */

import { NOTHING_SEARCHED, type Search } from "../../model/find";

let last = NOTHING_SEARCHED;

export function lastSearch(): Search {
  return last;
}

export function searchedFor(search: Search): void {
  last = search;
}
