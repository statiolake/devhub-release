// @vitest-environment jsdom

/**
 * An extension's page at its place in a Workspace's tree: opened while
 * placed, drawn by the Editor's page renderer and given the keys while its
 * place is on screen.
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
import type { QuickPickRequestWire, PageHostBridge } from "../../ipc/contract";
import { ExtensionPageFrame, pageHostSurface } from "./PageHostPages";
import { PageHostProvider, type PageHostRegion } from "./pageHostBridge";

let started = 0;

/** The area's half of the window's bridge. */
const BRIDGE = {
  onFocusAddress: () => () => undefined,
  startPageHostPages: () => {
    started += 1;
  },
  askPage: () => Promise.resolve(-1),
  tellPage: () => Promise.resolve(),
  writeClipboard: () => Promise.resolve(),
  frames: {
    register: () => Promise.resolve(),
    unregister: () => undefined,
    onRead: () => () => undefined,
    answer: () => undefined,
  },
} as unknown as PageHostBridge;

/** The Workspace's port these tests draw on. */
const AREA: PageHostRegion = { instance: 1, bridge: BRIDGE };

function InArea({ children }: { readonly children: ReactNode }) {
  return (
    <PageHostProvider instance={AREA.instance} bridge={BRIDGE}>
      {children}
    </PageHostProvider>
  );
}

/** Drawn in the area, as the window's document draws it. */
function draw(ui: ReactNode) {
  return render(ui, { wrapper: InArea });
}

beforeAll(() => {
  (window as unknown as { devhub: unknown }).devhub = {};
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

describe("an extension's page in a pane", () => {
  it("is open while placed, starting the extension, and closed when its place goes", () => {
    const drawn = draw(
      <ExtensionPageFrame repository="me/lazy" title="Lazy" visible={false} />,
    );
    expect(started).toBe(1);
    const page = pageHostSurface(AREA).pages.get("me/lazy");
    expect(page).toBeDefined();
    // Placed, off screen: open, not shown, nothing drawn.
    expect(page?.shown).toBe(false);
    expect(document.querySelector(".page-host-page")).toBeNull();
    drawn.rerender(
      <ExtensionPageFrame repository="me/lazy" title="Lazy" visible />,
    );
    expect(page?.shown).toBe(true);
    drawn.rerender(
      <ExtensionPageFrame repository="me/lazy" title="Lazy" visible={false} />,
    );
    expect(page?.shown).toBe(false);
    drawn.unmount();
    expect(pageHostSurface(AREA).pages.has("me/lazy")).toBe(false);
  });

  it("drawn in a second place under an id of its own (a status item's card), is a page of its own: closing it leaves the pane's open", () => {
    const pane = draw(
      <ExtensionPageFrame repository="me/two" title="Two" visible={false} />,
    );
    const card = render(
      <InArea>
        <ExtensionPageFrame
          repository="me/two"
          id="status:me/two"
          title="Two"
          visible
        />
      </InArea>,
    );
    const pages = pageHostSurface(AREA).pages;
    expect(pages.get("status:me/two")?.extension).toBe("me/two");
    expect(pages.get("status:me/two")?.shown).toBe(true);
    card.unmount();
    expect(pages.has("status:me/two")).toBe(false);
    expect(pages.has("me/two")).toBe(true);
    pane.unmount();
  });

  it("on screen: drawn, shown, and its keys the page's", () => {
    draw(<ExtensionPageFrame repository="me/pager" title="Pager" visible />);
    const page = pageHostSurface(AREA).pages.get("me/pager")!;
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
    const host = document.querySelector(".page-host-page") as HTMLElement;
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
    const asked: QuickPickRequestWire[] = [];
    pageHostSurface(AREA).ask = (request: QuickPickRequestWire) => {
      asked.push(request);
      return Promise.resolve(-1);
    };
    draw(<ExtensionPageFrame repository="me/pager" title="Pager" visible />);
    const page = pageHostSurface(AREA).pages.get("me/pager")!;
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
    const host = document.querySelector(".page-host-page") as HTMLElement;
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
    const events: unknown[] = [];
    const surface = pageHostSurface(AREA) as unknown as {
      event: (page: unknown, event: unknown) => void;
    };
    surface.event = (_page, event) => events.push(event);
    draw(<ExtensionPageFrame repository="me/pager" title="Pager" visible />);
    const page = pageHostSurface(AREA).pages.get("me/pager")!;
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
    const host = document.querySelector(".page-host-page") as HTMLElement;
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
});
