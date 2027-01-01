// @vitest-environment jsdom

import type { PageId } from "../../model/ids.js";
import { aWorkspaceId, aPageId, aPaneId } from "../../model/ids.testKit";
import { aShownTab } from "../../model/browserStates.testKit";
import type { ShownTab } from "../../model/browserStates";
import { GIVE_WITH_WORDS } from "./BrowserToolbar";
import { NOTHING_SEARCHED } from "../../model/find";
import { searchedFor } from "../find/lastSearch";
import { FULL_SESSION } from "../../model/browserContainer";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PageHostBridge } from "../../ipc/contract";
import type {
  PageHostAction,
  PageHostWire,
  BrowserChromeWire,
  BrowserPromptWire,
} from "../../ipc/pageHost";
import { BrowserPage } from "./BrowserPage";
import { runFind } from "../find/finds";
import { PageHostProvider } from "./pageHostBridge";
import { quietBridge } from "../bridge.testKit";
import type { KeyboardPlacementWire } from "../../ipc/window";
import { registerRegion, resetKeyboardForTests } from "../window/keyboard";
import { installQuestions } from "../window/questionHere";
import { KeysHere } from "../model/keysByLine";
import { pageKeyboard } from "../window/keyboard.testKit.js";

afterEach(() => {
  cleanup();
  searchedFor(NOTHING_SEARCHED);
});

beforeAll(() => {
  // The window's own bridge, which the page's overlay listens on.
  window.devhub = quietBridge({});
});

const pageOf = (number: number) => aPageId(`tab${String(number)}`);

function tabOf(number: number): ShownTab {
  return aShownTab({
    pageId: pageOf(number),
    number,
    title: `page ${String(number)}`,
    url: `https://example.test/${String(number)}`,
    container: FULL_SESSION,
  });
}

function pageHostWith(tabs: readonly number[], front: number): PageHostWire {
  const browser: BrowserChromeWire = {
    holder: "person",
    connections: 0,
    tabs: tabs.map(tabOf),
    frontId: pageOf(front),
    downloads: [],
  };
  return { workspaceId: aWorkspaceId("w1"), browser };
}

/** What main says of a page host is drawn with the next frame (`atFrame`). */
const nextFrame = () =>
  act(
    () =>
      new Promise<void>((drawn) => {
        requestAnimationFrame(() => requestAnimationFrame(() => drawn()));
      }),
  );

function port(first: PageHostWire, more: Record<string, unknown> = {}) {
  const acts: PageHostAction[] = [];
  let push: ((next: PageHostWire) => void) | undefined;
  const own: Record<string, unknown> = {
    getKnownAddresses: () => Promise.resolve([]),
    ...more,
    onPageHost: (listener: (next: PageHostWire) => void) => {
      push = listener;
      listener(first);
      return () => undefined;
    },
    act: (action: PageHostAction) => {
      acts.push(action);
      return Promise.resolve();
    },
  };
  // The rest of the port the pane listens on: heard, never said.
  const bridge = quietBridge<PageHostBridge>(own);
  return { bridge, acts, push: (next: PageHostWire) => push?.(next) };
}

/** The pane's tab with `prompt` asked over its page. */
function asking(prompt: BrowserPromptWire): PageHostWire {
  const host = pageHostWith([1], 1);
  return { ...host, browser: { ...host.browser, prompt } };
}

/** The pane's tab with a permission asked over its page. */
const asked = (id: string) =>
  asking({
    id,
    subject: {
      kind: "permission",
      origin: "https://example.test",
      permissions: ["geolocation"],
    },
    rows: [
      { word: "once", label: "今回だけ許可" },
      { word: "no", label: "拒否", refuses: true },
    ],
  });

