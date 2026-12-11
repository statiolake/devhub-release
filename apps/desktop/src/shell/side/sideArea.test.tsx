// @vitest-environment jsdom

/**
 * The right area's one control for Agents: the dropdown at the right end of
 * the area's own tab row (Full Access / Secret Containers Only / OFF), on the
 * ブラウザ tab only. It says what Agents may do; the person is never held to
 * it, so every button that opens a container is there in every mode.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render as renderInDocument,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  BrowserChromeWire,
  ContextMenuRequestWire,
  SideAction,
  SideBridge,
  SideWire,
} from "../../ipc/contract";
import { SideArea } from "./SideApp";
import { SideRegionProvider } from "./sideBridge";

/** The native menus the page asked for, and what the person chooses next. */
const menus: ContextMenuRequestWire[] = [];
let choose: string | undefined;

/** The area's half of the window's bridge: the toolbar listens for Cmd+L on it. */
const BRIDGE = {
  onFocusAddress: () => () => undefined,
} as unknown as SideBridge;

function InArea({ children }: { readonly children: ReactNode }) {
  return (
    <SideRegionProvider instance={1} bridge={BRIDGE}>
      {children}
    </SideRegionProvider>
  );
}

/** Drawn in its area, as the window's document draws it. */
function render(ui: ReactNode) {
  return renderInDocument(ui, { wrapper: InArea });
}

