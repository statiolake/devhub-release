import { aPageId } from "./ids.testKit.js";
import { aShownTab } from "./browserStates.testKit.js";
import type { ShownTab } from "./browserStates.js";
import type { BrowserChromeWire } from "../ipc/pageHost.js";
import { FULL_SESSION } from "./browserContainer.js";

export function browserWith(
  front: Partial<ShownTab> = {},
  count = 1,
): BrowserChromeWire {
  const tab = (number: number): ShownTab =>
    aShownTab({
      pageId: aPageId(`tab${String(number)}`),
      number,
      title: `page ${String(number)}`,
      url: "https://example.com/",
      container: FULL_SESSION,
    });
  return {
    holder: "agent",
    connections: 0,
    tabs: Array.from({ length: count }, (_, at) => ({
      ...tab(at + 1),
      ...(at === 0 ? front : {}),
    })),
    frontId: aPageId("tab1"),
    downloads: [],
  };
}
