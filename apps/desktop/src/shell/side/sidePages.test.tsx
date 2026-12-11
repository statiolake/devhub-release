// @vitest-environment jsdom

/**
 * An extension's side page as a tab of the right area: its title
 * on the strip, its badge as its part set it, the tab in front drawn
 * by the Editor's page renderer and given the keys.
 */

import "@testing-library/jest-dom/vitest";
import {
  act as react,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import type {
  QuickPickRequestWire,
  SideAction,
  SideBridge,
  SideWire,
} from "../../ipc/contract";
import { SideArea } from "./SideApp";
import { sideSurface, useSidePages } from "./SidePages";
import { SideRegionProvider, type SideRegion } from "./sideBridge";

let started = 0;

/** The area's half of the window's bridge. */
const BRIDGE = {
  onFocusAddress: () => () => undefined,
  onEditorTheme: () => () => undefined,
  startSidePages: () => {
    started += 1;
  },
  askPage: () => Promise.resolve(-1),
  writeClipboard: () => Promise.resolve(),
  frames: {
    register: () => Promise.resolve(),
    unregister: () => undefined,
    onRead: () => () => undefined,
    answer: () => undefined,
  },
} as unknown as SideBridge;

/** The right area these tests draw in. */
const AREA: SideRegion = { instance: 1, bridge: BRIDGE, slot: () => undefined };

function InArea({ children }: { readonly children: ReactNode }) {
  return (
    <SideRegionProvider instance={AREA.instance} bridge={BRIDGE}>
      {children}
    </SideRegionProvider>
  );
}

/** Drawn in the area, as the window's document draws it. */
function draw(ui: ReactNode) {
  return render(ui, { wrapper: InArea });
}

beforeAll(() => {
  (window as unknown as { devhub: unknown }).devhub = {
    onBrowserOverlay: () => () => undefined,
  };
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const side = (tab: SideWire["tab"]): SideWire => ({
  workspaceId: "w1",
  tab,
  pages: [
    {
      tab: "page:me/pager",
      repository: "me/pager",
      title: "Pager",
      closable: false,
    },
  ],
  terminal: true,
  browser: {
    mode: "secret",
    holder: "agent",
    driving: false,
    connections: 0,
    tabs: [],
    url: "",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    downloads: [],
  },
});

describe("an extension's side tab", () => {
  it("opens its page, starting the extension, only once its tab has been in front", () => {
    const pages: SideWire["pages"] = [
      {
        tab: "page:me/lazy",
        repository: "me/lazy",
        title: "Lazy",
        closable: false,
      },
      {
        tab: "page:me/other",
        repository: "me/other",
        title: "Other",
        closable: false,
      },
    ];
    function Area({ front }: { readonly front: string }) {
      useSidePages(pages, front);
      return null;
    }
    const drawn = draw(<Area front="terminal" />);
    expect(sideSurface(AREA).pages.has("me/lazy")).toBe(false);
    expect(sideSurface(AREA).pages.has("me/other")).toBe(false);
    drawn.rerender(<Area front="page:me/lazy" />);
    expect(sideSurface(AREA).pages.has("me/lazy")).toBe(true);
    expect(sideSurface(AREA).pages.has("me/other")).toBe(false);
    // Back on the terminal: it stays open, its badge on the strip.
    drawn.rerender(<Area front="terminal" />);
    expect(sideSurface(AREA).pages.has("me/lazy")).toBe(true);
    drawn.unmount();
  });

  it("is on the strip with its title and its badge", () => {
    const page = sideSurface(AREA).open("me/pager", "me/pager");
    expect(started).toBe(1);
    const acts: SideAction[] = [];
    draw(<SideArea side={side("terminal")} act={(a) => acts.push(a)} />);
    const tab = screen.getByRole("tab", { name: "Pager" });
    expect(tab).toHaveAttribute("title", "Pager");
    expect(tab).toHaveAttribute("aria-selected", "false");
    react(() => {
      page.setBadge(3);
    });
    expect(screen.getByLabelText("Pager: 3")).toHaveTextContent("3");
    fireEvent.click(screen.getByRole("tab", { name: /Pager/u }));
    expect(acts).toEqual([{ kind: "show-tab", tab: "page:me/pager" }]);
  });

  it("has a close only when on_demand, which closes the page", () => {
    const acts: SideAction[] = [];
    const always = side("terminal");
    const drawn = draw(<SideArea side={always} act={(a) => acts.push(a)} />);
    expect(screen.queryByRole("button", { name: "Pager を閉じる" })).toBeNull();
    drawn.rerender(
      <SideArea
        side={{
          ...always,
          pages: always.pages.map((page) => ({ ...page, closable: true })),
        }}
        act={(a) => acts.push(a)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pager を閉じる" }));
    expect(acts).toEqual([{ kind: "close-page", repository: "me/pager" }]);
  });

  it("in front: drawn, shown, and its keys the page's", () => {
    const page = sideSurface(AREA).open("me/pager", "me/pager");
    draw(<SideArea side={side("page:me/pager")} act={() => undefined} />);
    expect(page.shown).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent("Pager を起動中…");
    react(() => {
      page.rendered([
        {
          type: "list",
          id: "files",
          rows: [
            { id: "a", label: "a.ts" },
            { id: "b", label: "b.ts" },
          ],
        },
      ]);
    });
    const host = document.querySelector(".side-page") as HTMLElement;
    expect(host).toHaveFocus();
    fireEvent.keyDown(host, { key: "j", code: "KeyJ" });
    expect(screen.getByRole("treeitem", { name: /b\.ts/u })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    cleanup();
    expect(page.shown).toBe(false);
  });

  it("draws sections, a toolbar and a row's menu in the quick pick", async () => {
    // A page of its own: the others' state (the focus) is not carried in.
    sideSurface(AREA).close("me/pager");
    const page = sideSurface(AREA).open("me/pager", "me/pager");
    const asked: QuickPickRequestWire[] = [];
    sideSurface(AREA).ask = (request: QuickPickRequestWire) => {
      asked.push(request);
      return Promise.resolve(-1);
    };
    draw(<SideArea side={side("page:me/pager")} act={() => undefined} />);
    react(() => {
      page.rendered([
        {
          type: "toolbar",
          items: [
            { kind: "button", action: "refresh", label: "Refresh", key: "R" },
          ],
        },
        {
          type: "list",
          id: "files",
          sections: [
            {
              id: "s",
              title: "Staged",
              rows: [
                {
                  id: "a",
                  label: "a.ts",
                  menu: [{ action: "drop", label: "Drop" }],
                },
              ],
            },
          ],
        },
      ]);
    });
    expect(screen.getByRole("button", { name: /Refresh/u })).toHaveTextContent(
      "R",
    );
    expect(screen.getByRole("treeitem", { name: /Staged/u })).toHaveAttribute(
      "data-heading",
    );
    const host = document.querySelector(".side-page") as HTMLElement;
    // The list has the keys after the toolbar's <Tab>; `m` on the heading beeps.
    fireEvent.keyDown(host, { key: "Tab", code: "Tab" });
    fireEvent.keyDown(host, { key: "j", code: "KeyJ" });
    fireEvent.keyDown(host, { key: "m", code: "KeyM" });
    await react(() => Promise.resolve());
    expect(asked).toMatchObject([
      {
        title: "me/pager",
        question: "a.ts",
        rows: [{ label: "Drop" }],
      },
    ]);
    expect(page.asking).toBe(false);
  });

  it("draws a form, a table, markdown and a progress bar; a field takes its own keys", () => {
    sideSurface(AREA).close("me/pager");
    const page = sideSurface(AREA).open("me/pager", "me/pager");
    const events: unknown[] = [];
    const surface = sideSurface(AREA) as unknown as {
      event: (page: unknown, event: unknown) => void;
    };
    surface.event = (_page, event) => events.push(event);
    draw(<SideArea side={side("page:me/pager")} act={() => undefined} />);
    react(() => {
      page.rendered([
        {
          type: "form",
          id: "opts",
          change: "set",
          fields: [{ kind: "text", id: "name", label: "Name", value: "x" }],
        },
        {
          type: "table",
          id: "runs",
          columns: [{ id: "seed", label: "Seed", sortable: true }],
          rows: [
            { id: "r1", cells: { seed: 10 } },
            { id: "r2", cells: { seed: 2 } },
          ],
        },
        { type: "markdown", text: "# Title\n\n**bold** [link](https://x.y)" },
        { type: "progress", value: 0.25, label: "Running" },
        { type: "kbd", keys: "<C-d>" },
      ]);
    });
    expect(screen.getByRole("heading", { name: "Title" })).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: "Running" }),
    ).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByText("Ctrl+D")).toBeInTheDocument();
    const host = document.querySelector(".side-page") as HTMLElement;
    fireEvent.keyDown(host, { key: "i", code: "KeyI" });
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input).toHaveFocus();
    // The field's keys are its own: the page's `j` is not taken.
    fireEvent.change(input, { target: { value: "xj" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(events).toEqual([
      { event: "show" },
      {
        event: "action",
        name: "set",
        item: { node: "opts", field: { id: "name", value: "xj" } },
      },
    ]);
    // A table heading sorts.
    fireEvent.click(screen.getByRole("columnheader", { name: /Seed/u }));
    expect(screen.getAllByRole("row").map((row) => row.textContent)).toEqual([
      "Seed",
      "2",
      "10",
    ]);
  });

  it("says so when its extension is gone", () => {
    draw(
      <SideArea
        side={{ ...side("page:me/gone"), pages: [] }}
        act={() => undefined}
      />,
    );
    expect(
      screen.getByText(/me\/gone\s*はインストールされていないか無効になった/u),
    ).toBeInTheDocument();
  });
});
