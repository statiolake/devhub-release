import { aPageId } from "./ids.testKit.js";
import type { ShownTab } from "./browserStates.js";

export const aShownTab = (
  over: Pick<ShownTab, "container"> & Partial<ShownTab>,
): ShownTab => ({
  pageId: aPageId("tab0"),
  number: 0,
  title: "",
  url: "https://example.com/",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  ...over,
});
