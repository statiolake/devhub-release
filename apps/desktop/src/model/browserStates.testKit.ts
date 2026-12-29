/** A whole one of what `model/browserStates.ts` declares, for the tests that make them. */

import { aBrowserTabId } from "./ids.testKit.js";
import type { ShownTab } from "./browserStates.js";

/** A whole `ShownTab`: a test names what its case is about. */
export const aShownTab = (
  over: Pick<ShownTab, "container"> & Partial<ShownTab>,
): ShownTab => ({
  id: aBrowserTabId(0),
  title: "",
  url: "https://example.com/",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  ...over,
});