function draw(bridge: PageHostBridge, tabId: PageId, focused: boolean) {
  return (
    <PageHostProvider instance={1} bridge={bridge}>
      <BrowserPage
        tabId={tabId}
        paneId={aPaneId("p1")}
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
    window.devhub = quietBridge({
      paneAct: (workspace: string, words: readonly string[]) => {
        switched.push([workspace, words]);
        return Promise.resolve();
      },
    });
    const drawn = render(draw(bridge, aPageId("tab1"), false));
    await nextFrame();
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
    expect(acts).toContainEqual({ kind: "close-tab", pageId: aPageId("tab2") });
    window.devhub = quietBridge({});
  });

  it("a press on a popup's tab brings its window forward, and turns no pane to it", async () => {
    const said = pageHostWith([1, 2], 1);
    const { bridge, acts } = port({
      ...said,
      browser: {
        ...said.browser,
        tabs: said.browser.tabs.map((one) =>
          one.number === 2 ? { ...one, ownWindow: true as const } : one,
        ),
      },
    });
    const paneAct = vi.fn();
    window.devhub = quietBridge({ paneAct });
    const drawn = render(draw(bridge, aPageId("tab1"), false));
    await nextFrame();
    act(() => drawn.getAllByRole("tab")[1]!.click());
    expect(selects(acts)).toEqual([
      { kind: "select-tab", pageId: aPageId("tab2") },
    ]);
    expect(paneAct).not.toHaveBeenCalled();
    window.devhub = quietBridge({});
  });

  it("a middle click on a tab closes it, as its cross does, and no other button's click does", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 1));
    const drawn = render(draw(bridge, aPageId("tab1"), false));
    await nextFrame();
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
    expect(closes()).toEqual([{ kind: "close-tab", pageId: aPageId("tab2") }]);
  });
});

describe("a browser tab's pane and the tab in front", () => {
  it("puts its tab in front as the keys come to its pane", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 2));
    const drawn = render(draw(bridge, aPageId("tab1"), false));
    await nextFrame();
    expect(selects(acts)).toEqual([]);
    drawn.rerender(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(selects(acts)).toEqual([
      { kind: "select-tab", pageId: aPageId("tab1") },
    ]);
  });

  it("leaves a tab brought to the front elsewhere in front while it keeps the keys", async () => {
    const { bridge, acts, push } = port(pageHostWith([1], 1));
    render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(selects(acts)).toEqual([]);
    // A link opened in a new tab: in front before its pane has the keys.
    act(() => {
      push(pageHostWith([1, 2], 2));
    });
    await nextFrame();
    expect(selects(acts)).toEqual([]);
  });
});

