import { aBrowserTabId } from "./ids.testKit.js";
import type { BrowserTabId } from "./browserTabId.js";
import { aShownTab } from "./browserStates.testKit.js";
import type { ShownTab } from "./browserStates.js";
import type { BrowserChromeWire } from "../ipc/pageHost.js";
import { FULL_SESSION } from "./browserContainer.js";

/** A browser of `count` tabs, the first in front and at a page unless `front` says otherwise. */
export function browserWith(
  front: Partial<ShownTab> = {},
  count = 1,
): BrowserChromeWire {
  const tab = (id: BrowserTabId): ShownTab =>
    aShownTab({
      id,
      title: `page ${String(id)}`,
      url: "https://example.com/",
      container: FULL_SESSION,
    });
  return {
    holder: "agent",
    connections: 0,
    tabs: Array.from({ length: count }, (_, at) => ({
      ...tab(aBrowserTabId(at + 1)),
      ...(at === 0 ? front : {}),
    })),
    activeTab: aBrowserTabId(1),
    downloads: [],
  };
}
