import type { BrowserChromeWire, BrowserTabWire } from "../ipc/pageHost.js";
import { FULL_SESSION } from "./browserContainer.js";

/** A browser of `count` tabs, the first in front and at a page unless `front` says otherwise. */
export function browserWith(
  front: Partial<BrowserTabWire> = {},
  count = 1,
): BrowserChromeWire {
  const tab = (id: number): BrowserTabWire => ({
    id,
    title: `page ${String(id)}`,
    url: "https://example.com/",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    container: FULL_SESSION,
  });
  return {
    holder: "agent",
    connections: 0,
    tabs: Array.from({ length: count }, (_, at) => ({
      ...tab(at + 1),
      ...(at === 0 ? front : {}),
    })),
    activeTab: 1,
    downloads: [],
  };
}