describe("a tab closed under its pane", () => {
  it("keeps drawing the pane's chrome until the arrangement it follows is drawn with it", async () => {
    const { bridge, push } = port(pageHostWith([1, 2], 1));
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(drawn.container.querySelector(".browser-chrome")).not.toBeNull();
    // Main says the tab is gone after the arrangement that moves this pane
    // to the next one: the two are drawn at one frame, never the chrome
    // without the pane's tab first (an empty pane, a flicker).
    act(() => {
      push(pageHostWith([2], 2));
    });
    expect(drawn.container.querySelector(".browser-chrome")).not.toBeNull();
    drawn.rerender(draw(bridge, aPageId("tab2"), true));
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
      tab.number === 2
        ? {
            ...tab,
            container: {
              kind: "secret" as const,
              number: 7341,
              of: { agentId: "a1", name: "shop" },
            },
            owner: "agent-a",
          }
        : tab,
    );
    const { bridge } = port({
      ...first,
      browser: { ...first.browser, tabs } as BrowserChromeWire,
    });
    const drawn = render(draw(bridge, aPageId("tab2"), true));
    await nextFrame();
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
  it("is said to be in its own pane, whichever tab is in front", async () => {
    const wire = pageHostWith([1, 2], 2);
    const browser: BrowserChromeWire = {
      ...wire.browser,
      holder: "agent",
      tabs: [{ ...tabOf(1), actor: "s2" }, tabOf(2)],
    };
    const stateOf = async (tab: number) => {
      const { bridge } = port({ ...wire, browser });
      const drawn = render(draw(bridge, pageOf(tab), false));
      await nextFrame();
      const pane = drawn.container.querySelector(".browser-pane");
      const state = pane?.getAttribute("data-state");
      drawn.unmount();
      return state;
    };
    expect(await stateOf(1)).toBe("operated");
    expect(await stateOf(2)).toBe("idle");
  });

  it("leaves the toolbar's acts on the page to the take-over: only 引き継ぐ is pressable", async () => {
    const wire = pageHostWith([1], 1);
    const browser: BrowserChromeWire = {
      ...wire.browser,
      holder: "agent",
      tabs: [{ ...tabOf(1), canGoBack: true, actor: "s2" }],
    };
    const { bridge } = port({ ...wire, browser });
    // Its press runs its command (`browser_take_over`), as its key does.
    const lines: string[] = [];
    window.devhub = quietBridge({
      runCommandLine: (line: string) => {
        lines.push(line);
        return Promise.resolve(null);
      },
    });
    const drawn = render(draw(bridge, aPageId("tab1"), false));
    await nextFrame();
    const toolbar = drawn.container.querySelector(".browser-toolbar")!;
    for (const label of ["戻る", "再読み込み", "要素にコメント"])
      expect(
        toolbar.querySelector(`button[aria-label^="${label}"]`),
        label,
      ).toBeDisabled();
    expect(toolbar.querySelector(".browser-address input")).toBeDisabled();
    const takeOver = [
      ...toolbar.querySelectorAll<HTMLButtonElement>(".mac-button"),
    ].find((one) => one.textContent?.includes("引き継ぐ"));
    expect(takeOver).toBeEnabled();
    act(() => takeOver!.click());
    expect(lines).toEqual(["browser_take_over"]);
    window.devhub = quietBridge({});
  });
});

describe("a question about a link to another app", () => {
  it("names the link whole in a block of its own that wraps and scrolls, under the question and beside its answers, however long the link", async () => {
    const url = `slack://channel?team=T0123&id=C0456&message=${"x".repeat(2000)}`;
    const { bridge, acts } = port(
      asking({
        id: "q7",
        rows: [
          { word: "open", label: "開く" },
          { word: "deny", label: "キャンセル", refuses: true },
        ],
        subject: { kind: "external", url },
      }),
    );
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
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
      { kind: "answer-prompt", id: "q7", word: "deny" },
      { kind: "answer-prompt", id: "q7", word: "open" },
    ]);
  });
});