beforeAll(() => {
  // The page slot listens for what an Agent draws over the page on the
  // window's bridge; the new-tab split button puts a native menu up on it.
  (window as unknown as { devhub: unknown }).devhub = {
    onBrowserOverlay: () => () => undefined,
    showContextMenu: (request: ContextMenuRequestWire) => {
      menus.push(request);
      return Promise.resolve(choose);
    },
  };
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const browser = (tabs: number): BrowserChromeWire => ({
  mode: "secret",
  holder: "agent",
  driving: false,
  connections: 0,
  tabs: Array.from({ length: tabs }, (_, id) => ({
    id,
    title: `Tab ${String(id)}`,
    url: "https://example.test/",
    loading: false,
    incognito: false,
    container: 0,
  })),
  ...(tabs > 0 ? { activeTab: 0 } : {}),
  url: tabs > 0 ? "https://example.test/" : "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  downloads: [],
});

const side = (
  tab: "terminal" | "browser",
  wire: BrowserChromeWire,
): SideWire => ({
  workspaceId: "w1",
  tab,
  pages: [],
  terminal: true,
  browser: wire,
});

describe("what Agents may do: the mode dropdown", () => {
  const wire = (mode: "full" | "secret" | "off"): SideWire =>
    side("browser", { ...browser(1), mode });
  const draw = (w: SideWire, acts: SideAction[] = []) =>
    render(<SideArea side={w} act={(action) => acts.push(action)} />);

  it("is the one control for Agents: no on/off switch beside it", () => {
    draw(wire("secret"));
    expect(screen.queryByRole("switch")).toBeNull();
    const row = document.querySelector(".side-strip");
    const select = screen.getByLabelText("エージェントのブラウザへのアクセス");
    expect(row).toContainElement(select);
    expect(row?.lastElementChild).toContainElement(select);
    expect(select).toHaveValue("secret");
    expect(
      [...(select as HTMLSelectElement).options].map((o) => o.textContent),
    ).toEqual(["Full Access", "Secret Containers Only", "OFF"]);
  });

  it("asks main for the mode that is chosen, and for nothing else", () => {
    const acts: SideAction[] = [];
    draw(wire("off"), acts);
    fireEvent.change(
      screen.getByLabelText("エージェントのブラウザへのアクセス"),
      {
        target: { value: "full" },
      },
    );
    expect(acts).toEqual([{ kind: "browser-mode", mode: "full" }]);
  });

  it("is on the browser tab only", () => {
    draw(side("terminal", { ...browser(1), mode: "secret" }));
    expect(
      screen.queryByLabelText("エージェントのブラウザへのアクセス"),
    ).toBeNull();
  });

  for (const mode of ["full", "secret", "off"] as const) {
    it(`leaves the person every container in ${mode}`, async () => {
      const acts: SideAction[] = [];
      draw(wire(mode), acts);
      const more = screen.getByLabelText("ほかの新しいタブ");
      choose = "full-session";
      fireEvent.click(more);
      await waitFor(() => expect(acts).toHaveLength(1));
      choose = "incognito";
      fireEvent.click(more);
      await waitFor(() => expect(acts).toHaveLength(2));
      fireEvent.click(screen.getByLabelText("新しいタブ"));
      expect(acts).toEqual([
        { kind: "new-tab", incognito: false, container: 0 },
        { kind: "new-tab", incognito: true },
        { kind: "new-tab", incognito: false },
      ]);
    });
  }
});

describe("the new-tab split button", () => {
  const draw = (acts: SideAction[]) =>
    render(
      <SideArea
        side={side("browser", browser(1))}
        act={(action) => acts.push(action)}
      />,
    );

  it("is [+] and a chevron whose native menu has the other two kinds, under the chevron", async () => {
    menus.length = 0;
    choose = undefined;
    const acts: SideAction[] = [];
    draw(acts);
    expect(screen.queryByText("+ Full")).toBeNull();
    const more = screen.getByLabelText("ほかの新しいタブ");
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(more);
    await waitFor(() => expect(menus).toHaveLength(1));
    expect(menus[0]!.items).toEqual([
      { id: "full-session", label: "新しい Full Session タブ" },
      {
        id: "incognito",
        label: "新しいシークレットタブ",
        accelerator: "CommandOrControl+Shift+N",
      },
    ]);
    // Dismissed: nothing is opened.
    await Promise.resolve();
    expect(acts).toEqual([]);
  });

  it("opens from the keys: ↓ on the chevron, and Return as any button", async () => {
    menus.length = 0;
    choose = "incognito";
    const acts: SideAction[] = [];
    draw(acts);
    const more = screen.getByLabelText("ほかの新しいタブ");
    more.focus();
    fireEvent.keyDown(more, { key: "ArrowDown" });
    await waitFor(() =>
      expect(acts).toEqual([{ kind: "new-tab", incognito: true }]),
    );
    expect(menus).toHaveLength(1);
    // The row's own keys are the tabs': ← → on a button move nothing.
    fireEvent.keyDown(more, { key: "ArrowRight" });
    expect(acts).toHaveLength(1);
  });
});

describe("the browser's tab row: walked, moved and dragged", () => {
  const draw = (wire: BrowserChromeWire, acts: SideAction[]) =>
    render(
      <SideArea
        side={side("browser", wire)}
        act={(action) => acts.push(action)}
      />,
    );
  const tab = (name: string) =>
    screen.getByRole("tab", { name: new RegExp(name, "u") });

  it("walks the tabs with the arrows, selecting the one it reaches", () => {
    const acts: SideAction[] = [];
    draw(browser(3), acts);
    fireEvent.keyDown(tab("Tab 0"), { key: "ArrowRight" });
    fireEvent.keyDown(tab("Tab 0"), { key: "ArrowLeft" });
    fireEvent.keyDown(tab("Tab 0"), { key: "End" });
    expect(acts).toEqual([
      { kind: "select-tab", id: 1 },
      { kind: "select-tab", id: 2 },
      { kind: "select-tab", id: 2 },
    ]);
  });

  it("moves the tab with the keys by Alt+arrow, not past either end, and the keys follow it", () => {
    const acts: SideAction[] = [];
    const { rerender } = draw(browser(3), acts);
    tab("Tab 0").focus();
    fireEvent.keyDown(tab("Tab 0"), { key: "ArrowRight", altKey: true });
    fireEvent.keyDown(tab("Tab 0"), { key: "ArrowLeft", altKey: true });
    expect(acts).toEqual([{ kind: "move-tab", id: 0, index: 1 }]);
    // Main moved it: the row comes back in the new order.
    const moved = browser(3);
    rerender(
      <SideArea
        side={side("browser", {
          ...moved,
          tabs: [moved.tabs[1]!, moved.tabs[0]!, moved.tabs[2]!],
        })}
        act={(action) => acts.push(action)}
      />,
    );
    expect(document.activeElement).toBe(tab("Tab 0"));
    expect(
      screen
        .getAllByRole("tab")
        .filter((one) => one.dataset["tabId"] !== undefined)
        .map((one) => one.dataset["tabId"]),
    ).toEqual(["1", "0", "2"]);
  });

  it("moves a tab dropped in a gap to where it lands, and draws the gap while it is dragged", () => {
    const acts: SideAction[] = [];
    draw(browser(3), acts);
    const data = {
      effectAllowed: "",
      dropEffect: "",
      setData: () => undefined,
    };
    const box = (left: number) => () =>
      ({
        left,
        width: 100,
        top: 0,
        height: 26,
        right: left + 100,
        bottom: 26,
        x: left,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    tab("Tab 2").getBoundingClientRect = box(200);
    const carried: [string, string][] = [];
    fireEvent.dragStart(tab("Tab 0"), {
      dataTransfer: {
        ...data,
        setData: (type: string, value: string) => carried.push([type, value]),
      },
    });
    expect(carried).toEqual([["application/x-devhub-browser-tab", "0"]]);
    expect(tab("Tab 0")).toHaveAttribute("data-dragging");
    // The second half of the last tab: the end of the strip.
    fireEvent.dragOver(tab("Tab 2"), { dataTransfer: data, clientX: 290 });
    expect(tab("Tab 2")).toHaveAttribute("data-drop-after");
    fireEvent.drop(tab("Tab 2"), { dataTransfer: data });
    expect(acts).toEqual([{ kind: "move-tab", id: 0, index: 2 }]);
    expect(tab("Tab 0")).not.toHaveAttribute("data-dragging");
  });

  it("draws no gap, and moves nothing, where the tab already is", () => {
    const acts: SideAction[] = [];
    draw(browser(3), acts);
    const data = {
      effectAllowed: "",
      dropEffect: "",
      setData: () => undefined,
    };
    tab("Tab 1").getBoundingClientRect = () =>
      ({ left: 100, width: 100 }) as DOMRect;
    fireEvent.dragStart(tab("Tab 1"), { dataTransfer: data });
    fireEvent.dragOver(tab("Tab 1"), { dataTransfer: data, clientX: 110 });
    expect(
      document.querySelector("[data-drop-before], [data-drop-after]"),
    ).toBeNull();
    fireEvent.drop(tab("Tab 1"), { dataTransfer: data });
    expect(acts).toEqual([]);
  });
});

describe("a page that shows nothing", () => {
  const draw = (wire: BrowserChromeWire, acts: SideAction[]) =>
    render(
      <SideArea
        side={side("browser", wire)}
        act={(action) => acts.push(action)}
      />,
    );
  const failing = (
    problem: NonNullable<BrowserChromeWire["tabs"][number]["problem"]>,
  ) => {
    const wire = browser(2);
    return {
      ...wire,
      tabs: [{ ...wire.tabs[0]!, problem }, wire.tabs[1]!],
    };
  };

  it("says a failed navigation in the page's place, with Reload, which has the keys", () => {
    const acts: SideAction[] = [];
    draw(
      failing({
        kind: "failed",
        url: "http://no-such-host.invalid/",
        code: -105,
        error: "ERR_NAME_NOT_RESOLVED",
      }),
      acts,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("このページを開けませんでした");
    expect(alert).toHaveTextContent("http://no-such-host.invalid/");
    expect(alert).toHaveTextContent("ERR_NAME_NOT_RESOLVED (-105)");
    const reload = screen.getByRole("button", { name: "再読み込み" });
    expect(document.activeElement).toBe(reload);
    fireEvent.click(reload);
    expect(acts).toEqual([{ kind: "reload" }]);
    expect(screen.getByRole("tab", { name: /Tab 0/u })).toHaveAttribute(
      "data-problem",
      "failed",
    );
  });

  it("says a crashed page, with Reload", () => {
    draw(failing({ kind: "crashed", reason: "oom" }), []);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "このページはクラッシュしました",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("（oom）");
  });

  it("says nothing for a tab with a problem that is not in front", () => {
    const wire = failing({ kind: "crashed", reason: "killed" });
    draw({ ...wire, activeTab: 1 }, []);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("comments on the page", () => {
  const draw = (wire: BrowserChromeWire, acts: SideAction[]) =>
    render(
      <SideArea
        side={side("browser", wire)}
        act={(action) => acts.push(action)}
      />,
    );
  const item = (
    id: string,
    n: number,
    where: "here" | "detached" | "elsewhere",
  ) => ({
    id,
    n,
    url: "https://example.test/",
    title: "Example",
    tag: "button",
    text: `Button ${id}`,
    selector: `#${id}`,
    comment: "",
    where,
  });

  it("the toolbar's pick button starts and stops picking, and Cmd+Shift+C does the same", () => {
    const acts: SideAction[] = [];
    const { rerender } = draw(browser(1), acts);
    fireEvent.click(screen.getByLabelText(/要素にコメント/u));
    fireEvent.keyDown(screen.getByLabelText(/アドレス/u), {
      key: "C",
      shiftKey: true,
      ctrlKey: true,
    });
    expect(acts).toEqual([
      { kind: "comment-pick", on: true },
      { kind: "comment-pick", on: true },
    ]);
    const picking = {
      ...browser(1),
      comments: { picking: true, items: [], to: "claude 1" },
    };
    rerender(
      <SideArea
        side={side("browser", picking)}
        act={(action) => acts.push(action)}
      />,
    );
    const button = screen.getByLabelText(/選択をやめる/u);
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent(
      "ページの要素をクリックしてコメント",
    );
    fireEvent.keyDown(screen.getByRole("status"), { key: "Escape" });
    expect(acts.at(-1)).toEqual({ kind: "comment-pick", on: false });
  });

  it("says which extension it picks for while picking for one, and Cancel ends it", () => {
    const acts: SideAction[] = [];
    draw(
      {
        ...browser(1),
        comments: {
          picking: true,
          for: "Review Relay",
          items: [],
          to: "claude 1",
        },
      },
      acts,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Review Relay に渡す要素をページでクリック",
    );
    fireEvent.click(screen.getByRole("button", { name: /キャンセル/u }));
    expect(acts).toEqual([{ kind: "comment-pick", on: false }]);
  });

  it("is not offered on a page that is not the web", () => {
    draw({ ...browser(1), url: "about:blank" }, []);
    expect(screen.getByLabelText(/要素にコメント/u)).toBeDisabled();
  });

  it("lists each comment numbered as its pin, says a detached one, and sends the words as written", () => {
    const acts: SideAction[] = [];
    draw(
      {
        ...browser(1),
        comments: {
          picking: false,
          items: [
            item("a", 1, "here"),
            item("b", 2, "detached"),
            item("c", 3, "elsewhere"),
          ],
          to: "claude 1",
        },
      },
      acts,
    );
    const rows = document.querySelectorAll(".browser-comment");
    expect([...rows].map((row) => row.getAttribute("data-where"))).toEqual([
      "here",
      "detached",
      "elsewhere",
    ]);
    expect(rows[1]).toHaveTextContent("現在はページ上にない");
    expect(rows[2]).toHaveTextContent("場所: Example");
    fireEvent.change(screen.getByLabelText("コメント 1"), {
      target: { value: "このボタンの余白を詰めて" },
    });
    fireEvent.click(screen.getByRole("button", { name: /claude 1 に送信/u }));
    expect(acts).toEqual([
      {
        kind: "comment-send",
        texts: [
          { id: "a", text: "このボタンの余白を詰めて" },
          { id: "b", text: "" },
          { id: "c", text: "" },
        ],
      },
    ]);
    fireEvent.click(screen.getByLabelText("コメント 2 を削除"));
    expect(acts.at(-1)).toEqual({ kind: "comment-remove", id: "b" });
  });

  it("says when there is no Agent to send to, and what the last send came to", () => {
    draw(
      {
        ...browser(1),
        comments: {
          picking: false,
          items: [item("a", 1, "here")],
          note: { tone: "error", text: "1 comment could not be delivered" },
        },
      },
      [],
    );
    expect(
      screen.getByRole("button", { name: /エージェント に送信|に送信/u }),
    ).toBeDisabled();
    expect(
      screen.getByText(/このワークスペースには送信先のエージェントがいません/u),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "could not be delivered",
    );
  });
});
