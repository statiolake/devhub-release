// @vitest-environment jsdom

/**
 * A browser tab at its pane: the keys coming to its pane put its tab in
 * front, once, as they come. A tab brought to the front elsewhere while the
 * pane keeps the keys (a link opened in a new tab, in front before its own
 * pane has the keys) is left in front: the pane put its own back once, and
 * the new tab's page was never shown.
 */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  BrowserChromeWire,
  BrowserTabWire,
  PageHostAction,
  PageHostBridge,
  PageHostWire,
} from "../../ipc/contract";
import { BrowserPage } from "./BrowserPage";
import { PageHostProvider } from "./pageHostBridge";

afterEach(cleanup);

/** A port that hears nothing and answers nothing, but `own`'s members. */
function quiet<T>(own: Record<string, unknown>): T {
  return new Proxy(own, {
    get: (target, name: string) =>
      target[name] ??
      (name.startsWith("on")
        ? () => () => undefined
        : () => Promise.resolve(undefined)),
  }) as unknown as T;
}

beforeAll(() => {
  // The window's own bridge, which the page's overlay listens on.
  window.devhub = quiet({});
});

function tabOf(id: number): BrowserTabWire {
  return {
    id,
    title: `page ${String(id)}`,
    url: `https://example.test/${String(id)}`,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    incognito: false,
    container: 0,
  } as BrowserTabWire;
}

function pageHostWith(
  tabs: readonly number[],
  activeTab: number,
): PageHostWire {
  const browser = {
    mode: "full",
    holder: "person",
    driving: false,
    connections: 0,
    tabs: tabs.map(tabOf),
    activeTab,
    url: tabOf(activeTab).url,
    title: tabOf(activeTab).title,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    downloads: [],
  } as unknown as BrowserChromeWire;
  return { workspaceId: "w1", browser };
}

function port(first: PageHostWire) {
  const acts: PageHostAction[] = [];
  let push: ((next: PageHostWire) => void) | undefined;
  const own: Record<string, unknown> = {
    getPageHost: () => Promise.resolve(first),
    onPageHost: (listener: (next: PageHostWire) => void) => {
      push = listener;
      return () => undefined;
    },
    act: (action: PageHostAction) => {
      acts.push(action);
      return Promise.resolve();
    },
  };
  // The rest of the port the pane listens on: heard, never said.
  const bridge = quiet<PageHostBridge>(own);
  return { bridge, acts, push: (next: PageHostWire) => push?.(next) };
}

function draw(bridge: PageHostBridge, tab: number, focused: boolean) {
  return (
    <PageHostProvider instance={1} bridge={bridge}>
      <BrowserPage
        tab={tab}
        pane="p1"
        focused={focused}
        slot={() => undefined}
      />
    </PageHostProvider>
  );
}

const selects = (acts: readonly PageHostAction[]) =>
  acts.filter((one) => one.kind === "select-tab");

describe("a browser view's strip", () => {
  it("lists the browser's web tabs with the one shown marked; a press shows that tab in this pane, a cross closes the tab", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 1));
    const switched: unknown[] = [];
    window.devhub = quiet({
      paneAct: (workspace: string, words: readonly string[]) => {
        switched.push([workspace, words]);
        return Promise.resolve();
      },
    });
    const drawn = render(draw(bridge, 1, false));
    await act(() => Promise.resolve());
    const tabs = drawn.getAllByRole("tab");
    expect(tabs.map((one) => one.textContent)).toEqual(["page 1", "page 2"]);
    expect(tabs.map((one) => one.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
    ]);
    act(() => tabs[0]!.click());
    expect(switched).toEqual([]);
    act(() => tabs[1]!.click());
    expect(switched).toEqual([["w1", ["switch", "p1", "2"]]]);
    act(() => drawn.getByLabelText("page 2 を閉じる").click());
    expect(acts).toContainEqual({ kind: "close-tab", id: 2 });
    window.devhub = quiet({});
  });

  it("a middle click on a tab closes it, as its cross does, and no other button's click does", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 1));
    const drawn = render(draw(bridge, 1, false));
    await act(() => Promise.resolve());
    const closes = () => acts.filter((one) => one.kind === "close-tab");
    const click = (button: number) =>
      act(() => {
        drawn
          .getAllByRole("tab")[1]!
          .dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button }));
      });
    click(2);
    expect(closes()).toEqual([]);
    click(1);
    expect(closes()).toEqual([{ kind: "close-tab", id: 2 }]);
  });
});

describe("a browser tab's pane and the tab in front", () => {
  it("puts its tab in front as the keys come to its pane", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 2));
    const drawn = render(draw(bridge, 1, false));
    await act(() => Promise.resolve());
    expect(selects(acts)).toEqual([]);
    drawn.rerender(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    expect(selects(acts)).toEqual([{ kind: "select-tab", id: 1 }]);
  });

  it("leaves a tab brought to the front elsewhere in front while it keeps the keys", async () => {
    const { bridge, acts, push } = port(pageHostWith([1], 1));
    render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    expect(selects(acts)).toEqual([]);
    // A link opened in a new tab: in front before its pane has the keys.
    act(() => {
      push(pageHostWith([1, 2], 2));
    });
    await act(() => Promise.resolve());
    expect(selects(acts)).toEqual([]);
  });
});

describe("a tab group", () => {
  // A container is known to the person by its name. Its number is main's
  // handle for it and is shown nowhere: not in a chip's text, a tooltip or
  // a name read aloud. (The page keys what it measures by it, unseen.)
  it("names an Agent's container and never shows its number", async () => {
    const first = pageHostWith([1, 2], 1);
    const tabs = (first.browser as BrowserChromeWire).tabs.map((tab) =>
      tab.id === 2
        ? { ...tab, container: 7341, owner: "agent-a", containerName: "shop" }
        : tab,
    );
    const { bridge } = port({
      ...first,
      browser: { ...first.browser, tabs } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, 2, true));
    await act(() => Promise.resolve());
    expect(drawn.container.textContent).toContain("shop");
    const said = [...drawn.container.querySelectorAll("*")].flatMap((one) =>
      ["title", "aria-label", "aria-description", "alt", "placeholder"].map(
        (name) => one.getAttribute(name) ?? "",
      ),
    );
    expect(drawn.container.textContent).not.toContain("7341");
    expect(said.join("\n")).not.toContain("7341");
  });
});