describe("a question about a site's download", () => {
  it("asks whether the site may download, naming the file, with 拒否, このサイトをいつも許可 and 今回だけ許可", async () => {
    const { bridge, acts } = port(
      asking({
        id: "q9",
        rows: [
          { word: "once", label: "今回だけ許可" },
          { word: "site", label: "このサイトをいつも許可" },
          { word: "deny", label: "拒否", refuses: true },
        ],
        subject: {
          kind: "permission",
          origin: "https://files.example.com",
          permissions: ["download"],
          file: "report.pdf",
        },
      }),
    );
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    const question = drawn.getByRole("alert");
    expect(question.textContent).toContain(
      "files.example.com にファイルのダウンロードを許可しますか？",
    );
    expect(question.textContent).toContain("report.pdf");
    act(() => drawn.getByRole("button", { name: "拒否" }).click());
    act(() =>
      drawn.getByRole("button", { name: "このサイトをいつも許可" }).click(),
    );
    act(() => drawn.getByRole("button", { name: "今回だけ許可" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      { kind: "answer-prompt", id: "q9", word: "deny" },
      { kind: "answer-prompt", id: "q9", word: "site" },
      { kind: "answer-prompt", id: "q9", word: "once" },
    ]);
  });

  it("offers only the answers the question has: nothing for good where nothing is kept", async () => {
    const { bridge } = port(
      asking({
        id: "q3",
        rows: [
          { word: "once", label: "今回だけ許可" },
          { word: "deny", label: "拒否", refuses: true },
        ],
        subject: {
          kind: "permission",
          origin: "",
          permissions: ["download"],
        },
      }),
    );
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(drawn.getByRole("alert").textContent).toContain(
      "このページにファイルのダウンロードを許可しますか？",
    );
    expect(
      drawn.queryByRole("button", { name: "このサイトをいつも許可" }),
    ).toBeNull();
  });
});

describe("a question about a site's permission", () => {
  it("is the download's sentence, with the permission's Japanese name and the site's host", async () => {
    const { bridge } = port(
      asking({
        id: "q4",
        rows: [
          { word: "once", label: "今回だけ許可" },
          { word: "deny", label: "拒否", refuses: true },
        ],
        subject: {
          kind: "permission",
          origin: "http://127.0.0.1:8752",
          permissions: ["geolocation"],
        },
      }),
    );
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(drawn.getByRole("alert").textContent).toContain(
      "127.0.0.1:8752 に位置情報の取得を許可しますか？",
    );
  });
});

describe("a page's own dialog", () => {
  it("asks a confirm in the question float, naming the site, its words and the Agent whose page it is", async () => {
    const { bridge, acts } = port(
      asking({
        id: "q11",
        rows: [
          { word: "accept", label: "OK" },
          { word: "deny", label: "キャンセル", refuses: true },
        ],
        subject: {
          kind: "dialog",
          type: "confirm",
          site: "https://app.example.com",
          message: "この項目を削除しますか？",
          agent: "alice",
        },
      }),
    );
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    const question = drawn.getByRole("alert");
    expect(question.textContent).toContain(
      "app.example.com のページからのメッセージ",
    );
    expect(question.textContent).toContain("この項目を削除しますか？");
    expect(question.textContent).toContain("alice が操作中のページです。");
    act(() => drawn.getByRole("button", { name: "キャンセル" }).click());
    act(() => drawn.getByRole("button", { name: "OK" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      { kind: "answer-prompt", id: "q11", word: "deny" },
      { kind: "answer-prompt", id: "q11", word: "accept" },
    ]);
  });

  it("answers a prompt with what the field holds, its default at first", async () => {
    const { bridge, acts } = port(
      asking({
        id: "q12",
        rows: [
          { word: "accept", label: "OK" },
          { word: "deny", label: "キャンセル", refuses: true },
        ],
        subject: {
          kind: "dialog",
          type: "prompt",
          site: "https://app.example.com",
          message: "名前は？",
          defaultText: "alice",
        },
      }),
    );
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(drawn.getByRole("textbox", { name: "ページへの入力" })).toHaveValue(
      "alice",
    );
    act(() => drawn.getByRole("button", { name: "OK" }).click());
    expect(acts.filter((one) => one.kind === "answer-prompt")).toEqual([
      {
        kind: "answer-prompt",
        id: "q12",
        word: "accept",
        text: "alice",
      },
    ]);
  });

  it("has OK alone for an alert, and とどまる and 離れる for a page asking to stay", async () => {
    const alert = port(
      asking({
        id: "q13",
        rows: [{ word: "accept", label: "OK" }],
        subject: {
          kind: "dialog",
          type: "alert",
          site: "https://app.example.com",
          message: "保存しました",
        },
      }),
    );
    const drawn = render(draw(alert.bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(drawn.queryByRole("button", { name: "キャンセル" })).toBeNull();
    expect(drawn.getByRole("button", { name: "OK" })).toBeInTheDocument();
    cleanup();
    const leaving = port(
      asking({
        id: "q14",
        rows: [
          { word: "accept", label: "離れる" },
          { word: "deny", label: "とどまる", refuses: true },
        ],
        subject: {
          kind: "dialog",
          type: "beforeunload",
          site: "https://app.example.com",
          message: "",
        },
      }),
    );
    const again = render(draw(leaving.bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(again.getByRole("alert").textContent).toContain(
      "離れる前に確かめるよう求めています",
    );
    expect(again.getByRole("button", { name: "とどまる" })).toBeInTheDocument();
    expect(again.getByRole("button", { name: "離れる" })).toBeInTheDocument();
    again.unmount();
    // A page that is the answer to a form, reloaded.
    const resend = port(
      asking({
        id: "q15",
        rows: [
          { word: "accept", label: "もう一度送る" },
          { word: "deny", label: "やめる", refuses: true },
        ],
        subject: {
          kind: "dialog",
          type: "resend",
          site: "https://app.example.com",
          message: "",
        },
      }),
    );
    const form = render(draw(resend.bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(form.getByRole("alert").textContent).toContain(
      "同じフォームがもう一度送信され",
    );
    expect(form.getByRole("button", { name: "やめる" })).toBeInTheDocument();
  });
});

it("puts the field for words with a hand-back away for good, once the browser is handed back another way", async () => {
  const taken = pageHostWith([1], 1);
  const { bridge, push } = port(taken);
  const drawn = render(draw(bridge, aPageId("tab1"), true));
  await nextFrame();
  const field = () =>
    drawn.queryByPlaceholderText(/^エージェントに伝えること/u);
  fireEvent.click(drawn.getByRole("button", { name: GIVE_WITH_WORDS }));
  expect(field()).not.toBeNull();
  push({ ...taken, browser: { ...taken.browser, holder: "agent" } });
  await nextFrame();
  expect(field()).toBeNull();
  push(taken);
  await nextFrame();
  expect(field()).toBeNull();
});

it("puts the field for words away on Escape while it is empty, and gives the keys back to the page", async () => {
  const { bridge, acts } = port(pageHostWith([1], 1));
  const drawn = render(draw(bridge, aPageId("tab1"), true));
  await nextFrame();
  const open = () => {
    fireEvent.click(drawn.getByRole("button", { name: GIVE_WITH_WORDS }));
    return drawn.getByPlaceholderText(/^エージェントに伝えること/u);
  };
  const field = open();
  fireEvent.change(field, { target: { value: "ログインした" } });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field).toHaveValue("ログインした");
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field).not.toBeInTheDocument();
  expect(acts.at(-1)).toEqual({ kind: "focus-page" });
});

describe("the find bar over a tab's page", () => {
  it("asks main to find in the tab, says what it found, and gives the keys back to the page", async () => {
    const { bridge, acts, push } = port(pageHostWith([1], 1));
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    act(() => runFind("open"));
    const field = drawn.getByRole("textbox", { name: "検索" });
    expect(field).toHaveFocus();
    expect(
      drawn.getByRole("button", { name: "単語単位で検索" }),
    ).toBeDisabled();
    fireEvent.change(field, { target: { value: "word" } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(acts).toEqual([
      {
        kind: "find",
        pageId: aPageId("tab1"),
        query: "word",
        caseSensitive: false,
      },
      // Nothing is found yet: the step is main's to do or not.
      { kind: "find-step", pageId: aPageId("tab1"), delta: -1 },
    ]);
    const next = pageHostWith([1], 1);
    act(() => {
      push({
        ...next,
        browser: {
          ...next.browser,
          tabs: [
            {
              ...tabOf(1),
              found: { total: 7, current: 2, complete: true },
            },
          ],
        },
      });
    });
    // Drawn with main's next frame (`atFrame`).
    await drawn.findByText("3 / 7");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(drawn.queryByRole("search")).toBeNull();
    expect(acts.slice(2)).toEqual([
      { kind: "focus-page" },
      {
        kind: "find",
        pageId: aPageId("tab1"),
        query: "",
        caseSensitive: false,
      },
    ]);
  });

  it("is not there over a page that shows nothing", async () => {
    const wire = pageHostWith([1], 1);
    const { bridge } = port({
      ...wire,
      browser: {
        ...wire.browser,
        tabs: [{ ...tabOf(1), url: "" }],
      },
    });
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    act(() => runFind("open"));
    expect(drawn.queryByRole("search")).toBeNull();
  });

  it("keeps an address that is none, selected, with why, and lets go of one it opens", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 1));
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    const field = drawn.getByRole("textbox", {
      name: "アドレス",
    }) as HTMLInputElement;
    act(() => {
      field.focus();
    });
    fireEvent.change(field, { target: { value: "how to sign in" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field).toHaveValue("how to sign in");
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 14]);
    expect(drawn.getByRole("alert").textContent).toContain(
      "「how to sign in」は DevHub のブラウザで開けるアドレスではありません。",
    );
    expect(acts.filter((one) => one.kind === "navigate")).toEqual([]);
    fireEvent.change(field, { target: { value: "example.com" } });
    expect(drawn.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(acts.filter((one) => one.kind === "navigate")).toEqual([
      { kind: "navigate", url: "example.com" },
    ]);
    expect(field).not.toHaveFocus();
  });

  it("keeps what is typed while the keyboard is elsewhere, each tab its own, until Escape or a page opened otherwise", async () => {
    const wire = pageHostWith([1, 2], 1);
    const { bridge, push } = port(wire);
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    const field = drawn.getByRole("textbox", { name: "アドレス" });
    const own = (field as HTMLInputElement).value;
    const type = (value: string) => {
      act(() => {
        field.focus();
      });
      fireEvent.change(field, { target: { value } });
    };
    type("example.com/half");
    act(() => {
      field.blur();
    });
    expect(field).toHaveValue("example.com/half");
    expect(drawn.queryByRole("option")).toBeNull();
    act(() => {
      field.focus();
    });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue(own);

    type("example.com/half");
    act(() => {
      field.blur();
    });
    drawn.rerender(draw(bridge, aPageId("tab2"), true));
    await nextFrame();
    const second = drawn.getByRole("textbox", { name: "アドレス" });
    expect(second).not.toHaveValue("example.com/half");
    drawn.rerender(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    expect(drawn.getByRole("textbox", { name: "アドレス" })).toHaveValue(
      "example.com/half",
    );
    act(() => {
      push({
        ...wire,
        browser: {
          ...wire.browser,
          tabs: wire.browser.tabs.map((one) =>
            one.number === 1 ? { ...one, url: "https://elsewhere.test/" } : one,
          ),
        },
      });
    });
    await nextFrame();
    expect(drawn.getByRole("textbox", { name: "アドレス" })).toHaveValue(
      "https://elsewhere.test/",
    );
  });

  it("offers the pages known that match while an address is typed, and Return goes to what was typed until one is highlighted", async () => {
    const { bridge, acts } = port(pageHostWith([1, 2], 1), {
      getKnownAddresses: () =>
        Promise.resolve([
          { url: "https://docs.test/guide", title: "手引き", from: "open" },
          { url: "http://localhost:3000/", title: "", from: "trail" },
          { url: "https://docs.test/api", title: "API", from: "closed" },
        ]),
    });
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    await nextFrame();
    const field = drawn.getByRole("textbox", { name: "アドレス" });
    act(() => {
      field.focus();
    });
    const type = async (value: string) => {
      fireEvent.change(field, { target: { value } });
      await nextFrame();
    };
    const rows = () =>
      drawn.queryAllByRole("option").map((row) => row.textContent);
    await type("docs");
    expect(rows()).toEqual([
      "API最近閉じたタブ · https://docs.test/api",
      "手引き開いているタブ · https://docs.test/guide",
    ]);
    expect(
      drawn.queryByRole("option", { selected: true }),
      "none highlighted",
    ).toBeNull();
    // Escape closes the list, and what was typed stays.
    fireEvent.keyDown(field, { key: "Escape" });
    expect(rows()).toEqual([]);
    expect(field).toHaveValue("docs");
    expect(field).toHaveFocus();
    await type("docs.te");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    await type("localhost:3000/new");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(acts.filter((one) => one.kind === "navigate")).toEqual([
      { kind: "navigate", url: "https://docs.test/guide" },
      { kind: "navigate", url: "localhost:3000/new" },
    ]);
  });

  it("has a page's question answered by keys only once the keyboard went to it, never by one held or meant for the page", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    let go: () => void = () => undefined;
    const there: boolean[] = [];
    const off = installQuestions({
      onFocusQuestion: (listener) => {
        go = () => listener(undefined);
        return () => undefined;
      },
      questionHere: (one) => there.push(one),
    });
    let place: (placement: KeyboardPlacementWire) => void = () => undefined;
    const offKeyboard = pageKeyboard({
      onPlaceKeyboard: (listener) => {
        place = listener;
        return () => undefined;
      },
    });
    const { bridge, acts, push } = port(asked("q1"));
    const drawn = render(draw(bridge, aPageId("tab1"), true));
    const identity = {
      kind: "page",
      workspaceId: aWorkspaceId("w1"),
      paneId: aPaneId("p1"),
      page: { id: aPageId("tab1"), content: { kind: "browser" } },
    } as const;
    const offRegion = registerRegion(identity, drawn.container);
    await nextFrame();
    const answers = () => acts.filter((one) => one.kind === "answer-prompt");
    const question = () => drawn.getByRole("alert");
    act(() => place({ identity, sequence: 1 }));
    expect(there.at(-1)).toBe(true);
    expect(question()).not.toHaveFocus();
    act(() => go());
    expect(question()).toHaveFocus();
    // It has only just come up, then a key still down.
    fireEvent.keyDown(question(), { key: "Enter" });
    now.mockReturnValue(10_000);
    fireEvent.keyDown(question(), { key: "Enter", repeat: true });
    fireEvent.keyDown(question(), { key: "7" });
    expect(answers()).toEqual([]);
    // Back to the page, and it waits on.
    fireEvent.keyDown(question(), { key: "Escape" });
    expect(question()).not.toHaveFocus();
    expect(acts.at(-1)).toEqual({ kind: "focus-page" });
    act(() => go());
    fireEvent.keyDown(question(), { key: "2" });
    expect(answers()).toEqual([
      { kind: "answer-prompt", id: "q1", word: "no" },
    ]);
    // The next question is not under the keys that answered this one.
    act(() => push(asked("q2")));
    expect(question()).not.toHaveFocus();
    now.mockRestore();
    offRegion();
    offKeyboard();
    off();
    resetKeyboardForTests();
  });

  it("has a page's question laid out alike whether its pane has the keys, so a press that brings them moves no answer", async () => {
    const { bridge } = port(asked("q1"));
    const keyed = (focused: boolean) => (
      <KeysHere.Provider value={{ focus_question: ["<D-q><CR>"] }}>
        {draw(bridge, aPageId("tab1"), focused)}
      </KeysHere.Provider>
    );
    const drawn = render(keyed(false));
    await nextFrame();
    const laid = () => drawn.getByRole("alert").innerHTML;
    const without = laid();
    expect(without).toContain("で答える");
    drawn.rerender(keyed(true));
    expect(drawn.getByRole("alert")).toHaveAttribute("data-pane-keys");
    expect(laid()).toBe(without);
  });
});

describe("a tab that sounds", () => {
  it("has the button that mutes it, and the one back, on its own tab only", async () => {
    const host = pageHostWith([1, 2], 1);
    const sounding = (sound: ShownTab["sound"]): PageHostWire => ({
      ...host,
      browser: {
        ...host.browser,
        tabs: host.browser.tabs.map((one) =>
          one.number === 2 && sound !== undefined ? { ...one, sound } : one,
        ),
      },
    });
    const { bridge, acts, push } = port(sounding("playing"));
    const drawn = render(draw(bridge, pageOf(1), true));
    await nextFrame();
    expect(
      drawn.queryByRole("button", { name: /page 1 .*ミュート/u }),
    ).toBeNull();
    fireEvent.click(drawn.getByRole("button", { name: "page 2 をミュート" }));
    expect(acts).toContainEqual({ kind: "toggle-mute", pageId: pageOf(2) });
    push(sounding("muted"));
    await nextFrame();
    drawn.getByRole("button", { name: "page 2 のミュートを解除" });
    push(sounding(undefined));
    await nextFrame();
    expect(drawn.queryByRole("button", { name: /ミュート/u })).toBeNull();
  });
});
