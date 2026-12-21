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
  // What floats is drawn in the float layer over its origin
  // (`window/floats.ts`): jsdom lays nothing out and observes no size.
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.checkVisibility = () => true;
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
    holder: "person",
    operated: false,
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

describe("a tab closed under its pane (#286)", () => {
  it("keeps drawing the pane's chrome until the arrangement it follows is drawn with it", async () => {
    const { bridge, push } = port(pageHostWith([1, 2], 1));
    const drawn = render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    expect(drawn.container.querySelector(".browser-chrome")).not.toBeNull();
    // Main says the tab is gone after the arrangement that moves this pane
    // to the next one: the two are drawn at one frame, never the chrome
    // without the pane's tab first (an empty pane, a flicker).
    act(() => {
      push(pageHostWith([2], 2));
    });
    expect(drawn.container.querySelector(".browser-chrome")).not.toBeNull();
    drawn.rerender(draw(bridge, 2, true));
    await act(() => new Promise((done) => setTimeout(done, 150)));
    expect(drawn.container.querySelector(".browser-chrome")).not.toBeNull();
    expect(drawn.getAllByRole("tab").map((one) => one.textContent)).toEqual([
      "page 2",
    ]);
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

describe("a page an Agent operates", () => {
  it("leaves the toolbar's acts on the page to the take-over: only 引き継ぐ is pressable", async () => {
    const wire = pageHostWith([1], 1);
    const browser = {
      ...wire.browser,
      holder: "agent",
      operated: true,
      actor: "s2",
      canGoBack: true,
      tabs: [{ ...tabOf(1), canGoBack: true, actor: "s2" }],
    } as unknown as BrowserChromeWire;
    const { bridge } = port({ ...wire, browser });
    // Its press runs its command (`browser_take_over`), as its key does.
    const lines: string[] = [];
    window.devhub = quiet({
      runCommandLine: (line: string) => {
        lines.push(line);
        return Promise.resolve(null);
      },
    });
    const drawn = render(draw(bridge, 1, false));
    await act(() => Promise.resolve());
    const toolbar = drawn.container.querySelector(".browser-toolbar")!;
    for (const label of ["戻る", "再読み込み", "要素にコメント"])
      expect(
        toolbar.querySelector(`button[aria-label^="${label}"]`),
        label,
      ).toBeDisabled();
    expect(toolbar.querySelector(".browser-address input")).toBeDisabled();
    const takeOver = [
      ...toolbar.querySelectorAll<HTMLButtonElement>(".browser-action"),
    ].find((one) => one.textContent?.includes("引き継ぐ"));
    expect(takeOver).toBeEnabled();
    act(() => takeOver!.click());
    expect(lines).toEqual(["browser_take_over"]);
    window.devhub = quiet({});
  });
});

describe("a question about a link to another app", () => {
  it("names the link whole in a block of its own that wraps and scrolls, under the question and beside its answers, however long the link", async () => {
    const url = `slack://channel?team=T0123&id=C0456&message=${"x".repeat(2000)}`;
    const first = pageHostWith([1], 1);
    const { bridge, acts } = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: { id: 7, kind: "external", url },
      } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    const question = drawn.getByRole("alert");
    const link = question.querySelector(".browser-question-url");
    // All of it, never cut: its own block (`pageHost.css` wraps it
    // anywhere and scrolls past a few lines), the full link its tooltip.
    expect(link?.textContent).toBe(url);
    expect(link?.getAttribute("title")).toBe(url);
    expect(question.textContent).toContain(
      "このリンクを DevHub の外で開きますか？",
    );
    act(() => drawn.getByRole("button", { name: "キャンセル" }).click());
    act(() => drawn.getByRole("button", { name: "開く" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      { kind: "answer-prompt", id: 7, allow: false, remember: false },
      { kind: "answer-prompt", id: 7, allow: true, remember: false },
    ]);
  });
});

describe("a question about a site's download", () => {
  it("asks whether the site may download, naming the file, with 許可しない, このサイトを常に許可 and 今回だけ許可", async () => {
    const first = pageHostWith([1], 1);
    const { bridge, acts } = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: {
          id: 9,
          kind: "permission",
          origin: "https://files.example.com",
          permission: "download",
          file: "report.pdf",
          keepable: true,
        },
      } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    const question = drawn.getByRole("alert");
    expect(question.textContent).toContain(
      "files.example.com からのダウンロードを許可しますか？",
    );
    expect(question.textContent).toContain("report.pdf");
    act(() => drawn.getByRole("button", { name: "許可しない" }).click());
    act(() =>
      drawn.getByRole("button", { name: "このサイトを常に許可" }).click(),
    );
    act(() => drawn.getByRole("button", { name: "今回だけ許可" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      { kind: "answer-prompt", id: 9, allow: false, remember: false },
      { kind: "answer-prompt", id: 9, allow: true, remember: true },
      { kind: "answer-prompt", id: 9, allow: true, remember: false },
    ]);
  });

  it("offers nothing for good where nothing is kept (a page on no site, a secret container)", async () => {
    const first = pageHostWith([1], 1);
    const { bridge } = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: {
          id: 3,
          kind: "permission",
          origin: "",
          permission: "download",
          keepable: false,
        },
      } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    expect(drawn.getByRole("alert").textContent).toContain(
      "このページからのダウンロードを許可しますか？",
    );
    expect(
      drawn.queryByRole("button", { name: "このサイトを常に許可" }),
    ).toBeNull();
  });
});

describe("a page's own dialog", () => {
  it("asks a confirm in the question float, naming the site, its words and the Agent whose page it is", async () => {
    const first = pageHostWith([1], 1);
    const { bridge, acts } = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: {
          id: 11,
          kind: "dialog",
          dialogType: "confirm",
          origin: "https://app.example.com",
          message: "この項目を削除しますか？",
          agent: "alice",
        },
      } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    const question = drawn.getByRole("alert");
    expect(question.textContent).toContain(
      "app.example.com のページからのメッセージ",
    );
    expect(question.textContent).toContain("この項目を削除しますか？");
    expect(question.textContent).toContain("alice が操作中のページです。");
    act(() => drawn.getByRole("button", { name: "キャンセル" }).click());
    act(() => drawn.getByRole("button", { name: "OK" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      { kind: "answer-prompt", id: 11, allow: false, remember: false },
      { kind: "answer-prompt", id: 11, allow: true, remember: false },
    ]);
  });

  it("answers a prompt with what the field holds, its default at first", async () => {
    const first = pageHostWith([1], 1);
    const { bridge, acts } = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: {
          id: 12,
          kind: "dialog",
          dialogType: "prompt",
          origin: "https://app.example.com",
          message: "名前は？",
          defaultText: "alice",
        },
      } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, 1, true));
    await act(() => Promise.resolve());
    expect(drawn.getByRole("textbox", { name: "ページへの入力" })).toHaveValue(
      "alice",
    );
    act(() => drawn.getByRole("button", { name: "OK" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      {
        kind: "answer-prompt",
        id: 12,
        allow: true,
        remember: false,
        text: "alice",
      },
    ]);
  });

  it("has OK alone for an alert, and とどまる and 離れる for a page asking to stay", async () => {
    const first = pageHostWith([1], 1);
    const alert = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: {
          id: 13,
          kind: "dialog",
          dialogType: "alert",
          origin: "https://app.example.com",
          message: "保存しました",
        },
      } as BrowserChromeWire,
    });
    const drawn = render(draw(alert.bridge, 1, true));
    await act(() => Promise.resolve());
    expect(drawn.queryByRole("button", { name: "キャンセル" })).toBeNull();
    expect(drawn.getByRole("button", { name: "OK" })).toBeInTheDocument();
    cleanup();
    const leaving = port({
      ...first,
      browser: {
        ...first.browser,
        prompt: {
          id: 14,
          kind: "dialog",
          dialogType: "beforeunload",
          origin: "https://app.example.com",
          message: "",
        },
      } as BrowserChromeWire,
    });
    const again = render(draw(leaving.bridge, 1, true));
    await act(() => Promise.resolve());
    expect(again.getByRole("alert").textContent).toContain(
      "離れる前に確かめるよう求めています",
    );
    expect(again.getByRole("button", { name: "とどまる" })).toBeInTheDocument();
    expect(again.getByRole("button", { name: "離れる" })).toBeInTheDocument();
  });
});
